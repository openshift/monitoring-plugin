package k8s

import (
	"context"
	"regexp"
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

	oldStamp, err := BuildRuleStamp(rule.Alert,
		StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "storage"}, rule.Labels)), id)
	require.NoError(t, err)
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

	stamp, err := BuildRuleStamp(rule.Alert,
		StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "network"}, rule.Labels)), id)
	require.NoError(t, err)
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

func TestReconcileARCStamps_KeepsStampWhenTargetCannotBeReached(t *testing.T) {
	rule := monitoringv1.Rule{Alert: "StorageSlow", Expr: intstr.FromString("up == 1")}
	id := alertrule.GetAlertingRuleId(&rule)
	oldStamp, err := BuildRuleStamp(rule.Alert, map[string]string{"team": "storage"}, id)
	require.NoError(t, err)
	transform := osmv1.RelabelConfig{
		Action: "Replace", SourceLabels: []osmv1.LabelName{"team"},
		Regex: "^network$", TargetLabel: "team", Replacement: "storage",
	}
	for _, tc := range []struct {
		name    string
		configs []osmv1.RelabelConfig
		inARC   bool
	}{
		{
			name:    "earlier ARC changes target labels",
			configs: []osmv1.RelabelConfig{transform},
		},
		{
			name:    "local prefix changes target labels",
			configs: []osmv1.RelabelConfig{transform},
			inARC:   true,
		},
		{
			name: "existing ID cannot mask a nonmatching stamp",
			configs: []osmv1.RelabelConfig{
				{Action: "Replace", SourceLabels: []osmv1.LabelName{"alertname"},
					Regex: "^StorageSlow$", TargetLabel: AlertRuleLabelId, Replacement: id},
				transform,
			},
		},
		{
			name: "earlier Drop stops target",
			configs: []osmv1.RelabelConfig{{
				Action: "Drop", SourceLabels: []osmv1.LabelName{"team"}, Regex: "^network$",
			}},
		},
		{
			name: "earlier Keep stops target",
			configs: []osmv1.RelabelConfig{{
				Action: "Keep", SourceLabels: []osmv1.LabelName{"team"}, Regex: "^storage$",
			}},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			arc := stampTestARC(ClusterMonitoringNamespace, "arc-target", id, oldStamp)
			arcs := map[string]*osmv1.AlertRelabelConfig{
				arc.Namespace + "/" + arc.Name: arc,
			}
			if tc.inARC {
				arc.Spec.Configs = append(tc.configs, arc.Spec.Configs...)
			} else {
				prefix := &osmv1.AlertRelabelConfig{
					ObjectMeta: metav1.ObjectMeta{Namespace: ClusterMonitoringNamespace, Name: "arc-before"},
					Spec:       osmv1.AlertRelabelConfigSpec{Configs: tc.configs},
				}
				arcs[prefix.Namespace+"/"+prefix.Name] = prefix
			}
			before := arc.DeepCopy()
			mock := &mockARCInterface{arcs: arcs}
			rrm := newStampReconcileRRM(t, mock,
				stampPR(ClusterMonitoringNamespace, "platform-rules", map[string]string{"team": "network"}, rule))

			rrm.reconcileARCStamps(t.Context())

			require.Zero(t, mock.updates)
			require.Equal(t, before, mock.arcs[arc.Namespace+"/"+arc.Name])
		})
	}
}

func TestReconcileARCStamps_KeepsStampWhenPeerIsEqualizedMidPipeline(t *testing.T) {
	target := monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 1")}
	peer := monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 0")}
	id := alertrule.GetAlertingRuleId(&target)
	oldStamp, err := BuildRuleStamp(target.Alert, map[string]string{"team": "storage"}, id)
	require.NoError(t, err)
	arc := stampTestARC(ClusterMonitoringNamespace, "arc-middle", id, oldStamp)
	equalize := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{Namespace: ClusterMonitoringNamespace, Name: "arc-a-equalize"},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
			SourceLabels: []osmv1.LabelName{"alertname", "team"}, Regex: "^Shared;infra$",
			TargetLabel: "team", Replacement: "network", Action: "Replace",
		}}},
	}
	reset := equalize.DeepCopy()
	reset.Name = "arc-z-reset"
	reset.Spec.Configs[0].Regex = "^Shared;network$"
	reset.Spec.Configs[0].Replacement = "infra"
	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		arc.Namespace + "/" + arc.Name:           arc,
		equalize.Namespace + "/" + equalize.Name: equalize,
		reset.Namespace + "/" + reset.Name:       reset,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR(ClusterMonitoringNamespace, "middle", map[string]string{"team": "network"}, target),
		stampPR(ClusterMonitoringNamespace, "peer", map[string]string{"team": "infra"}, peer))
	rrm.relabeledRules[alertrule.GetAlertingRuleId(&peer)] = CachedRule{Rule: monitoringv1.Rule{Labels: map[string]string{
		"alertname": target.Alert, "team": "infra",
		PrometheusRuleLabelNamespace: ClusterMonitoringNamespace,
		PrometheusRuleLabelName:      "peer",
	}}}

	rrm.reconcileARCStamps(t.Context())

	require.Zero(t, mock.updates)
	require.Equal(t, oldStamp, mock.arcs[arc.Namespace+"/"+arc.Name].Spec.Configs[0])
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
		peerGroup string
		cached    *CachedRule
		wantPatch bool
	}{
		"peer equalized in its PrometheusRule": {peerGroup: "network"},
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
			oldStamp, err := BuildRuleStamp(target.Alert,
				StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "storage"}, target.Labels)), targetID)
			require.NoError(t, err)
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
			require.Zero(t, mock.updates)
			require.Contains(t, configs[0].Regex, "storage")
		})
	}
}

