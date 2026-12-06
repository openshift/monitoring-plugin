package k8s

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/apimachinery/pkg/watch"
	kubefake "k8s.io/client-go/kubernetes/fake"
	kubetesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"
	cachetesting "k8s.io/client-go/tools/cache/testing"

	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

func TestRelabeledRulesRetriesSecretWithoutBlockingRuleUpdates(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	newRule := func(name string) *monitoringv1.PrometheusRule {
		return &monitoringv1.PrometheusRule{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ClusterMonitoringNamespace},
			Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "test", Rules: []monitoringv1.Rule{
				{Alert: name, Expr: intstr.FromString("vector(1)")},
			}}}},
		}
	}
	source := cachetesting.NewFakeControllerSource()
	defer source.Shutdown()
	source.Add(newRule("Initial"))
	core := kubefake.NewClientset(&corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: AlertRelabelConfigSecretName, Namespace: ClusterMonitoringNamespace},
		Data: map[string][]byte{
			AlertRelabelConfigSecretKey: []byte("- target_label: team\n  replacement: platform\n"),
		},
	})
	informer := cache.NewSharedIndexInformer(cache.ToListWatcherWithWatchListSemantics(&cache.ListWatch{
		ListWithContextFunc: func(_ context.Context, options metav1.ListOptions) (runtime.Object, error) {
			return source.List(options)
		},
		WatchFuncWithContext: func(_ context.Context, options metav1.ListOptions) (watch.Interface, error) {
			return source.Watch(options)
		},
	}, core), &monitoringv1.PrometheusRule{}, 0, cache.Indexers{})
	var unavailable atomic.Bool
	var errorsSeen atomic.Int32
	unavailable.Store(true)
	core.PrependReactor("get", "secrets", func(kubetesting.Action) (bool, runtime.Object, error) {
		if unavailable.Load() {
			errorsSeen.Add(1)
			return true, nil, errors.New("transient API error")
		}
		return false, nil, nil
	})
	manager, err := startRelabeledRulesManager(ctx, &stubNamespaceManager{map[string]bool{ClusterMonitoringNamespace: true}}, &arcGetPanicInterface{}, informer, core, false)
	require.NoError(t, err)
	require.Eventually(t, func() bool { return errorsSeen.Load() > 0 }, time.Second, 10*time.Millisecond)
	rules, _, err := manager.Snapshot(ctx)
	require.Error(t, err)
	require.Empty(t, rules)

	unavailable.Store(false)
	manager.queue.Add(relabeledRulesSyncKeySecret)
	require.Eventually(t, func() bool {
		rules, configs, err := manager.Snapshot(ctx)
		return err == nil && len(configs) == 1 && len(rules) == 1 && rules[0].Labels["team"] == "platform"
	}, time.Second, 10*time.Millisecond)

	unavailable.Store(true)
	previousErrors := errorsSeen.Load()
	manager.queue.Add(relabeledRulesSyncKeySecret)
	require.Eventually(t, func() bool { return errorsSeen.Load() > previousErrors }, time.Second, 10*time.Millisecond)
	source.Add(newRule("Added"))
	require.Eventually(t, func() bool {
		rules, configs, err := manager.Snapshot(ctx)
		if err != nil || len(configs) != 1 || len(rules) != 2 {
			return false
		}
		return rules[0].Labels["team"] == "platform" && rules[1].Labels["team"] == "platform"
	}, time.Second, 10*time.Millisecond)
}

func TestRelabeledRulesManagerOrphanCleanupGated(t *testing.T) {
	newRule := func(name string) *monitoringv1.PrometheusRule {
		return &monitoringv1.PrometheusRule{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ClusterMonitoringNamespace},
			Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "test", Rules: []monitoringv1.Rule{
				{Alert: name, Expr: intstr.FromString("vector(1)")},
			}}}},
		}
	}
	for _, tc := range []struct {
		name    string
		cleanup bool
	}{
		{name: "cleanup enabled marks orphans", cleanup: true},
		{name: "cleanup disabled never writes AlertRelabelConfigs", cleanup: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			source := cachetesting.NewFakeControllerSource()
			defer source.Shutdown()
			source.Add(newRule("Initial"))
			core := kubefake.NewClientset(&corev1.Secret{
				ObjectMeta: metav1.ObjectMeta{Name: AlertRelabelConfigSecretName, Namespace: ClusterMonitoringNamespace},
				Data: map[string][]byte{
					AlertRelabelConfigSecretKey: []byte("- target_label: team\n  replacement: platform\n"),
				},
			})
			informer := cache.NewSharedIndexInformer(cache.ToListWatcherWithWatchListSemantics(&cache.ListWatch{
				ListWithContextFunc: func(_ context.Context, options metav1.ListOptions) (runtime.Object, error) {
					return source.List(options)
				},
				WatchFuncWithContext: func(_ context.Context, options metav1.ListOptions) (watch.Interface, error) {
					return source.Watch(options)
				},
			}, core), &monitoringv1.PrometheusRule{}, 0, cache.Indexers{})
			arcs := &mockARCInterface{arcs: map[string]*osmv1.AlertRelabelConfig{
				ClusterMonitoringNamespace + "/orphan": newARC(ClusterMonitoringNamespace, "orphan", "dead-rule-id", nil, nil),
			}}
			manager, err := startRelabeledRulesManager(ctx, &stubNamespaceManager{map[string]bool{ClusterMonitoringNamespace: true}}, arcs, informer, core, tc.cleanup)
			require.NoError(t, err)

			// The initial sync and a later PrometheusRule event both take
			// the code path that decides whether to run orphan cleanup.
			require.Eventually(t, func() bool {
				rules, _, err := manager.Snapshot(ctx)
				return err == nil && len(rules) == 1
			}, time.Second, 10*time.Millisecond)
			source.Add(newRule("Second"))
			require.Eventually(t, func() bool {
				rules, _, err := manager.Snapshot(ctx)
				return err == nil && len(rules) == 2
			}, time.Second, 10*time.Millisecond)

			_, marked := arcs.arcs[ClusterMonitoringNamespace+"/orphan"].Annotations[orphanedSinceAnnotation]
			if tc.cleanup {
				require.True(t, marked, "orphan cleanup should mark the orphaned AlertRelabelConfig")
			} else {
				require.False(t, marked, "orphan cleanup must not write AlertRelabelConfigs when disabled")
				require.Empty(t, arcs.deleted)
			}
		})
	}
}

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

func (m *arcGetPanicInterface) Delete(_ context.Context, _, _ string) error {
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
