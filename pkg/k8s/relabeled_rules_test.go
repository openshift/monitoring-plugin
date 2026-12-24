package k8s

import (
	"context"
	"fmt"
	"testing"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/tools/cache"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// arcGetPanicInterface implements AlertRelabelConfigInterface and panics if
// Get is called. It is used to verify that the sync path never calls Get.
type arcGetPanicInterface struct {
	arcs []osmv1.AlertRelabelConfig
}

func (m *arcGetPanicInterface) List(_ context.Context, namespace string) ([]osmv1.AlertRelabelConfig, error) {
	if namespace == "" {
		return m.arcs, nil
	}
	var filtered []osmv1.AlertRelabelConfig
	for _, a := range m.arcs {
		if a.Namespace == namespace {
			filtered = append(filtered, a)
		}
	}
	return filtered, nil
}

func (m *arcGetPanicInterface) Get(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
	panic("Get must not be called during sync; use the arcByName cache map instead")
}

func (m *arcGetPanicInterface) Create(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
	return &arc, nil
}

func (m *arcGetPanicInterface) Update(_ context.Context, _ osmv1.AlertRelabelConfig) error {
	return nil
}

func (m *arcGetPanicInterface) Delete(_ context.Context, _ osmv1.AlertRelabelConfig) error {
	return nil
}

// stubNamespaceManager implements NamespaceInterface for tests.
type stubNamespaceManager struct {
	platformNamespaces map[string]bool
}

func (s *stubNamespaceManager) IsClusterMonitoringNamespace(name string) bool {
	return s.platformNamespaces[name]
}

// TestDetermineManagedBy_NeverCallsGet verifies that determineManagedBy
// uses the pre-fetched arcByName map and never issues a live Get call,
// even for platform-namespace rules with a matching ARC.
func TestDetermineManagedBy_NeverCallsGet(t *testing.T) {
	const (
		namespace    = "openshift-monitoring"
		promRuleName = "test-rule"
		alertRuleID  = "abc123"
	)

	arcName := GetAlertRelabelConfigName(promRuleName, alertRuleID)
	arc := osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Namespace: namespace,
			Name:      arcName,
			Annotations: map[string]string{
				"argocd.argoproj.io/managed-by": "some-app",
			},
		},
	}

	rrm := &relabeledRulesManager{
		// arcGetPanicInterface panics if Get is called — this is the guard.
		alertRelabelConfigs: &arcGetPanicInterface{arcs: []osmv1.AlertRelabelConfig{arc}},
		namespaceManager: &stubNamespaceManager{
			platformNamespaces: map[string]bool{namespace: true},
		},
	}

	promRule := &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{
			Namespace: namespace,
			Name:      promRuleName,
		},
	}

	// Build arcByName from List (no Get call).
	arcByName := rrm.arcsByName(context.Background())

	// This must not panic (i.e. must not call Get).
	ruleManagedBy, relabelConfigManagedBy := rrm.determineManagedBy(promRule, alertRuleID, arcByName)

	if ruleManagedBy != "" {
		t.Errorf("expected empty ruleManagedBy, got %q", ruleManagedBy)
	}
	if relabelConfigManagedBy != managementlabels.ManagedByGitOps {
		t.Errorf("expected relabelConfigManagedBy=%q, got %q", managementlabels.ManagedByGitOps, relabelConfigManagedBy)
	}
}

// TestDetermineManagedBy_NoARCMatch verifies that a platform rule with no
// matching ARC in the cache produces empty relabelConfigManagedBy.
func TestDetermineManagedBy_NoARCMatch(t *testing.T) {
	const namespace = "openshift-monitoring"

	rrm := &relabeledRulesManager{
		alertRelabelConfigs: &arcGetPanicInterface{arcs: nil},
		namespaceManager: &stubNamespaceManager{
			platformNamespaces: map[string]bool{namespace: true},
		},
	}

	promRule := &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{
			Namespace: namespace,
			Name:      "some-rule",
		},
	}

	arcByName := rrm.arcsByName(context.Background())
	_, relabelConfigManagedBy := rrm.determineManagedBy(promRule, "no-match-id", arcByName)

	if relabelConfigManagedBy != "" {
		t.Errorf("expected empty relabelConfigManagedBy for no ARC match, got %q", relabelConfigManagedBy)
	}
}

