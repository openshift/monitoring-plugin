package metrics

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

type mockAlertsFetcher struct {
	alerts []k8s.PrometheusAlert
	err    error
	fetch  func(context.Context, k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error)
}

func TestRegisterRollsBackCollectorWhenElectionSetupFails(t *testing.T) {
	registry := prometheus.NewRegistry()
	_, _, err := Register(t.Context(), registry, &mockAlertsFetcher{}, &rest.Config{
		TLSClientConfig: rest.TLSClientConfig{Insecure: true, CAData: []byte("invalid CA")},
	}, nil)
	require.ErrorContains(t, err, "start metrics leader election")
	require.NoError(t, registry.Register(NewAlertsCollector(&mockAlertsFetcher{}, DefaultSyncInterval)),
		"collector registration must be rolled back")
}

func (m *mockAlertsFetcher) EnrichAlerts(ctx context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
	if m.fetch != nil {
		return m.fetch(ctx, req)
	}
	return m.filterBySource(req), nil, m.err
}

// filterBySource emulates the alerts API's source filtering: a fetch scoped
// to specific sources only returns the alerts that belong to them. Alerts
// without a source label count as platform alerts.
func (m *mockAlertsFetcher) filterBySource(req k8s.GetAlertsRequest) []k8s.PrometheusAlert {
	if len(req.FetchSources) == 0 {
		return m.alerts
	}
	var filtered []k8s.PrometheusAlert
	for _, source := range req.FetchSources {
		for _, alert := range m.alerts {
			alertSource := alert.Labels[k8s.AlertSourceLabel]
			if alertSource == "" {
				alertSource = k8s.AlertSourcePlatform
			}
			if alertSource == source {
				filtered = append(filtered, alert)
			}
		}
	}
	return filtered
}

func collectMetrics(t *testing.T, collector prometheus.Collector) []*dto.MetricFamily {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(collector)
	families, err := reg.Gather()
	if err != nil {
		t.Fatalf("gather metrics: %v", err)
	}
	return families
}

func findFamily(families []*dto.MetricFamily, name string) *dto.MetricFamily {
	for _, f := range families {
		if f.GetName() == name {
			return f
		}
	}
	return nil
}

func labelValue(m *dto.Metric, name string) string {
	for _, lp := range m.GetLabel() {
		if lp.GetName() == name {
			return lp.GetValue()
		}
	}
	return ""
}

func newCollector(t *testing.T, mock *mockAlertsFetcher) prometheus.Collector {
	t.Helper()
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.leading = true
	collector.term = 1
	collector.sync(context.Background())
	return collector
}

func TestAlertsCollector_InitialSync(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	collector := NewAlertsCollector(&mockAlertsFetcher{alerts: []k8s.PrometheusAlert{
		{Labels: map[string]string{"alertname": "InitialSync", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: time.Now()},
	}}, time.Hour)
	collector.startLeading(ctx)
	require.Eventually(t, func() bool {
		return findFamily(collectMetrics(t, collector), metricName) != nil
	}, 5*time.Second, 10*time.Millisecond)
}

func TestAlertsCollector_SyncLoopKeepsScheduleAfterSlowFirstSync(t *testing.T) {
	// A first fetch that outlasts one interval must not push the next fetch
	// a full interval further out: the ticker runs from the start, so its
	// buffered tick refreshes immediately after the slow fetch completes.
	// Platform and user sources refresh on independent loops, so fetch times
	// are tracked per source.
	synctest.Test(t, func(t *testing.T) {
		const interval = time.Second
		start := time.Now()
		// Each source runs its own loop, so fetches are recorded per source:
		// only the platform source's first fetch is slow, and the assertion
		// must not depend on the order in which the two loops fetch.
		var mu sync.Mutex
		fetches := map[string][]time.Time{}
		mock := &mockAlertsFetcher{
			fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
				source := req.FetchSources[0]
				mu.Lock()
				// Record the fetch start, not its completion: the schedule
				// assertion is about when refreshes begin. The lock is never
				// held across the sleep below, which the fake clock could
				// otherwise not advance past.
				fetches[source] = append(fetches[source], time.Now())
				slow := source == k8s.AlertSourcePlatform && len(fetches[source]) == 1
				mu.Unlock()
				if slow {
					time.Sleep(3 * interval / 2)
				}
				return nil, nil, nil
			},
		}
		collector := NewAlertsCollector(mock, interval)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		collector.startLeading(ctx)
		time.Sleep(3 * interval / 2)
		synctest.Wait()
		// The slow first platform fetch delays neither its own next refresh
		// (the buffered tick fires as soon as the slow fetch completes) nor
		// the user workload source's schedule.
		mu.Lock()
		defer mu.Unlock()
		require.Equal(t, []time.Time{start, start.Add(3 * interval / 2)}, fetches[k8s.AlertSourcePlatform])
		require.Equal(t, []time.Time{start, start.Add(interval)}, fetches[k8s.AlertSourceUser])
	})
}

