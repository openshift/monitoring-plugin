package k8s

import (
	"context"
	"slices"
	"testing"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/stretchr/testify/require"
	"gopkg.in/yaml.v2"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/tools/cache"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

func auditTestRule(alert, expr string) monitoringv1.Rule {
	return monitoringv1.Rule{Alert: alert, Expr: intstr.FromString(expr)}
}

// foreignStampConfig builds a Replace config stamping ruleID, matching the
// given alertname regex like the broad stamps legacy configs generated.
func foreignStampConfig(alertRegex, ruleID string, sourceLabels ...osmv1.LabelName) osmv1.RelabelConfig {
	if len(sourceLabels) == 0 {
		sourceLabels = []osmv1.LabelName{managementlabels.AlertNameLabel}
	}
	return osmv1.RelabelConfig{
		SourceLabels: sourceLabels,
		Regex:        alertRegex,
		TargetLabel:  AlertRuleLabelId,
		Replacement:  ruleID,
		Action:       "Replace",
	}
}

// TestAuditForeignIDStamps_RemovesDropWhenForeignStampMatchesPeer covers the
// race the drop-time check leaves open: a foreign AlertRelabelConfig stamps
// the dropped rule's ID onto a peer after the drop was written. The audit
// must remove only the Drop action, keeping the stamp and every other
// config, and must never rewrite the foreign config itself.
func TestAuditForeignIDStamps_RemovesDropWhenForeignStampMatchesPeer(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")

	stamp := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(nil, target.Labels)), targetID)
	managed := stampTestARC("openshift-monitoring", "arc-target", targetID, stamp)

	// A foreign ARC created after the drop was written, stamping the
	// target's ID onto the peer's alertname.
	foreign := newARC("openshift-monitoring", "arc-foreign", "", nil, nil)
	foreign.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig("^"+peer.Alert+"$", targetID),
	}}

	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-target":  managed,
		"openshift-monitoring/arc-foreign": foreign,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "target-rules", nil, target),
		stampPR("openshift-monitoring", "peer-rules", nil, peer))

	rrm.auditForeignIDStamps(context.Background())

	require.Equal(t, 1, mock.updates)
	updated := mock.arcs["openshift-monitoring/arc-target"]
	require.Len(t, updated.Spec.Configs, 1)
	// Only the Drop action is removed; the stamp stays in place.
	require.Equal(t, "Replace", updated.Spec.Configs[0].Action)
	require.Equal(t, targetID, updated.Spec.Configs[0].Replacement)
	require.Contains(t, updated.Annotations[managementlabels.ARCAnnotationDropRemovedReasonKey], "arc-foreign")
	require.NotContains(t, managed.Annotations, managementlabels.ARCAnnotationDropRemovedReasonKey)
	require.Len(t, mock.arcs["openshift-monitoring/arc-foreign"].Spec.Configs, 1)
}

// TestAuditForeignIDStamps_KeepsDropWithoutConflict verifies the audit does
// not rewrite a drop whose ID no foreign stamp threatens: a stamp matching
// no rule, and a foreign stamp matching only the drop target itself.
func TestAuditForeignIDStamps_KeepsDropWithoutConflict(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")

	stamp := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(nil, target.Labels)), targetID)
	managed := stampTestARC("openshift-monitoring", "arc-target", targetID, stamp)
	before := managed.DeepCopy()

	// A foreign stamp whose regex matches only the target's alertname
	// stamps the target's own alerts, which the drop is meant to suppress.
	targetScoped := newARC("openshift-monitoring", "arc-a-target-scoped", "", nil, nil)
	targetScoped.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig("^"+target.Alert+"$", targetID),
	}}
	noMatch := newARC("openshift-monitoring", "arc-z-no-match", "", nil, nil)
	noMatch.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig("^NoAlertCalledThis$", targetID),
	}}

	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-target":          managed,
		"openshift-monitoring/arc-a-target-scoped": targetScoped,
		"openshift-monitoring/arc-z-no-match":      noMatch,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "target-rules", nil, target),
		stampPR("openshift-monitoring", "peer-rules", nil, peer))

	rrm.auditForeignIDStamps(context.Background())

	require.Zero(t, mock.updates)
	require.Equal(t, before.Spec, mock.arcs["openshift-monitoring/arc-target"].Spec)
}