// TestDetermineManagedBy_NonPlatformRuleSkipsARCLookup verifies that a
// user-workload rule (non-platform namespace) does not consult ARCs at all.
func TestDetermineManagedBy_NonPlatformRuleSkipsARCLookup(t *testing.T) {
	rrm := &relabeledRulesManager{
		// Non-nil but panics on Get — confirms no lookup occurs.
		alertRelabelConfigs: &arcGetPanicInterface{arcs: nil},
		namespaceManager:    &stubNamespaceManager{platformNamespaces: map[string]bool{}},
	}

	promRule := &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{
			Namespace: "user-namespace",
			Name:      "user-rule",
		},
	}

	arcByName := rrm.arcsByName(context.Background())
	_, relabelConfigManagedBy := rrm.determineManagedBy(promRule, "some-id", arcByName)

	if relabelConfigManagedBy != "" {
		t.Errorf("expected empty relabelConfigManagedBy for non-platform rule, got %q", relabelConfigManagedBy)
	}
}

func platformRuleCacheFixture(t *testing.T) (*relabeledRulesManager, string) {
	t.Helper()
	promRule := &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{
			Namespace: "openshift-monitoring",
			Name:      "platform-rules",
		},
		Spec: monitoringv1.PrometheusRuleSpec{
			Groups: []monitoringv1.RuleGroup{{
				Name: "group-a",
				Rules: []monitoringv1.Rule{{
					Alert: "DroppedAlert",
					Expr:  intstr.FromString("up == 0"),
					Labels: map[string]string{
						"severity": "warning",
					},
				}},
			}},
		},
	}

	// Seed the informer store directly; the list/watch funcs must never run.
	panicListWatch := &cache.ListWatch{
		ListWithContextFunc: func(_ context.Context, _ metav1.ListOptions) (runtime.Object, error) {
			panic("list must not be called; the store is seeded directly")
		},
		WatchFuncWithContext: func(_ context.Context, _ metav1.ListOptions) (watch.Interface, error) {
			panic("watch must not be called; the store is seeded directly")
		},
	}
	prometheusRulesInformer := cache.NewSharedIndexInformer(
		panicListWatch, &monitoringv1.PrometheusRule{}, resyncPeriod, cache.Indexers{},
	)
	if err := prometheusRulesInformer.GetStore().Add(promRule); err != nil {
		t.Fatalf("failed to seed informer store: %v", err)
	}

	rrm := &relabeledRulesManager{
		namespaceManager: &stubNamespaceManager{
			platformNamespaces: map[string]bool{"openshift-monitoring": true},
		},
		alertRelabelConfigs:     &arcGetPanicInterface{},
		prometheusRulesInformer: prometheusRulesInformer,
	}
	return rrm, alertrule.GetAlertingRuleId(&promRule.Spec.Groups[0].Rules[0])
}

func TestCollectAlerts_ReplaceCannotMarkRuleDropped(t *testing.T) {
	rrm, expectedID := platformRuleCacheFixture(t)
	ctx := context.Background()
	replace := relabel.DefaultRelabelConfig
	replace.TargetLabel = AlertRuleDroppedLabel
	replace.Replacement = AlertRuleDroppedValue
	rrm.relabeledRules, _ = rrm.collectAlerts(ctx, []*relabel.Config{&replace})

	visible := rrm.List(ctx)
	if len(visible) != 1 {
		t.Fatalf("expected List() to return one rule after Replace, got %d", len(visible))
	}

	if got := visible[0].Labels[AlertRuleLabelId]; got != expectedID {
		t.Errorf("expected visible rule ID %q, got %q", expectedID, got)
	}
}

