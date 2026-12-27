package metrics

import (
	"context"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

func TestCleanupMetricsSurviveLeaderElectionInitializationFailure(t *testing.T) {
	for _, tc := range []struct {
		name   string
		config *rest.Config
	}{
		{name: "missing configuration"},
		{name: "invalid configuration", config: &rest.Config{Host: "://invalid"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			registry := prometheus.NewRegistry()
			_, _, err := Register(context.Background(), registry, nil, tc.config, nil)
			require.Error(t, err)
			families, err := registry.Gather()
			require.NoError(t, err)
			for _, name := range []string{
				k8s.MetricAlertRelabelConfigGCListTotal,
				k8s.MetricAlertRelabelConfigGCListErrorsTotal,
				k8s.MetricAlertRelabelConfigGCDeleteTotal,
				k8s.MetricAlertRelabelConfigGCDeleteErrorsTotal,
				k8s.MetricAlertRelabelConfigGitOpsOrphans,
			} {
				require.NotNil(t, findFamily(families, name))
			}
			require.Nil(t, findFamily(families, metricName))
		})
	}
}

func TestCollectorPreservesOnlyFreshUnavailableSources(t *testing.T) {
	now := time.Now()
	activeAt := now.Add(-time.Hour)
	partial := false
	platformName := "PlatformBeforeOutage"
	mock := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		if req.FetchSources[0] == k8s.AlertSourcePlatform {
			return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": platformName, k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt}}, nil, nil
		}
		if partial {
			req.FetchStatus.UserUnavailable = true
			return nil, []string{"user workload unavailable"}, nil
		}
		return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "UserAlert", k8s.AlertSourceLabel: k8s.AlertSourceUser}, State: "firing", ActiveAt: activeAt}}, nil, nil
	}}
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.now = func() time.Time { return now }
	collector.leading, collector.term = true, 1
	collector.sync(context.Background())
	userFetchedAt := collector.snapshots[k8s.AlertSourceUser].fetchedAt
	partial, platformName = true, "PlatformDuringOutage"
	now = now.Add(DefaultSyncInterval / 2)
	collector.sync(context.Background())
	family := findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 2)
	for _, metric := range family.Metric {
		require.NotEqual(t, "PlatformBeforeOutage", labelValue(metric, "alertname"), "healthy platform data must refresh during user-workload outages")
	}
	require.Equal(t, userFetchedAt, collector.snapshots[k8s.AlertSourceUser].fetchedAt)
	// The user snapshot is now older than two refresh intervals, the maximum
	// age a source can reach while its fetches keep failing.
	now = now.Add(3*DefaultSyncInterval/2 + time.Second)
	collector.sync(context.Background())
	family = findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 1, "cached user-workload data expires despite successful platform refreshes")
	require.Equal(t, "PlatformDuringOutage", labelValue(family.Metric[0], "alertname"))
	partial = false
	collector.sync(context.Background())
	family = findFamily(collectMetrics(t, collector), metricName)
	require.Len(t, family.Metric, 2, "user-workload metrics resume after recovery")
	mock.alerts = nil
	mock.fetch = nil
	collector.sync(context.Background())
	require.Empty(t, collectMetrics(t, collector), "a successful empty result clears both sources")
}

func TestCollectorExpiresFromFetchStart(t *testing.T) {
	now := time.Now()
	started := now
	mock := &mockAlertsFetcher{fetch: func(context.Context, k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		now = now.Add(2*DefaultSyncInterval + time.Second)
		return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "SlowFetch", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: started.Add(-time.Hour)}}, nil, nil
	}}
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.now = func() time.Time { return now }
	collector.leading, collector.term = true, 1
	collector.sync(context.Background())
	require.Empty(t, collectMetrics(t, collector), "a fetch slower than two refresh intervals cannot extend snapshot freshness")
	require.Equal(t, started, collector.snapshots[k8s.AlertSourcePlatform].fetchedAt)
}

func TestCollectorKeepsDroppedSnapshotUntilOriginalExpiry(t *testing.T) {
	now := time.Now()
	activeAt := now.Add(-time.Hour)
	effective := k8s.PrometheusAlert{Labels: map[string]string{"alertname": "Effective", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt}
	dropped := k8s.PrometheusAlert{Labels: map[string]string{"alertname": "Dropped", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: activeAt, Dropped: true}
	incomplete := false
	fetcher := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		if req.FetchSources[0] != k8s.AlertSourcePlatform {
			return nil, nil, nil
		}
		req.FetchStatus.PlatformDropsIncomplete = incomplete
		if incomplete {
			// A partial refresh can still surface dropped alerts evaluated
			// from Alertmanager alone; they must be withheld, not merged
			// with the previous snapshot's dropped metrics.
			partial := k8s.PrometheusAlert{Labels: map[string]string{"alertname": "DroppedPartial", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: activeAt, Dropped: true}
			return []k8s.PrometheusAlert{effective, partial}, nil, nil
		}
		return []k8s.PrometheusAlert{effective, dropped}, nil, nil
	}}
	collector := NewAlertsCollector(fetcher, DefaultSyncInterval)
	collector.now = func() time.Time { return now }
	collector.leading = true
	collector.sync(context.Background())

	incomplete = true
	now = now.Add(DefaultSyncInterval)
	collector.sync(context.Background())
	families := collectMetrics(t, collector)
	require.NotNil(t, findFamily(families, droppedMetricName))
	for _, m := range findFamily(families, droppedMetricName).Metric {
		require.NotEqual(t, "DroppedPartial", labelValue(m, "alertname"))
	}

	now = now.Add(DefaultSyncInterval + time.Second)
	collector.sync(context.Background())
	families = collectMetrics(t, collector)
	require.Nil(t, findFamily(families, droppedMetricName))
	require.NotNil(t, findFamily(families, metricName))

	incomplete = false
	collector.sync(context.Background())
	require.NotNil(t, findFamily(collectMetrics(t, collector), droppedMetricName))
}