func TestSyncForeignStampAuditChecksWhatDroppedPeer(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")
	peerID := alertrule.GetAlertingRuleId(&peer)

	peerDrop := osmv1.RelabelConfig{Action: "Drop", SourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel}, Regex: peer.Alert}
	foreignStamp := foreignStampConfig(peer.Alert, targetID)
	// Same regex, different label. It must stay even when the ID Drop is removed.
	unrelated := osmv1.RelabelConfig{Action: "Drop", SourceLabels: []osmv1.LabelName{"team"}, Regex: targetID}
	runtimeKeep := osmv1.RelabelConfig{Action: "Keep", SourceLabels: []osmv1.LabelName{"pod"}, Regex: "app"}
	hash := osmv1.RelabelConfig{Action: "HashMod", SourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel}, Modulus: 1, TargetLabel: "shard"}

	for _, tc := range []struct {
		name         string
		foreignAfter bool
		beforeDrop   osmv1.RelabelConfig
		peerDropped  bool
		wantRemoval  bool
	}{
		{"peer dropped by audited Drop", false, unrelated, true, true},
		{"peer dropped earlier in the managed ARC", false, peerDrop, true, false},
		{"foreign stamp runs after the audited Drop", true, unrelated, false, false},
		{"peer ID overwritten before the audited Drop", false, foreignStampConfig(peer.Alert, peerID), false, false},
		{"earlier Keep depends on runtime labels", false, runtimeKeep, true, true},
		{"HashMod before the audited Drop", false, hash, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stamp := BuildRuleStamp(target.Alert, nil, targetID)
			managed := stampTestARC(ClusterMonitoringNamespace, "arc-target", targetID, stamp)
			managed.Spec.Configs = []osmv1.RelabelConfig{stamp, tc.beforeDrop, managed.Spec.Configs[1]}
			foreignName := "arc-a-foreign"
			if tc.foreignAfter {
				foreignName = "arc-z-foreign"
			}
			foreign := newARC(ClusterMonitoringNamespace, foreignName, "", nil, nil)
			foreign.Spec.Configs = []osmv1.RelabelConfig{foreignStamp}
			managedKey := ClusterMonitoringNamespace + "/" + managed.Name
			mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
				managedKey: managed,
				ClusterMonitoringNamespace + "/" + foreign.Name: foreign,
			}}
			rrm := newStampReconcileRRM(t, mock,
				stampPR(ClusterMonitoringNamespace, "target-rules", nil, target),
				stampPR(ClusterMonitoringNamespace, "peer-rules", nil, peer))
			rrm.secretInformer = cache.NewSharedIndexInformer(&cache.ListWatch{}, &corev1.Secret{}, resyncPeriod, cache.Indexers{})
			merged := slices.Concat(foreign.Spec.Configs, managed.Spec.Configs)
			if tc.foreignAfter {
				merged = slices.Concat(managed.Spec.Configs, foreign.Spec.Configs)
			}
			var configs []*relabel.Config
			for _, raw := range merged {
				config, err := ToPromRelabelConfig(raw)
				require.NoError(t, err)
				configs = append(configs, config)
			}
			secretData, err := yaml.Marshal(configs)
			require.NoError(t, err)
			require.NoError(t, rrm.secretInformer.GetStore().Add(&corev1.Secret{
				ObjectMeta: metav1.ObjectMeta{Namespace: ClusterMonitoringNamespace, Name: AlertRelabelConfigSecretName},
				Data:       map[string][]byte{AlertRelabelConfigSecretKey: secretData},
			}))
			require.NoError(t, rrm.sync(t.Context(), relabeledRulesSyncKeySecret))
			require.Contains(t, rrm.relabeledRules, peerID)
			require.Equal(t, tc.peerDropped, IsDroppedRule(rrm.relabeledRules[peerID].Labels))
			if tc.wantRemoval {
				require.Equal(t, 1, mock.updates)
				require.Equal(t, []osmv1.RelabelConfig{stamp, tc.beforeDrop}, mock.arcs[managedKey].Spec.Configs)
			} else {
				require.Zero(t, mock.updates)
				require.Equal(t, managed.Spec, mock.arcs[managedKey].Spec)
			}
		})
	}
}

