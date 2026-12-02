package k8s

import (
	"context"
	"testing"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/tools/cache"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

func stampPR(namespace, name string, groupLabels map[string]string, rule monitoringv1.Rule) *monitoringv1.PrometheusRule {
	return &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{Namespace: namespace, Name: name},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{
			Name:   "group",
			Labels: groupLabels,
			Rules:  []monitoringv1.Rule{rule},
		}}},
	}
}

func newStampReconcileRRM(t *testing.T, mockARC *mockARCInterface, prs ...*monitoringv1.PrometheusRule) *relabeledRulesManager {
	t.Helper()
	lw := &cache.ListWatch{
		ListWithContextFunc: func(_ context.Context, _ metav1.ListOptions) (runtime.Object, error) {
			panic("list must not be called; the store is seeded directly")
		},
		WatchFuncWithContext: func(_ context.Context, _ metav1.ListOptions) (watch.Interface, error) {
			panic("watch must not be called; the store is seeded directly")
		},
	}
	informer := cache.NewSharedIndexInformer(lw, &monitoringv1.PrometheusRule{}, resyncPeriod, cache.Indexers{})
	for _, pr := range prs {
		require.NoError(t, informer.GetStore().Add(pr))
	}
	return &relabeledRulesManager{
		namespaceManager:        &stubNamespaceManager{platformNamespaces: map[string]bool{"openshift-monitoring": true}},
		alertRelabelConfigs:     mockARC,
		prometheusRulesInformer: informer,
		relabeledRules:          map[string]CachedRule{},
	}
}

// stampTestARC builds the ARC shape the management API writes for a drop:
// the ID stamp followed by the Drop action.
func stampTestARC(ns, name, ruleID string, stamp osmv1.RelabelConfig) *osmv1.AlertRelabelConfig {
	arc := newARC(ns, name, ruleID, nil, nil)
	arc.Spec.Configs = []osmv1.RelabelConfig{
		stamp,
		{Action: "Drop", SourceLabels: []osmv1.LabelName{AlertRuleLabelId}, Regex: ruleID},
	}
	return arc
}

// TestReconcileARCStamps_RebuildsStampAfterGroupLabelChange covers a rule
// whose group labels changed after its stamp was written: the ID is content
// based and survives the edit, so the stored stamp must be rebuilt from the
// new effective labels or the persisted drop stops suppressing the rule.
func TestReconcileARCStamps_RebuildsStampAfterGroupLabelChange(t *testing.T) {
	rule := monitoringv1.Rule{Alert: "StorageSlow", Expr: intstr.FromString("up == 1")}
	id := alertrule.GetAlertingRuleId(&rule)

	oldStamp := BuildRuleStamp(rule.Alert,
		StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "storage"}, rule.Labels)), id)
	arc := stampTestARC("openshift-monitoring", "arc-storage-slow", id, oldStamp)
	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-storage-slow": arc,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "platform-rules", map[string]string{"team": "network"}, rule))

	rrm.reconcileARCStamps(context.Background())

	require.Equal(t, 1, mock.updates)
	updated := mock.arcs["openshift-monitoring/arc-storage-slow"]
	require.Len(t, updated.Spec.Configs, 2)
	// The stamp stays first and the Drop action is preserved.
	require.Equal(t, id, updated.Spec.Configs[0].Replacement)
	require.Equal(t, "Drop", updated.Spec.Configs[1].Action)
	require.Contains(t, updated.Spec.Configs[0].Regex, "network")
	require.NotContains(t, updated.Spec.Configs[0].Regex, "storage")
}

// TestReconcileARCStamps_NoOpWhenStampCurrent verifies that a stamp that
// already matches the rule's effective labels is not rewritten.
func TestReconcileARCStamps_NoOpWhenStampCurrent(t *testing.T) {
	rule := monitoringv1.Rule{Alert: "StorageSlow", Expr: intstr.FromString("up == 1")}
	id := alertrule.GetAlertingRuleId(&rule)

	stamp := BuildRuleStamp(rule.Alert,
		StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "network"}, rule.Labels)), id)
	arc := stampTestARC("openshift-monitoring", "arc-storage-slow", id, stamp)
	before := arc.DeepCopy()
	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-storage-slow": arc,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "platform-rules", map[string]string{"team": "network"}, rule))

	rrm.reconcileARCStamps(context.Background())

	require.Zero(t, mock.updates)
	require.Equal(t, before.Spec, mock.arcs["openshift-monitoring/arc-storage-slow"].Spec)
}