func TestCollectAlerts_GroupLabelsPreserveRuleID(t *testing.T) {
	rrm, id := platformRuleCacheFixture(t)
	store := rrm.prometheusRulesInformer.GetStore()
	pr := store.List()[0].(*monitoringv1.PrometheusRule).DeepCopy()
	pr.Spec.Groups[0].Labels = map[string]string{"team": "storage", "severity": "critical"}
	require.NoError(t, store.Update(pr))

	drop := relabel.DefaultRelabelConfig
	drop.Action = relabel.Drop
	drop.SourceLabels = model.LabelNames{"team", "severity"}
	drop.Regex = relabel.MustNewRegexp("storage;warning")
	entries, _ := rrm.collectAlerts(context.Background(), []*relabel.Config{&drop})
	require.Contains(t, entries, id)
	entry := entries[id]
	require.True(t, IsDroppedRule(entry.Labels))
	require.Equal(t, map[string]string{"team": "storage", "severity": "warning"}, entry.OriginalLabels)
	require.Equal(t, id, entry.Labels[AlertRuleLabelId])
}

type namespaceLookupFunc func(string) bool

func (f namespaceLookupFunc) IsClusterMonitoringNamespace(name string) bool { return f(name) }

func TestRuleSnapshotDuringDropSync(t *testing.T) {
	ctx := context.Background()
	rrm, id := platformRuleCacheFixture(t)
	rrm.secretInformer = cache.NewSharedIndexInformer(&cache.ListWatch{}, &corev1.Secret{}, resyncPeriod, cache.Indexers{})
	require.NoError(t, rrm.sync(ctx, relabeledRulesSyncKeySecret))
	require.NoError(t, rrm.secretInformer.GetStore().Add(&corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Namespace: ClusterMonitoringNamespace, Name: AlertRelabelConfigSecretName},
		Data:       map[string][]byte{AlertRelabelConfigSecretKey: []byte("- action: drop\n  source_labels: [alertname]\n  regex: DroppedAlert\n")},
	}))

	// Inspect the published snapshot while sync is collecting the replacement.
	observed := false
	rrm.namespaceManager = namespaceLookupFunc(func(string) bool {
		rules, configs := rrm.Snapshot(ctx)
		require.Empty(t, configs)
		require.Len(t, rules, 1)
		require.False(t, IsDroppedRule(rules[0].Labels))
		observed = true
		return true
	})
	require.NoError(t, rrm.sync(ctx, relabeledRulesSyncKeySecret))
	require.True(t, observed)
	rules, configs := rrm.Snapshot(ctx)
	require.Len(t, configs, 1)
	require.Len(t, rules, 1)
	require.True(t, IsDroppedRule(rules[0].Labels))
	require.Equal(t, id, rules[0].Labels[AlertRuleLabelId])
}

func TestCollectAlerts_DroppedPlatformRuleRetainedWithID(t *testing.T) {
	rrm, expectedID := platformRuleCacheFixture(t)
	dropByAlertName := []*relabel.Config{{
		SourceLabels:         model.LabelNames{managementlabels.AlertNameLabel},
		Regex:                relabel.MustNewRegexp("DroppedAlert"),
		Action:               relabel.Drop,
		NameValidationScheme: model.UTF8Validation,
	}}
	alerts, _ := rrm.collectAlerts(context.Background(), dropByAlertName)
	cached, ok := alerts[expectedID]
	if !ok {
		t.Fatalf("expected dropped rule %q to be retained in the cache", expectedID)
	}

	if !IsDroppedRule(cached.Labels) {
		t.Errorf("expected retained rule to carry the dropped marker, labels: %v", cached.Labels)
	}
	if got := cached.Labels[AlertRuleLabelId]; got != expectedID {
		t.Errorf("label[%s]: want %q, got %q", AlertRuleLabelId, expectedID, got)
	}
	if got := cached.Labels[PrometheusRuleLabelNamespace]; got != "openshift-monitoring" {
		t.Errorf("label[%s]: want %q, got %q", PrometheusRuleLabelNamespace, "openshift-monitoring", got)
	}
	if got := cached.Labels[PrometheusRuleLabelName]; got != "platform-rules" {
		t.Errorf("label[%s]: want %q, got %q", PrometheusRuleLabelName, "platform-rules", got)
	}
	if got := cached.Labels["severity"]; got != "warning" {
		t.Errorf("label[severity]: want %q, got %q", "warning", got)
	}

	// Alert-facing consumers (get_alerts.go) must not see the dropped rule.
	rrm.relabeledRules = alerts
	if got := rrm.List(context.Background()); len(got) != 0 {
		t.Errorf("expected List() to exclude the dropped rule, got %d entries", len(got))
	}
	// The rules API must still resolve the dropped rule's identity.
	if got, _ := rrm.Snapshot(context.Background()); len(got) != 1 {
		t.Errorf("expected Snapshot() to return the dropped rule, got %d entries", len(got))
	}
}