// TestReconcileARCStamps_KeepsStaleStampWhenPeerIsNotProvablyDistinct
// covers the drop path's conservatism the reconciler must mirror: a peer
// label that is missing or templated in its PrometheusRule may still be
// supplied by its expression on firing alerts, and a peer dropped with
// ID-scoped overrides has unverifiable post-relabel labels once it is
// restored. In both cases the stored stamp is kept; a provably distinct
// peer still lets the rebuild proceed.
func TestReconcileARCStamps_KeepsStaleStampWhenPeerIsNotProvablyDistinct(t *testing.T) {
	target := monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 1")}
	targetID := alertrule.GetAlertingRuleId(&target)

	// The stamp was written while the target's group carried team=storage;
	// the group now carries team=network.
	oldStamp, err := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "storage"}, target.Labels)), targetID)
	require.NoError(t, err)

	targetPR := stampPR("openshift-monitoring", "platform-rules", map[string]string{"team": "network"}, target)

	cachedPeer := func(extra map[string]string) *CachedRule {
		labels := map[string]string{
			managementlabels.AlertNameLabel: target.Alert,
			PrometheusRuleLabelNamespace:    "openshift-monitoring",
			PrometheusRuleLabelName:         "peer-rules",
		}
		for k, v := range extra {
			labels[k] = v
		}
		return &CachedRule{Rule: monitoringv1.Rule{Labels: labels}}
	}

	// An ID-scoped Replace override another ARC holds for the peer.
	overrideARC := func(peerID string) *osmv1.AlertRelabelConfig {
		return &osmv1.AlertRelabelConfig{
			ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-peer-override"},
			Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
				Action:       "Replace",
				SourceLabels: []osmv1.LabelName{AlertRuleLabelId},
				Regex:        regexp.QuoteMeta(peerID),
				TargetLabel:  "team",
				Replacement:  "infra",
			}}},
		}
	}

	for name, tc := range map[string]struct {
		peer        monitoringv1.Rule
		peerGroup   map[string]string
		cached      *CachedRule
		overrideARC bool
		wantPatch   bool
	}{
		// The peer's team label only exists on its firing alerts: its
		// cached entry proves one alert fired with team=infra, but the
		// expression can supply other values, so a static, different
		// label is the only proof the rebuilt stamp cannot match it.
		"distinguishing label only on firing alerts": {
			peer:   monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 2")},
			cached: cachedPeer(map[string]string{"team": "infra"}),
		},
		// A templated label is resolved per alert, so it cannot prove the
		// peer differs either.
		"templated distinguishing label": {
			peer:      monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 2"), Labels: map[string]string{"team": "{{ $labels.team }}"}},
			peerGroup: map[string]string{},
			cached:    cachedPeer(map[string]string{"team": "infra"}),
		},
		// The overrides reapply once the peer is restored, so its cached
		// labels do not describe its post-relabel state.
		"dropped peer with ID-scoped overrides": {
			peer:        monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 2")},
			peerGroup:   map[string]string{"team": "infra"},
			cached:      cachedPeer(map[string]string{"team": "infra", AlertRuleDroppedLabel: AlertRuleDroppedValue}),
			overrideARC: true,
		},
		// A peer that differs on the stamp label at both ends of its own
		// relabeling stays provably distinct and the rebuild proceeds.
		"peer provably distinct at both ends": {
			peer:      monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 2")},
			peerGroup: map[string]string{"team": "infra"},
			cached:    cachedPeer(map[string]string{"team": "infra"}),
			wantPatch: true,
		},
	} {
		t.Run(name, func(t *testing.T) {
			peer := tc.peer
			peerID := alertrule.GetAlertingRuleId(&peer)
			arc := stampTestARC("openshift-monitoring", "arc-shared", targetID, oldStamp)
			mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
				"openshift-monitoring/arc-shared": arc,
			}}
			if tc.overrideARC {
				mock.arcs["openshift-monitoring/arc-peer-override"] = overrideARC(peerID)
			}
			rrm := newStampReconcileRRM(t, mock, targetPR,
				stampPR("openshift-monitoring", "peer-rules", tc.peerGroup, peer))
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
	oldStamp, err := BuildRuleStamp(rule.Alert,
		StampEligibleLabels(EffectiveRuleLabels(map[string]string{"team": "storage"}, rule.Labels)), id)
	require.NoError(t, err)
	targetPR := stampPR("openshift-monitoring", "platform-rules", map[string]string{"team": "network"}, rule)

	for name, tc := range map[string]struct {
		arc *osmv1.AlertRelabelConfig
		prs []*monitoringv1.PrometheusRule
	}{
		"gitops-managed ARC": {
			arc: newARC("openshift-monitoring", "arc-gitops", id,
				map[string]string{"argocd.argoproj.io/tracking-id": "some-id"}, nil),
			prs: []*monitoringv1.PrometheusRule{targetPR},
		},
		"rule no longer exists": {
			arc: stampTestARC("openshift-monitoring", "arc-orphan", "rule-gone", oldStamp),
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