func TestAlertsCollector_FiringAndSilenced(t *testing.T) {
	activeAt := time.Date(2026, 3, 5, 10, 0, 0, 0, time.UTC)
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{
				Labels:   map[string]string{"alertname": "HighCPU", "severity": "critical", "namespace": "production", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
				State:    "firing",
				ActiveAt: activeAt,
			},
			{
				Labels:   map[string]string{"alertname": "DiskFull", "severity": "warning", "namespace": "storage", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
				State:    "silenced",
				ActiveAt: activeAt.Add(-1 * time.Hour),
			},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil {
		t.Fatal("expected metric family, got nil")
	}
	if len(family.GetMetric()) != 2 {
		t.Fatalf("expected 2 metrics, got %d", len(family.GetMetric()))
	}

	var firing, silenced *dto.Metric
	for _, m := range family.GetMetric() {
		switch labelValue(m, "alertname") {
		case "HighCPU":
			firing = m
		case "DiskFull":
			silenced = m
		}
	}

	if firing == nil {
		t.Fatal("expected HighCPU metric")
	}
	if labelValue(firing, "alertstate") != "firing" {
		t.Errorf("alertstate: want firing, got %q", labelValue(firing, "alertstate"))
	}
	if labelValue(firing, "severity") != "critical" {
		t.Errorf("severity: want critical, got %q", labelValue(firing, "severity"))
	}
	if labelValue(firing, "namespace") != "production" {
		t.Errorf("namespace: want production, got %q", labelValue(firing, "namespace"))
	}
	if firing.GetGauge().GetValue() != float64(activeAt.Unix()) {
		t.Errorf("gauge value: want %v, got %v", float64(activeAt.Unix()), firing.GetGauge().GetValue())
	}

	if silenced == nil {
		t.Fatal("expected DiskFull metric")
	}
	if labelValue(silenced, "alertstate") != "silenced" {
		t.Errorf("alertstate: want silenced, got %q", labelValue(silenced, "alertstate"))
	}
	if silenced.GetGauge().GetValue() != float64(activeAt.Add(-1*time.Hour).Unix()) {
		t.Errorf("silenced gauge value mismatch")
	}
}

func TestAlertsCollector_NoAnnotationLabels(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{Labels: map[string]string{"alertname": "TestAlert", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, Annotations: map[string]string{"summary": "test summary", "description": "test description", "runbook_url": "https://example.invalid/runbook"}, State: "firing", ActiveAt: time.Now()},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil {
		t.Fatal("expected metric family")
	}
	if len(family.GetMetric()) != 1 {
		t.Fatalf("expected 1 metric, got %d", len(family.GetMetric()))
	}
	for _, lp := range family.GetMetric()[0].GetLabel() {
		switch lp.GetName() {
		case "summary", "description", "runbook_url":
			t.Errorf("unexpected annotation label: %s", lp.GetName())
		}
	}
}

func TestAlertsCollector_SkipsZeroActiveAt(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{Labels: map[string]string{"alertname": "NoActiveAt"}, State: "firing", ActiveAt: time.Time{}},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family != nil && len(family.GetMetric()) != 0 {
		t.Errorf("expected no metrics for zero ActiveAt, got %d", len(family.GetMetric()))
	}
}

func TestAlertsCollector_EmptyAlerts(t *testing.T) {
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{}}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family != nil && len(family.GetMetric()) != 0 {
		t.Errorf("expected no metrics for empty alerts, got %d", len(family.GetMetric()))
	}
}

func TestAlertsCollector_FetcherErrorProducesNoMetrics(t *testing.T) {
	mock := &mockAlertsFetcher{err: errors.New("connection refused")}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family != nil && len(family.GetMetric()) != 0 {
		t.Errorf("expected no metrics on initial failure, got %d", len(family.GetMetric()))
	}
}

func TestAlertsCollector_ClassificationLabels(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{
				Labels: map[string]string{
					"alertname":                             "KubePodCrashLooping",
					"severity":                              "warning",
					"namespace":                             "kube-system",
					k8s.AlertSourceLabel:                    k8s.AlertSourcePlatform,
					k8s.AlertRuleLabelId:                    "abc123",
					k8s.AlertRuleClassificationComponentKey: "kube-controller-manager",
					k8s.AlertRuleClassificationLayerKey:     "cluster",
				},
				State:    "firing",
				ActiveAt: time.Now(),
			},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil || len(family.GetMetric()) != 1 {
		t.Fatalf("expected 1 metric, got family=%v", family)
	}
	m := family.GetMetric()[0]
	checks := map[string]string{
		k8s.AlertRuleLabelId:                    "abc123",
		k8s.AlertRuleClassificationComponentKey: "kube-controller-manager",
		k8s.AlertRuleClassificationLayerKey:     "cluster",
		"alertstate":                            "firing",
	}
	for k, want := range checks {
		if got := labelValue(m, k); got != want {
			t.Errorf("label[%s]: want %q, got %q", k, want, got)
		}
	}
}

func TestAlertsCollector_IncludesPendingAlerts(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{Labels: map[string]string{"alertname": "Firing", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: time.Now()},
			{Labels: map[string]string{"alertname": "Silenced", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "silenced", ActiveAt: time.Now()},
			{Labels: map[string]string{"alertname": "Pending", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: time.Now()},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil || len(family.GetMetric()) != 3 {
		t.Fatalf("expected 3 metrics, got %v", family)
	}
	states := map[string]bool{}
	for _, m := range family.GetMetric() {
		states[labelValue(m, "alertstate")] = true
	}
	for _, s := range []string{"firing", "silenced", "pending"} {
		if !states[s] {
			t.Errorf("expected state %q in metrics", s)
		}
	}
}

func TestAlertsCollector_SourceAndBackendLabels(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{
				Labels: map[string]string{
					"alertname":           "HighCPU",
					"severity":            "critical",
					k8s.AlertSourceLabel:  k8s.AlertSourcePlatform,
					k8s.AlertBackendLabel: k8s.AlertBackendAM,
				},
				State:    "firing",
				ActiveAt: time.Now(),
			},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil || len(family.GetMetric()) != 1 {
		t.Fatalf("expected 1 metric")
	}
	m := family.GetMetric()[0]
	if got := labelValue(m, k8s.AlertSourceLabel); got != k8s.AlertSourcePlatform {
		t.Errorf("source: want %q, got %q", k8s.AlertSourcePlatform, got)
	}
	if got := labelValue(m, k8s.AlertBackendLabel); got != k8s.AlertBackendAM {
		t.Errorf("backend: want %q, got %q", k8s.AlertBackendAM, got)
	}
}

func TestAlertsCollector_RetainsThanosUserAlerts(t *testing.T) {
	now := time.Now()
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{Labels: map[string]string{"alertname": "HighCPU", k8s.AlertBackendLabel: k8s.AlertBackendAM, k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: now},
			{Labels: map[string]string{"alertname": "ThanosOnlyAlert", k8s.AlertBackendLabel: k8s.AlertBackendThanos, k8s.AlertSourceLabel: k8s.AlertSourceUser}, State: "firing", ActiveAt: now},
			{Labels: map[string]string{"alertname": "PendingAlert", k8s.AlertBackendLabel: k8s.AlertBackendProm, k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: now},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil || len(family.GetMetric()) != 3 {
		t.Fatalf("expected all 3 alerts, including the Thanos-only user alert, got %v", family)
	}
}

// The same alert served by both sources exports one series with the
// preferred backend's labels. The activation timestamp is minimized only
// within a source snapshot: a copy from another source that carries an
// earlier activation time belongs to a previous occurrence and must not
// move the current occurrence's timestamp backward. The newest fresh
// activation wins regardless of which copy carries it, so a re-fired
// occurrence whose fresher observation arrives on the lower-priority
// source is not reported with the higher-priority copy's stale timestamp.
func TestAlertsCollector_DeduplicatesAcrossSources(t *testing.T) {
	activeAt := time.Now().Truncate(time.Second)
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{
		{
			Labels: map[string]string{"alertname": "RefiredAlert", k8s.AlertSourceLabel: k8s.AlertSourcePlatform, k8s.AlertBackendLabel: k8s.AlertBackendAM},
			State:  "firing", ActiveAt: activeAt,
		},
		{
			Labels: map[string]string{"alertname": "RefiredAlert", k8s.AlertSourceLabel: k8s.AlertSourceUser, k8s.AlertBackendLabel: k8s.AlertBackendThanos},
			State:  "firing", ActiveAt: activeAt.Add(-2 * time.Minute),
		},
		{
			Labels: map[string]string{"alertname": "SameOccurrence", k8s.AlertSourceLabel: k8s.AlertSourcePlatform, k8s.AlertBackendLabel: k8s.AlertBackendAM},
			State:  "firing", ActiveAt: activeAt,
		},
		{
			Labels: map[string]string{"alertname": "SameOccurrence", k8s.AlertSourceLabel: k8s.AlertSourceUser, k8s.AlertBackendLabel: k8s.AlertBackendThanos},
			State:  "firing", ActiveAt: activeAt,
		},
		{
			Labels: map[string]string{"alertname": "StaleHighPriority", k8s.AlertSourceLabel: k8s.AlertSourcePlatform, k8s.AlertBackendLabel: k8s.AlertBackendAM},
			State:  "firing", ActiveAt: activeAt.Add(-3 * time.Minute),
		},
		{
			Labels: map[string]string{"alertname": "StaleHighPriority", k8s.AlertSourceLabel: k8s.AlertSourceUser, k8s.AlertBackendLabel: k8s.AlertBackendThanos},
			State:  "firing", ActiveAt: activeAt.Add(-1 * time.Minute),
		},
	}}

	collector := newCollector(t, mock)
	family := findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 3)

	byName := make(map[string]*dto.Metric, len(family.Metric))
	for _, m := range family.Metric {
		byName[labelValue(m, "alertname")] = m
	}

	refired := byName["RefiredAlert"]
	require.NotNil(t, refired)
	require.Equal(t, k8s.AlertBackendAM, labelValue(refired, k8s.AlertBackendLabel))
	require.Equal(t, k8s.AlertSourcePlatform, labelValue(refired, k8s.AlertSourceLabel))
	require.Equal(t, float64(activeAt.Unix()), refired.GetGauge().GetValue(),
		"the stale user copy must not move the current occurrence's activation time backward")

	same := byName["SameOccurrence"]
	require.NotNil(t, same)
	require.Equal(t, float64(activeAt.Unix()), same.GetGauge().GetValue(),
		"observations of the same occurrence keep their activation time")

	stale := byName["StaleHighPriority"]
	require.NotNil(t, stale)
	require.Equal(t, k8s.AlertBackendAM, labelValue(stale, k8s.AlertBackendLabel))
	require.Equal(t, k8s.AlertSourcePlatform, labelValue(stale, k8s.AlertSourceLabel))
	require.Equal(t, float64(activeAt.Add(-1*time.Minute).Unix()), stale.GetGauge().GetValue(),
		"the higher-priority copy's stale activation must not shadow the fresher observation")
}

func TestAlertsCollector_InjectsClassificationFromFields(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{
				Labels:         map[string]string{"alertname": "TestAlert", k8s.AlertBackendLabel: k8s.AlertBackendAM, k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
				State:          "firing",
				ActiveAt:       time.Now(),
				AlertComponent: "networking",
				AlertLayer:     "cluster",
			},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil || len(family.GetMetric()) != 1 {
		t.Fatalf("expected 1 metric")
	}
	m := family.GetMetric()[0]
	if got := labelValue(m, k8s.AlertRuleClassificationComponentKey); got != "networking" {
		t.Errorf("component: want networking, got %q", got)
	}
	if got := labelValue(m, k8s.AlertRuleClassificationLayerKey); got != "cluster" {
		t.Errorf("layer: want cluster, got %q", got)
	}
}

func TestAlertsCollector_DoesNotOverwriteARCLabels(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{
				Labels: map[string]string{
					"alertname":                             "TestAlert",
					k8s.AlertSourceLabel:                    k8s.AlertSourcePlatform,
					k8s.AlertBackendLabel:                   k8s.AlertBackendAM,
					k8s.AlertRuleClassificationComponentKey: "arc-component",
					k8s.AlertRuleClassificationLayerKey:     "namespace",
				},
				State:          "firing",
				ActiveAt:       time.Now(),
				AlertComponent: "default-component",
				AlertLayer:     "cluster",
			},
		},
	}

	collector := newCollector(t, mock)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family == nil || len(family.GetMetric()) != 1 {
		t.Fatalf("expected 1 metric")
	}
	m := family.GetMetric()[0]
	if got := labelValue(m, k8s.AlertRuleClassificationComponentKey); got != "arc-component" {
		t.Errorf("component: want arc-component, got %q", got)
	}
	if got := labelValue(m, k8s.AlertRuleClassificationLayerKey); got != "namespace" {
		t.Errorf("layer: want namespace, got %q", got)
	}
}

func TestAlertsCollector_FollowerExposesNoMetrics(t *testing.T) {
	mock := &mockAlertsFetcher{
		alerts: []k8s.PrometheusAlert{
			{Labels: map[string]string{"alertname": "HighCPU"}, State: "firing", ActiveAt: time.Now()},
		},
	}
	collector := NewAlertsCollector(mock, time.Hour)
	families := collectMetrics(t, collector)
	family := findFamily(families, metricName)

	if family != nil && len(family.GetMetric()) != 0 {
		t.Errorf("follower should expose no metrics, got %d", len(family.GetMetric()))
	}
}

func TestAlertsCollector_DeduplicatesEffectiveLabels(t *testing.T) {
	activeAt := time.Date(2026, 3, 5, 10, 0, 0, 0, time.UTC)
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{
		{Labels: map[string]string{"alertname": "SameAlert", "severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt},
		{Labels: map[string]string{"alertname": "SameAlert", "severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt.Add(-time.Hour)},
		{Labels: map[string]string{"alertname": "SameAlert", "severity": "critical", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt},
		{Labels: map[string]string{"alertname": "SameAlert", "severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: activeAt},
	}}
	collector := newCollector(t, mock)
	family := findFamily(collectMetrics(t, collector), metricName)
	if family == nil || len(family.Metric) != 3 {
		t.Fatalf("want three distinct series, got %v", family)
	}
	for _, sample := range family.Metric {
		if labelValue(sample, "severity") == "warning" && labelValue(sample, "alertstate") == "firing" {
			if sample.GetGauge().GetValue() != float64(activeAt.Add(-time.Hour).Unix()) {
				t.Fatal("duplicate series did not retain earliest activeAt")
			}
		}
	}
}

func TestAlertsCollector_OverridesInputAlertStateLabel(t *testing.T) {
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{{
		Labels: map[string]string{"alertname": "StateLabel", "alertstate": "untrusted", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
		State:  "firing", ActiveAt: time.Now(),
	}}}
	collector := newCollector(t, mock)
	family := findFamily(collectMetrics(t, collector), metricName)
	if family == nil || len(family.Metric) != 1 {
		t.Fatalf("want one valid series, got %v", family)
	}
	if labelValue(family.Metric[0], "alertstate") != "firing" {
		t.Fatal("alert state was not authoritative")
	}
}

func TestAlertsCollector_ExpiresFailedRefresh(t *testing.T) {
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "ResolvedDuringOutage", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: time.Now()}}}
	collector := newCollector(t, mock).(*AlertsCollector)
	lastSync := collector.snapshots[k8s.AlertSourcePlatform].fetchedAt
	mock.err = errors.New("upstream unavailable")
	collector.sync(context.Background())
	require.Equal(t, lastSync, collector.snapshots[k8s.AlertSourcePlatform].fetchedAt, "failed fetch must not extend freshness")
	require.NotNil(t, findFamily(collectMetrics(t, collector), metricName), "fresh snapshots remain available")
	// A snapshot survives one refresh interval so that a fetch slower than
	// the sync interval cannot blank the metric family between syncs.
	snapshot := collector.snapshots[k8s.AlertSourcePlatform]
	snapshot.fetchedAt = time.Now().Add(-collector.syncInterval - time.Second)
	collector.snapshots[k8s.AlertSourcePlatform] = snapshot
	require.NotNil(t, findFamily(collectMetrics(t, collector), metricName), "a slow but on-schedule refresh must not expire the previous snapshot")
	snapshot.fetchedAt = time.Now().Add(-snapshotTTLIntervals*collector.syncInterval - time.Second)
	collector.snapshots[k8s.AlertSourcePlatform] = snapshot
	require.Nil(t, findFamily(collectMetrics(t, collector), metricName), "expired snapshots must disappear")
}

func TestAlertsCollector_ClearsSnapshotAcrossLeadershipTerms(t *testing.T) {
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "PreviousTerm", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: time.Now()}}}
	collector := newCollector(t, mock).(*AlertsCollector)
	collector.stopLeading()
	require.Empty(t, collector.snapshots)
	require.Nil(t, findFamily(collectMetrics(t, collector), metricName))
	mock.err = errors.New("upstream unavailable on reacquisition")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	collector.startLeading(ctx)
	require.Nil(t, findFamily(collectMetrics(t, collector), metricName), "reacquisition cannot expose the previous term")
}

func TestAlertsCollector_DiscardsFetchFromPreviousTerm(t *testing.T) {
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	mock := &mockAlertsFetcher{fetch: func(context.Context, k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		if calls.Add(1) == 1 {
			close(started)
			<-release
			return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "OldTerm", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: time.Now()}}, nil, nil
		}
		return nil, nil, errors.New("new term fetch failed")
	}}
	collector := NewAlertsCollector(mock, time.Hour)
	collector.leading, collector.term = true, 1
	go func() {
		defer close(done)
		collector.sync(context.Background())
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("fetch did not start")
	}
	collector.stopLeading()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	collector.startLeading(ctx)
	close(release)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("old fetch did not finish")
	}
	require.Nil(t, findFamily(collectMetrics(t, collector), metricName))
}

func TestAlertsCollector_IgnoresCanceledLeadershipCallback(t *testing.T) {
	collector := NewAlertsCollector(&mockAlertsFetcher{}, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	collector.startLeading(ctx)
	require.False(t, collector.leading)
}

func TestAlertsCollector_DeduplicatesOverlappingBackends(t *testing.T) {
	activeAt := time.Now().Truncate(time.Second)
	for _, backends := range [][]string{
		{k8s.AlertBackendThanos, k8s.AlertBackendAM, k8s.AlertBackendProm},
		{k8s.AlertBackendAM, k8s.AlertBackendProm, k8s.AlertBackendThanos},
	} {
		mock := &mockAlertsFetcher{}
		for i, backend := range backends {
			mock.alerts = append(mock.alerts, k8s.PrometheusAlert{
				Labels: map[string]string{"alertname": "SameUserAlert", k8s.AlertSourceLabel: k8s.AlertSourceUser, k8s.AlertBackendLabel: backend},
				State:  "firing", ActiveAt: activeAt.Add(-time.Duration(i) * time.Minute),
			})
		}
		family := findFamily(collectMetrics(t, newCollector(t, mock)), metricName)
		require.NotNil(t, family)
		require.Len(t, family.Metric, 1)
		require.Equal(t, k8s.AlertBackendAM, labelValue(family.Metric[0], k8s.AlertBackendLabel))
		require.Equal(t, float64(activeAt.Add(-2*time.Minute).Unix()), family.Metric[0].GetGauge().GetValue())
	}
}

func TestAlertsCollector_RequestsAndExposesDroppedAlerts(t *testing.T) {
	activeAt := time.Now().Add(-time.Hour).Truncate(time.Second)
	mock := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		require.True(t, req.IncludeDropped)
		require.True(t, req.AllowPartialResults, "collector refreshes must tolerate a partial platform outage")
		require.Len(t, req.FetchSources, 1, "the collector refreshes platform and user sources separately")
		if req.FetchSources[0] != k8s.AlertSourcePlatform {
			return nil, nil, nil
		}
		return []k8s.PrometheusAlert{
			{Labels: map[string]string{"alertname": "SameIdentity", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt},
			{Labels: map[string]string{"alertname": "SameIdentity", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt, Dropped: true},
			{Labels: map[string]string{"alertname": "SameIdentity", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt.Add(-30 * time.Second), Dropped: true},
			{Labels: map[string]string{"alertname": "PendingDrop", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: activeAt.Add(-time.Minute), Dropped: true},
			{Labels: map[string]string{"alertname": "SilencedDrop", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "silenced", ActiveAt: activeAt, Dropped: true},
			{Labels: map[string]string{"alertname": "NoTimestamp", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", Dropped: true},
		}, nil, nil
	}}
	families := collectMetrics(t, newCollector(t, mock))
	effective := findFamily(families, metricName)
	require.NotNil(t, effective)
	require.Len(t, effective.Metric, 1, "dropped instances must not enter the effective family")
	require.Equal(t, "SameIdentity", labelValue(effective.Metric[0], "alertname"))
	require.Equal(t, float64(activeAt.Unix()), effective.Metric[0].GetGauge().GetValue())
	dropped := findFamily(families, droppedMetricName)
	require.NotNil(t, dropped)
	require.Len(t, dropped.Metric, 2)
	for _, metric := range dropped.Metric {
		switch labelValue(metric, "alertname") {
		case "SameIdentity":
			require.Equal(t, "firing", labelValue(metric, "alertstate"))
			require.Equal(t, float64(activeAt.Add(-30*time.Second).Unix()), metric.GetGauge().GetValue())
		case "PendingDrop":
			require.Equal(t, "pending", labelValue(metric, "alertstate"))
			require.Equal(t, float64(activeAt.Add(-time.Minute).Unix()), metric.GetGauge().GetValue())
		default:
			t.Fatalf("unexpected dropped series: %s", metric)
		}
	}
}

func TestAlertsCollector_TransitionsBetweenMetricFamilies(t *testing.T) {
	activeAt := time.Now().Add(-time.Hour).Truncate(time.Second)
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "Transitions", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: activeAt}}}
	collector := newCollector(t, mock).(*AlertsCollector)
	for _, dropped := range []bool{false, true, false} {
		mock.alerts[0].Dropped = dropped
		collector.sync(context.Background())
		families := collectMetrics(t, collector)
		present, absent := metricName, droppedMetricName
		if dropped {
			present, absent = absent, present
		}
		family := findFamily(families, present)
		require.NotNil(t, family)
		require.Len(t, family.Metric, 1)
		require.Equal(t, "pending", labelValue(family.Metric[0], "alertstate"))
		require.Equal(t, float64(activeAt.Unix()), family.Metric[0].GetGauge().GetValue())
		require.Nil(t, findFamily(families, absent))
	}
	mock.alerts[0].Dropped = true
	collector.sync(context.Background())
	snapshot := collector.snapshots[k8s.AlertSourcePlatform]
	snapshot.droppedFetchedAt = time.Now().Add(-2*collector.syncInterval - time.Second)
	collector.snapshots[k8s.AlertSourcePlatform] = snapshot
	require.Empty(t, collectMetrics(t, collector), "expired dropped snapshots must disappear")
	collector.sync(context.Background())
	collector.stopLeading()
	require.Empty(t, collectMetrics(t, collector), "followers expose neither family")
}

func TestAlertsCollector_DedupIgnoresInternalLabels(t *testing.T) {
	// Alerts that differ only in internal __-prefixed labels export the
	// same series, so the dedup key must ignore those labels too or the
	// collector registers duplicate series and Gather fails.
	activeAt := time.Now()
	mock := &mockAlertsFetcher{alerts: []k8s.PrometheusAlert{
		{Labels: map[string]string{"alertname": "Internal", "__name__": "up"}, State: "firing", ActiveAt: activeAt.Add(-time.Minute)},
		{Labels: map[string]string{"alertname": "Internal", "__address__": "https://prometheus"}, State: "firing", ActiveAt: activeAt},
	}}
	collector := newCollector(t, mock)
	family := findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 1)
	require.Equal(t, float64(activeAt.Add(-time.Minute).Unix()), family.Metric[0].GetGauge().GetValue())
}

func TestAlertsCollector_SlowUserFetchDoesNotDelayPlatformRefresh(t *testing.T) {
	// A slow user-workload fetch must not hold back a successful platform
	// refresh: each source syncs on its own loop with its own freshness
	// window, so platform data is committed while the user fetch is in
	// flight.
	synctest.Test(t, func(t *testing.T) {
		const interval = time.Second
		start := time.Now()
		release := make(chan struct{})
		userFetches := 0
		mock := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
			if len(req.FetchSources) == 1 && req.FetchSources[0] == k8s.AlertSourceUser {
				// Later user fetches fail so the snapshot from the first
				// fetch is retained instead of being restamped.
				if userFetches++; userFetches > 1 {
					return nil, nil, errors.New("user fetch superseded")
				}
				<-release
				return []k8s.PrometheusAlert{{
					Labels:   map[string]string{"alertname": "UserAlert", k8s.AlertSourceLabel: k8s.AlertSourceUser},
					State:    "firing",
					ActiveAt: start,
				}}, nil, nil
			}
			return []k8s.PrometheusAlert{{
				Labels:   map[string]string{"alertname": "PlatformAlert", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
				State:    "firing",
				ActiveAt: start,
			}}, nil, nil
		}}
		collector := NewAlertsCollector(mock, interval)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		collector.startLeading(ctx)
		time.Sleep(3 * interval / 2)
		synctest.Wait()

		family := findFamily(collectMetrics(t, collector), metricName)
		require.NotNil(t, family, "platform metrics must be committed while the user fetch is still in flight")
		require.Len(t, family.Metric, 1)
		require.Equal(t, start.Add(interval), collector.snapshots[k8s.AlertSourcePlatform].fetchedAt,
			"platform snapshots must refresh on schedule despite the pending user fetch")

		close(release)
		synctest.Wait()
		family = findFamily(collectMetrics(t, collector), metricName)
		require.Len(t, family.Metric, 2, "the user snapshot must commit once its fetch completes")
		require.Equal(t, start, collector.snapshots[k8s.AlertSourceUser].fetchedAt,
			"the user snapshot keeps the start of its own fetch, not the platform fetch time")
	})
}

func TestAlertsCollector_UsesFetchSourceForSnapshotRouting(t *testing.T) {
	// Snapshot routing, availability filtering and the drops-incomplete
	// filter must use the source an alert was FETCHED from: rule enrichment
	// can relabel openshift_io_alert_source after the fetch, and routing by
	// the enriched label misclassifies alerts in both directions.
	activeAt := time.Now().Add(-time.Hour).Truncate(time.Second)
	userFetchedAsPlatform := k8s.PrometheusAlert{
		Labels:      map[string]string{"alertname": "UserFetchEnrichedPlatform", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
		State:       "firing",
		ActiveAt:    activeAt,
		FetchSource: k8s.AlertSourceUser,
	}
	platformFetchedAsUser := k8s.PrometheusAlert{
		Labels:      map[string]string{"alertname": "PlatformFetchEnrichedUser", k8s.AlertSourceLabel: k8s.AlertSourceUser},
		State:       "pending",
		ActiveAt:    activeAt,
		Dropped:     true,
		FetchSource: k8s.AlertSourcePlatform,
	}
	mock := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		if len(req.FetchSources) == 1 && req.FetchSources[0] == k8s.AlertSourceUser {
			return []k8s.PrometheusAlert{userFetchedAsPlatform}, nil, nil
		}
		req.FetchStatus.PlatformDropsIncomplete = true
		return []k8s.PrometheusAlert{platformFetchedAsUser}, nil, nil
	}}
	collector := newCollector(t, mock).(*AlertsCollector)
	require.Len(t, collector.snapshots[k8s.AlertSourceUser].metrics, 1,
		"alerts fetched from the user source must land in the user snapshot regardless of their enriched source label")
	require.Empty(t, collector.snapshots[k8s.AlertSourcePlatform].metrics,
		"platform-fetched dropped instances must stay out of the platform snapshot while drop evaluation is incomplete")

	families := collectMetrics(t, collector)
	effective := findFamily(families, metricName)
	require.Len(t, effective.Metric, 1)
	require.Equal(t, "UserFetchEnrichedPlatform", labelValue(effective.Metric[0], "alertname"))
	require.Equal(t, k8s.AlertSourcePlatform, labelValue(effective.Metric[0], k8s.AlertSourceLabel),
		"the exported label keeps the rule-enriched source")
	require.Nil(t, findFamily(families, droppedMetricName),
		"platform-fetched dropped instances must not bypass the drops-incomplete filter via their enriched label")

	// A platform outage must not reclassify or expire user-fetched alerts.
	mock.fetch = func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		req.FetchStatus.PlatformUnavailable = true
		req.FetchStatus.UserUnavailable = true
		return nil, nil, nil
	}
	collector.sync(context.Background())
	family := findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 1, "user-fetched alerts must survive a platform outage")
	require.Equal(t, "UserFetchEnrichedPlatform", labelValue(family.Metric[0], "alertname"))
}