// TestAuditForeignIDStamps_SkipsGitOpsManagedARC verifies the audit never
// rewrites GitOps-managed configs, mirroring the drop-time check and the
// stamp reconciler.
func TestAuditForeignIDStamps_SkipsGitOpsManagedARC(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")

	stamp := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(nil, target.Labels)), targetID)
	gitops := stampTestARC("openshift-monitoring", "arc-gitops", targetID, stamp)
	gitops.Labels = map[string]string{AppKubernetesIoManagedBy: "openshift-gitops"}
	before := gitops.DeepCopy()

	foreign := newARC("openshift-monitoring", "arc-foreign", "", nil, nil)
	foreign.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig(peer.Alert, targetID),
	}}

	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-gitops":  gitops,
		"openshift-monitoring/arc-foreign": foreign,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "target-rules", nil, target),
		stampPR("openshift-monitoring", "peer-rules", nil, peer))

	rrm.auditForeignIDStamps(context.Background())

	require.Zero(t, mock.updates)
	require.Equal(t, before.Spec, mock.arcs["openshift-monitoring/arc-gitops"].Spec)
}

// TestAuditForeignIDStamps_RemovesDropWhenForeignStampUnresolvable covers a
// foreign stamp whose source labels cannot be resolved from the peer's rule
// labels: the label is set by the rule expression, so it exists only on
// firing alerts and the simulation cannot show the match. The drop must be
// lifted, not kept on the hope the stamp never matches.
func TestAuditForeignIDStamps_RemovesDropWhenForeignStampUnresolvable(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")

	stamp := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(nil, target.Labels)), targetID)
	managed := stampTestARC("openshift-monitoring", "arc-target", targetID, stamp)

	// The stamp conditions on the peer's alertname plus a pod label the
	// peer's rule labels cannot resolve.
	foreign := newARC("openshift-monitoring", "arc-foreign", "", nil, nil)
	foreign.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig("^"+peer.Alert+";prod$", targetID, managementlabels.AlertNameLabel, "pod"),
	}}

	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-target":  managed,
		"openshift-monitoring/arc-foreign": foreign,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "target-rules", nil, target),
		stampPR("openshift-monitoring", "peer-rules", nil, peer))

	rrm.auditForeignIDStamps(context.Background())

	require.Equal(t, 1, mock.updates)
	updated := mock.arcs["openshift-monitoring/arc-target"]
	require.Len(t, updated.Spec.Configs, 1)
	require.Equal(t, "Replace", updated.Spec.Configs[0].Action)
}

// TestAuditForeignIDStamps_SkipsAmbiguousOrMissingTarget verifies the audit
// only touches drops whose rule is uniquely identifiable: a rule ID shared
// by clones or no longer present leaves the drop alone rather than guessing
// which rule's alerts the Drop suppresses.
func TestAuditForeignIDStamps_SkipsAmbiguousOrMissingTarget(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")

	stamp := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(nil, target.Labels)), targetID)
	managed := stampTestARC("openshift-monitoring", "arc-target", targetID, stamp)
	before := managed.DeepCopy()

	foreign := newARC("openshift-monitoring", "arc-foreign", "", nil, nil)
	foreign.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig("^"+peer.Alert+"$", targetID),
	}}
	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-target":  managed,
		"openshift-monitoring/arc-foreign": foreign,
	}}

	t.Run("rule no longer exists", func(t *testing.T) {
		rrm := newStampReconcileRRM(t, mock,
			stampPR("openshift-monitoring", "peer-rules", nil, peer))
		rrm.auditForeignIDStamps(context.Background())
		require.Zero(t, mock.updates)
		require.Equal(t, before.Spec, mock.arcs["openshift-monitoring/arc-target"].Spec)
	})

	t.Run("clones share the rule ID", func(t *testing.T) {
		rrm := newStampReconcileRRM(t, mock,
			stampPR("openshift-monitoring", "target-rules", nil, target),
			stampPR("openshift-monitoring", "target-rules-copy", nil, target),
			stampPR("openshift-monitoring", "peer-rules", nil, peer))
		rrm.auditForeignIDStamps(context.Background())
		require.Zero(t, mock.updates)
		require.Equal(t, before.Spec, mock.arcs["openshift-monitoring/arc-target"].Spec)
	})
}