// TestCollectAlerts_DuplicateRulesAcrossCRsRecordAllFiles covers the same
// rule content defined in several PrometheusRule CRs: the shared computed ID
// keeps one cache entry that must record every CR's rule file, so the rules
// API can resolve each live copy Prometheus serves.
func TestCollectAlerts_DuplicateRulesAcrossCRsRecordAllFiles(t *testing.T) {
	rrm, id := platformRuleCacheFixture(t)
	store := rrm.prometheusRulesInformer.GetStore()
	prA := store.List()[0].(*monitoringv1.PrometheusRule).DeepCopy()
	prA.UID = "uid-a"
	require.NoError(t, store.Update(prA))
	prB := prA.DeepCopy()
	prB.Name = "platform-rules-b"
	prB.UID = "uid-b"
	require.NoError(t, store.Add(prB))

	alerts, allRuleIDs := rrm.collectAlerts(context.Background(), nil)
	require.Len(t, alerts, 1)
	require.Len(t, allRuleIDs, 1)
	entry, ok := alerts[id]
	require.True(t, ok, "expected the shared rule to be cached under its computed ID")
	require.ElementsMatch(t, []string{
		"openshift-monitoring-platform-rules-uid-a.yaml",
		"openshift-monitoring-platform-rules-b-uid-b.yaml",
	}, entry.PrometheusRuleFiles)
	// Identical copies stay a manageable true clone: both origins are
	// recorded with their CR and group provenance, and the entry keeps
	// serving the writable ID.
	require.False(t, entry.AmbiguousClone)
	require.Len(t, entry.Origins, 2)
	require.Equal(t, "platform-rules", entry.Origins[0].PrometheusRuleName)
	require.Equal(t, "group-a", entry.Origins[0].GroupName)
	require.Equal(t, "platform-rules-b", entry.Origins[1].PrometheusRuleName)
	require.Equal(t, "group-a", entry.Origins[1].GroupName)
	require.Equal(t, entry.OriginalLabels, entry.Origins[0].EffectiveLabels)
	require.Equal(t, entry.OriginalLabels, entry.Origins[1].EffectiveLabels)
}

// TestCollectAlerts_ClonesWithDifferentGroupDefaultsAreAmbiguous covers same-
// content copies whose group defaults differ: the content-based ID ignores
// group labels, so both copies compute to one entry, but they are no longer
// interchangeable. The entry must record each origin's effective labels and
// be marked ambiguous so the rules APIs do not expose a writable ID that
// cannot safely represent all copies.
func TestCollectAlerts_ClonesWithDifferentGroupDefaultsAreAmbiguous(t *testing.T) {
	rrm, id := platformRuleCacheFixture(t)
	store := rrm.prometheusRulesInformer.GetStore()
	prA := store.List()[0].(*monitoringv1.PrometheusRule).DeepCopy()
	prA.UID = "uid-a"
	require.NoError(t, store.Update(prA))
	prB := prA.DeepCopy()
	prB.Name = "platform-rules-b"
	prB.UID = "uid-b"
	// The rule content is identical; only the group defaults differ.
	prB.Spec.Groups[0].Labels = map[string]string{"team": "infra"}
	require.NoError(t, store.Add(prB))

	alerts, allRuleIDs := rrm.collectAlerts(context.Background(), nil)
	require.Len(t, alerts, 1)
	require.Len(t, allRuleIDs, 1)
	entry, ok := alerts[id]
	require.True(t, ok, "expected the shared rule to be cached under its computed ID")
	require.True(t, entry.AmbiguousClone, "clones with different effective labels must not stay writable")
	require.Len(t, entry.Origins, 2)
	// Each origin keeps its own effective labels for provenance.
	require.Equal(t, map[string]string{"severity": "warning"}, entry.Origins[0].EffectiveLabels)
	require.Equal(t, map[string]string{"severity": "warning", "team": "infra"}, entry.Origins[1].EffectiveLabels)
	require.ElementsMatch(t, []string{
		"openshift-monitoring-platform-rules-uid-a.yaml",
		"openshift-monitoring-platform-rules-b-uid-b.yaml",
	}, entry.PrometheusRuleFiles)
}