// TestReconcileARCStamps_KeepsStaleStampWhenPeerCannotBeDistinguished
// mirrors the drop-time distinctness checks: when the rebuilt stamp would
// also match a same-alertname peer, the stored stamp is kept and only a
// warning is logged.
func TestReconcileARCStamps_KeepsStaleStampWhenPeerCannotBeDistinguished(t *testing.T) {
	target := monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 1")}
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 0")}
	peerID := alertrule.GetAlertingRuleId(&peer)

	peerPR := func(groupTeam string) *monitoringv1.PrometheusRule {
		return stampPR("openshift-monitoring", "peer-rules", map[string]string{"team": groupTeam}, peer)
	}

	for name, tc := range map[string]struct {
		peerGroup   string
		cached      *CachedRule
		wantPatch   bool
		wantRestore bool
	}{
		"peer equalized in its PrometheusRule":                                             {peerGroup: "network"},
		"peer now matches the stored stamp and cannot be verified against its replacement": {peerGroup: "storage", wantRestore: true},
		"peer equalized only in its cached post-relabel labels": {peerGroup: "infra", cached: &CachedRule{Rule: monitoringv1.Rule{Labels: map[string]string{
			managementlabels.AlertNameLabel: peer.Alert,
			"team":                          "network",
			PrometheusRuleLabelNamespace:    "openshift-monitoring",
			PrometheusRuleLabelName:         "peer-rules",
		}}}},
		"peer missing from the relabeled-rule cache": {peerGroup: "infra"},
		"peer stays distinct at both ends": {peerGroup: "infra", cached: &CachedRule{Rule: monitoringv1.Rule{Labels: map[string]string{
			managementlabels.AlertNameLabel: peer.Alert,
			"team":                          "infra",
			PrometheusRuleLabelNamespace:    "openshift-monitoring",
			PrometheusRuleLabelName:         "peer-rules",
		}}}, wantPatch: true},
	} {
		t.Run(name, func(t *testing.T) {
			// The stamp was written while the target's group carried
			// team=storage; the group now carries team=network.
			oldStamp := BuildRuleStamp(target.Alert,
				StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "storage"}, target.Labels)), targetID)
			arc := stampTestARC("openshift-monitoring", "arc-shared", targetID, oldStamp)
			mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
				"openshift-monitoring/arc-shared": arc,
			}}
			rrm := newStampReconcileRRM(t, mock,
				stampPR("openshift-monitoring", "platform-rules", map[string]string{"team": "network"}, target),
				peerPR(tc.peerGroup))
			if tc.cached != nil {
				rrm.relabeledRules[peerID] = *tc.cached
			}

			rrm.reconcileARCStamps(context.Background())

			configs := mock.arcs["openshift-monitoring/arc-shared"].Spec.Configs
			if tc.wantPatch {
				require.Equal(t, 1, mock.updates)
				require.Contains(t, configs[0].Regex, "network")
				return
			}
			if tc.wantRestore {
				require.Equal(t, 1, mock.updates)
				require.Equal(t, []osmv1.RelabelConfig{oldStamp}, configs)
				require.Contains(t, mock.arcs["openshift-monitoring/arc-shared"].Annotations[managementlabels.ARCAnnotationDropRemovedReasonKey], "cannot be safely rebuilt")
				require.NotContains(t, arc.Annotations, managementlabels.ARCAnnotationDropRemovedReasonKey)
				return
			}
			require.Zero(t, mock.updates)
			require.Contains(t, configs[0].Regex, "storage")
		})
	}
}

// TestReconcileARCStamps_SkipsUnmanagedCases covers the ARCs reconciliation
// must not touch: GitOps-managed configs, rules that no longer exist (the
// orphan GC's business), IDs shared by several rules, and ARCs without an
// ID stamp.
func TestReconcileARCStamps_SkipsUnmanagedCases(t *testing.T) {
	rule := monitoringv1.Rule{Alert: "StorageSlow", Expr: intstr.FromString("up == 1")}
	id := alertrule.GetAlertingRuleId(&rule)
	oldStamp := BuildRuleStamp(rule.Alert,
		StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "storage"}, rule.Labels)), id)
	targetPR := stampPR("openshift-monitoring", "platform-rules", map[string]string{"team": "network"}, rule)
	gitOpsArc := stampTestARC("openshift-monitoring", "arc-gitops", id, oldStamp)
	gitOpsArc.Annotations["argocd.argoproj.io/tracking-id"] = "some-id"
	movedTarget := stampTestARC("openshift-monitoring", "arc-moved-target", id, oldStamp)
	movedTarget.Spec.Configs = append([]osmv1.RelabelConfig{
		{Action: "Replace", TargetLabel: "team", Regex: "^$", Replacement: "infra"},
	}, movedTarget.Spec.Configs...)

	for name, tc := range map[string]struct {
		arc *osmv1.AlertRelabelConfig
		prs []*monitoringv1.PrometheusRule
	}{
		"gitops-managed ARC": {
			arc: gitOpsArc,
			prs: []*monitoringv1.PrometheusRule{targetPR},
		},
		"non-platform ARC": {
			arc: stampTestARC("user-workload", "arc-user", id, oldStamp),
			prs: []*monitoringv1.PrometheusRule{targetPR},
		},
		"earlier config in the ARC changes the target before its stamp": {
			arc: movedTarget,
			prs: []*monitoringv1.PrometheusRule{targetPR},
		},
		"rule no longer exists": {
			arc: stampTestARC("openshift-monitoring", "arc-orphan", "rule-gone", BuildRuleStamp(rule.Alert, nil, "rule-gone")),
			prs: []*monitoringv1.PrometheusRule{targetPR},
		},
		"rule ID shared by several PrometheusRules": {
			arc: stampTestARC("openshift-monitoring", "arc-shared-id", id, oldStamp),
			prs: []*monitoringv1.PrometheusRule{
				targetPR,
				// Same rule content under a different group: the ID hashes
				// rule content only, so both PrometheusRules compute to id.
				stampPR("openshift-monitoring", "clone-rules", map[string]string{"team": "infra"}, rule),
			},
		},
		"ARC without an ID stamp": {
			arc: newARC("openshift-monitoring", "arc-no-stamp", id, nil, nil),
			prs: []*monitoringv1.PrometheusRule{targetPR},
		},
	} {
		t.Run(name, func(t *testing.T) {
			mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
				tc.arc.Namespace + "/" + tc.arc.Name: tc.arc,
			}}
			rrm := newStampReconcileRRM(t, mock, tc.prs...)

			rrm.reconcileARCStamps(context.Background())

			require.Zero(t, mock.updates)
			require.Len(t, mock.arcs, 1)
		})
	}
}