// TestAuditForeignIDStamps_SkipsARCWithoutDrop verifies the audit only
// rewrites configs that actually suppress the rule: a stamp-only ARC (for
// example after a restore) is left to the stamp reconciler.
func TestAuditForeignIDStamps_SkipsARCWithoutDrop(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")

	stamp := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(nil, target.Labels)), targetID)
	stampOnly := newARC("openshift-monitoring", "arc-target", targetID, nil, nil)
	stampOnly.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{stamp}}
	before := stampOnly.DeepCopy()

	foreign := newARC("openshift-monitoring", "arc-foreign", "", nil, nil)
	foreign.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig("^"+peer.Alert+"$", targetID),
	}}

	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-target":  stampOnly,
		"openshift-monitoring/arc-foreign": foreign,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "target-rules", nil, target),
		stampPR("openshift-monitoring", "peer-rules", nil, peer))

	rrm.auditForeignIDStamps(context.Background())

	require.Zero(t, mock.updates)
	require.Equal(t, before.Spec, mock.arcs["openshift-monitoring/arc-target"].Spec)
}

// TestAuditForeignIDStamps_IgnoresARCsOutsideClusterMonitoring verifies the
// audit only walks drops that are actually merged into the relabel secret:
// a managed-shape ARC in another namespace is left alone.
func TestAuditForeignIDStamps_IgnoresARCsOutsideClusterMonitoring(t *testing.T) {
	target := auditTestRule("TargetAlert", "up == 1")
	targetID := alertrule.GetAlertingRuleId(&target)
	peer := auditTestRule("PeerAlert", "up == 0")

	stamp := BuildRuleStamp(target.Alert,
		StampEligibleLabels(EffectiveRuleLabels(nil, target.Labels)), targetID)
	otherNS := stampTestARC("other-namespace", "arc-target", targetID, stamp)
	before := otherNS.DeepCopy()

	foreign := newARC("openshift-monitoring", "arc-foreign", "", nil, nil)
	foreign.Spec = osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
		foreignStampConfig("^"+peer.Alert+"$", targetID),
	}}

	mock := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
		"other-namespace/arc-target":       otherNS,
		"openshift-monitoring/arc-foreign": foreign,
	}}
	rrm := newStampReconcileRRM(t, mock,
		stampPR("openshift-monitoring", "target-rules", nil, target),
		stampPR("openshift-monitoring", "peer-rules", nil, peer))

	rrm.auditForeignIDStamps(context.Background())

	require.Zero(t, mock.updates)
	require.Equal(t, before.Spec, mock.arcs["other-namespace/arc-target"].Spec)
}

func TestProspectiveRuleDropConflict_UsesIDAtDrop(t *testing.T) {
	const targetID = "target"
	peer := auditTestRule("PeerAlert", "up == 0")
	peers := []ForeignStampPeer{{Rule: &peer, ID: "peer"}}
	foreign := newARC(ClusterMonitoringNamespace, "arc-a", "", nil, nil)
	foreign.Spec.Configs = []osmv1.RelabelConfig{
		foreignStampConfig("[", targetID),
		foreignStampConfig("^P(e)erAlert$", "targ${1}t"),
	}
	drop := osmv1.RelabelConfig{Action: "Drop", SourceLabels: []osmv1.LabelName{AlertRuleLabelId}, Regex: targetID}
	overwrite := foreignStampConfig("^PeerAlert$", "peer")
	for _, tc := range []struct {
		name     string
		configs  []osmv1.RelabelConfig
		conflict bool
	}{
		{"foreign ID reaches Drop", []osmv1.RelabelConfig{drop}, true},
		{"retained config replaces foreign ID", []osmv1.RelabelConfig{overwrite, drop}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conflict, err := ProspectiveRuleDropConflict([]osmv1.AlertRelabelConfig{*foreign}, peers, targetID,
				ClusterMonitoringNamespace, "arc-b", tc.configs)
			require.NoError(t, err)
			require.Equal(t, tc.conflict, conflict != nil)
		})
	}
}
