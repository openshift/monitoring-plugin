package metrics

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

func TestCollectorPreservesOnlyFreshUnavailableSources(t *testing.T) {
	now := time.Now()
	activeAt := now.Add(-time.Hour)
	partial := false
	platformName := "PlatformBeforeOutage"
	mock := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		alerts := []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": platformName, k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt}}
		if partial {
			req.FetchStatus.UserUnavailable = true
			return alerts, []string{"user workload unavailable"}, nil
		}
		alerts = append(alerts, k8s.PrometheusAlert{Labels: map[string]string{"alertname": "UserAlert", k8s.AlertSourceLabel: k8s.AlertSourceUser}, State: "firing", ActiveAt: activeAt})
		return alerts, nil, nil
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
		return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "SlowFetch"}, State: "firing", ActiveAt: started.Add(-time.Hour)}}, nil, nil
	}}
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.now = func() time.Time { return now }
	collector.leading, collector.term = true, 1
	collector.sync(context.Background())
	require.Empty(t, collectMetrics(t, collector), "a fetch slower than two refresh intervals cannot extend snapshot freshness")
	require.Equal(t, started, collector.snapshots[""].fetchedAt)
}

func TestCollectorCarriesPendingAlertsAcrossPartialFetch(t *testing.T) {
	now := time.Now()
	activeAt := now.Add(-time.Hour)
	partial := false
	mock := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		// A partial fetch (Alertmanager reachable, Prometheus not) cannot
		// refresh the source's pending alerts.
		firing := k8s.PrometheusAlert{Labels: map[string]string{"alertname": "PlatformFiring", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "firing", ActiveAt: activeAt}
		if partial {
			req.FetchStatus.PlatformPendingUnavailable = true
			return []k8s.PrometheusAlert{firing}, nil, nil
		}
		pending := k8s.PrometheusAlert{Labels: map[string]string{"alertname": "PlatformPending", k8s.AlertSourceLabel: k8s.AlertSourcePlatform}, State: "pending", ActiveAt: activeAt}
		return []k8s.PrometheusAlert{firing, pending}, nil, nil
	}}
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.now = func() time.Time { return now }
	collector.leading, collector.term = true, 1
	collector.sync(context.Background())
	family := findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 2)

	partial = true
	now = now.Add(DefaultSyncInterval / 2)
	collector.sync(context.Background())
	family = findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 2, "a partial fetch keeps the previous pending samples")
	states := map[string]string{}
	for _, metric := range family.Metric {
		states[labelValue(metric, "alertname")] = labelValue(metric, "alertstate")
	}
	require.Equal(t, "firing", states["PlatformFiring"])
	require.Equal(t, "pending", states["PlatformPending"])

	// Carried pending samples expire on their own while the partial
	// fetches keep refreshing the firing alerts.
	now = now.Add(2*DefaultSyncInterval + time.Second)
	collector.sync(context.Background())
	family = findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 1, "carried pending samples expire despite continued partial fetches")
	require.Equal(t, "PlatformFiring", labelValue(family.Metric[0], "alertname"))

	partial = false
	collector.sync(context.Background())
	family = findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 2, "pending samples return after recovery")
}
