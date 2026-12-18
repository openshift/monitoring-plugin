package k8s

import (
	"context"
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

func (m *arcGetPanicInterface) Delete(_ context.Context, _, _ string, _ metav1.DeleteOptions) error {
	return nil
}

// stubNamespaceManager implements NamespaceInterface for tests.
type stubNamespaceManager struct {
	platformNamespaces map[string]bool
}

func (s *stubNamespaceManager) IsClusterMonitoringNamespace(name string) bool {
	return s.platformNamespaces[name]
}

func TestAlertFacingRulesIncludeSameIDCopies(t *testing.T) {
	for _, userPrimary := range []bool{false, true} {
		t.Run(map[bool]string{false: "platform-primary", true: "user-primary"}[userPrimary], func(t *testing.T) {
			platform := CachedRule{Rule: monitoringv1.Rule{Alert: "SharedAlert", Labels: map[string]string{
				AlertRuleLabelId: "shared", PrometheusRuleLabelNamespace: ClusterMonitoringNamespace,
			}}}
			user := CachedRule{UserWorkload: true, OriginalLabels: map[string]string{"namespace": "authored"},
				Rule: monitoringv1.Rule{Alert: "SharedAlert", Labels: map[string]string{
					AlertRuleLabelId: "shared", PrometheusRuleLabelNamespace: "tenant", "namespace": "tenant",
				}}}
			primary, copy := platform, user
			if userPrimary {
				primary, copy = user, platform
			}
			primary.fileCopies = []CachedRule{copy}
			rrm := &relabeledRulesManager{relabeledRules: map[string]CachedRule{"shared": primary}}
			list := rrm.List(t.Context())
			require.Len(t, list, 2)
			for _, source := range []string{AlertSourcePlatform, AlertSourceUser} {
				got, found := rrm.GetForSource(t.Context(), "shared", source)
				require.True(t, found)
				require.Equal(t, source, got.Labels[AlertSourceLabel])
				if source == AlertSourceUser {
					require.Equal(t, "authored", got.Labels["namespace"])
				}
				got.Labels["mutated"] = "yes"
			}
			require.NotContains(t, primary.Labels, "mutated")
			require.NotContains(t, copy.Labels, "mutated")

			copy.Labels[AlertRuleDroppedLabel] = AlertRuleDroppedValue
			require.Len(t, rrm.List(t.Context()), 1, "a dropped copy must not hide its retained primary")
			copy.Labels[AlertRuleDroppedLabel] = ""
			primary.Labels[AlertRuleDroppedLabel] = AlertRuleDroppedValue
			require.Len(t, rrm.List(t.Context()), 1, "a dropped primary must not hide its retained copy")
			_, found := rrm.GetForSource(t.Context(), "missing", AlertSourcePlatform)
			require.False(t, found)
		})
	}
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
// rule content defined in several CRs with distinct effective labels.
func TestCollectAlerts_DuplicateRulesAcrossCRsRecordAllFiles(t *testing.T) {
	rrm, id := platformRuleCacheFixture(t)
	store := rrm.prometheusRulesInformer.GetStore()
	prA := store.List()[0].(*monitoringv1.PrometheusRule).DeepCopy()
	prA.UID = "uid-a"
	require.NoError(t, store.Update(prA))
	prB := prA.DeepCopy()
	prB.Name = "platform-rules-b"
	prB.UID = "uid-b"
	prB.Spec.Groups[0].Labels = map[string]string{"cluster": "b"}
	require.NoError(t, store.Add(prB))

	alerts, allRuleIDs := rrm.collectAlerts(context.Background(), nil)
	require.Len(t, alerts, 1)
	require.Len(t, allRuleIDs, 1)
	require.Contains(t, alerts, id)
	rrm.relabeledRules = alerts
	snapshot, _ := rrm.Snapshot(context.Background())
	require.Len(t, snapshot, 2)
	byFile := make(map[string]string)
	for _, entry := range snapshot {
		require.Len(t, entry.PrometheusRuleFiles, 1)
		byFile[entry.PrometheusRuleFiles[0]] = entry.OriginalLabels["cluster"]
	}
	require.Equal(t, map[string]string{
		"openshift-monitoring-platform-rules-uid-a.yaml":   "",
		"openshift-monitoring-platform-rules-b-uid-b.yaml": "b",
	}, byFile)

	user := prA.DeepCopy()
	user.Namespace = "user-project"
	user.UID = "uid-user"
	require.NoError(t, store.Add(user))
	rrm.relabeledRules, _ = rrm.collectAlerts(t.Context(), nil)
	snapshot, _ = rrm.Snapshot(t.Context())
	require.Len(t, snapshot, 3)
	for _, entry := range snapshot {
		require.NotContains(t, entry.Labels, AlertRuleLabelId)
	}
}

func TestCollectAlerts_DroppedRuleKeepsNonDropRelabeling(t *testing.T) {
	rrm, id := platformRuleCacheFixture(t)

	replace := relabel.DefaultRelabelConfig
	replace.SourceLabels = model.LabelNames{"severity"}
	replace.TargetLabel = "severity"
	replace.Replacement = "critical"
	replace.NameValidationScheme = model.UTF8Validation

	drop := relabel.DefaultRelabelConfig
	drop.Action = relabel.Drop
	drop.SourceLabels = model.LabelNames{"severity"}
	drop.Regex = relabel.MustNewRegexp("critical")
	drop.NameValidationScheme = model.UTF8Validation

	alerts, _ := rrm.collectAlerts(context.Background(), []*relabel.Config{&replace, &drop})
	cached, ok := alerts[id]
	require.True(t, ok, "expected the dropped rule to be retained in the cache")
	require.True(t, IsDroppedRule(cached.Labels))
	require.Equal(t, "critical", cached.Labels["severity"], "dropped rules must keep non-Drop relabeling")
}

func TestRelabelWithoutDrop(t *testing.T) {
	replace := relabel.DefaultRelabelConfig
	replace.NameValidationScheme = model.UTF8Validation
	replace.SourceLabels = model.LabelNames{"severity"}
	replace.TargetLabel = "severity"
	replace.Replacement = "critical"

	drop := relabel.DefaultRelabelConfig
	drop.NameValidationScheme = model.UTF8Validation
	drop.Action = relabel.Drop
	drop.SourceLabels = model.LabelNames{"severity"}
	drop.Regex = relabel.MustNewRegexp("critical")

	keep := relabel.DefaultRelabelConfig
	keep.NameValidationScheme = model.UTF8Validation
	keep.Action = relabel.Keep
	keep.SourceLabels = model.LabelNames{"severity"}
	keep.Regex = relabel.MustNewRegexp("none")

	t.Run("applies non-drop configs to the dropped rule", func(t *testing.T) {
		got := relabelWithoutDrop(
			map[string]string{"severity": "warning"},
			[]*relabel.Config{&replace, &drop},
		)
		require.Equal(t, map[string]string{"severity": "critical"}, got)
	})

	t.Run("applies configs preceding a non-matching Keep", func(t *testing.T) {
		got := relabelWithoutDrop(
			map[string]string{"severity": "warning"},
			[]*relabel.Config{&replace, &keep},
		)
		require.Equal(t, map[string]string{"severity": "critical"}, got)
	})

	t.Run("returns the input labels when only halting configs remain", func(t *testing.T) {
		got := relabelWithoutDrop(
			map[string]string{"severity": "warning"},
			[]*relabel.Config{&keep},
		)
		require.Equal(t, map[string]string{"severity": "warning"}, got)
	})
}

func TestCollectAlerts_UserRuleGroupNamespaceIsNotCached(t *testing.T) {
	newManager := func(t *testing.T, promRule *monitoringv1.PrometheusRule) *relabeledRulesManager {
		t.Helper()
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
		return &relabeledRulesManager{
			namespaceManager: &stubNamespaceManager{
				platformNamespaces: map[string]bool{"openshift-monitoring": true},
			},
			alertRelabelConfigs:     &arcGetPanicInterface{},
			prometheusRulesInformer: prometheusRulesInformer,
		}
	}

	newRule := func(namespace, name string) *monitoringv1.PrometheusRule {
		return &monitoringv1.PrometheusRule{
			ObjectMeta: metav1.ObjectMeta{Namespace: namespace, Name: name},
			Spec: monitoringv1.PrometheusRuleSpec{
				Groups: []monitoringv1.RuleGroup{{
					Name:   "group-a",
					Labels: map[string]string{"namespace": "target"},
					Rules: []monitoringv1.Rule{{
						Alert: "NamespacedAlert",
						Expr:  intstr.FromString("up == 0"),
					}},
				}},
			},
		}
	}

	t.Run("user workload rule records the authored namespace separately", func(t *testing.T) {
		promRule := newRule("user-ns", "user-rules")
		rrm := newManager(t, promRule)

		alerts, _ := rrm.collectAlerts(context.Background(), nil)
		id := alertrule.GetAlertingRuleId(&promRule.Spec.Groups[0].Rules[0])
		entry, ok := alerts[id]
		require.True(t, ok, "expected the user rule to be cached")
		require.Equal(t, "target", entry.OriginalLabels["namespace"])
		require.NotContains(t, entry.Labels, "namespace")
		require.Equal(t, "user-ns", entry.Labels[PrometheusRuleLabelNamespace])
		require.True(t, entry.UserWorkload)
	})

	t.Run("platform rule keeps the group namespace", func(t *testing.T) {
		promRule := newRule("openshift-monitoring", "platform-rules")
		rrm := newManager(t, promRule)

		alerts, _ := rrm.collectAlerts(context.Background(), nil)
		id := alertrule.GetAlertingRuleId(&promRule.Spec.Groups[0].Rules[0])
		entry, ok := alerts[id]
		require.True(t, ok, "expected the platform rule to be cached")
		require.Equal(t, "target", entry.OriginalLabels["namespace"])
		require.Equal(t, "target", entry.Labels["namespace"])
		require.False(t, entry.UserWorkload)
	})
}