type orderedRuleStore struct {
	cache.Store
	objects []interface{}
}

func (s orderedRuleStore) List() []interface{} { return s.objects }

type orderedRulesInformer struct {
	cache.SharedIndexInformer
	store cache.Store
}

func (i orderedRulesInformer) GetStore() cache.Store { return i.store }

func TestCollectAlerts_ClonesUseDeterministicRepresentative(t *testing.T) {
	for _, differentDefaults := range []bool{false, true} {
		t.Run(fmt.Sprintf("different defaults=%t", differentDefaults), func(t *testing.T) {
			manager, id := platformRuleCacheFixture(t)
			canonical := manager.prometheusRulesInformer.GetStore().List()[0].(*monitoringv1.PrometheusRule).DeepCopy()
			canonical.Spec.Groups[0].Rules[0].Annotations = map[string]string{"summary": "canonical"}
			controller := true
			canonical.OwnerReferences = []metav1.OwnerReference{{
				Kind: "AlertingRule", Name: "canonical-owner", Controller: &controller,
			}}
			laterGroup := canonical.Spec.Groups[0].DeepCopy()
			laterGroup.Name = "group-z"
			laterGroup.Rules[0].Annotations["summary"] = "later group"
			canonical.Spec.Groups = append([]monitoringv1.RuleGroup{*laterGroup}, canonical.Spec.Groups...)
			laterName := canonical.DeepCopy()
			laterName.Name += "-b"
			laterName.OwnerReferences = nil
			laterName.Annotations = map[string]string{"argocd.argoproj.io/managed-by": "other"}
			laterName.Spec.Groups[0].Rules[0].Annotations["summary"] = "other"
			if differentDefaults {
				laterName.Spec.Groups[0].Labels = map[string]string{"team": "other"}
			}
			laterNamespace := laterName.DeepCopy()
			laterNamespace.Namespace = "user-namespace"
			laterNamespace.Name = "aaa"
			manager.alertRelabelConfigs = &arcGetPanicInterface{arcs: []osmv1.AlertRelabelConfig{{
				ObjectMeta: metav1.ObjectMeta{
					Namespace: canonical.Namespace,
					Name:      GetAlertRelabelConfigName(canonical.Name, id),
					Annotations: map[string]string{
						"argocd.argoproj.io/managed-by": "canonical",
					},
				},
			}}}
			manager.prometheusRulesInformer = orderedRulesInformer{
				store: orderedRuleStore{objects: []interface{}{canonical}},
			}
			before := canonical.DeepCopy()
			expected, _ := manager.collectAlerts(context.Background(), nil)

			for _, objects := range [][]interface{}{
				{canonical, laterName, laterNamespace},
				{laterNamespace, laterName, canonical},
				{laterName, canonical, laterNamespace},
			} {
				manager.prometheusRulesInformer = orderedRulesInformer{
					store: orderedRuleStore{objects: objects},
				}
				alerts, _ := manager.collectAlerts(context.Background(), nil)
				entry := alerts[id]
				require.Equal(t, expected[id].Rule, entry.Rule)
				require.Equal(t, expected[id].OriginalLabels, entry.OriginalLabels)
				require.Equal(t, expected[id].UserWorkload, entry.UserWorkload)
				require.Equal(t, differentDefaults, entry.AmbiguousClone)
				require.Len(t, entry.Origins, 6)
				require.Equal(t, canonical.Namespace, entry.Origins[0].PrometheusRuleNamespace)
				require.Equal(t, canonical.Name, entry.Origins[0].PrometheusRuleName)
				require.Equal(t, "group-a", entry.Origins[0].GroupName)
				require.Equal(t, "canonical", entry.Annotations["summary"])
			}
			require.Equal(t, before, canonical, "collection must not mutate informer objects")
		})
	}
}
