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
		if req.Metrics.Source == k8s.AlertSourcePlatform {
			return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": platformName}, State: "firing", ActiveAt: activeAt}}, nil, nil
		}
		if partial {
			req.Metrics.ActiveUnavailable = true
			return nil, []string{"user workload unavailable"}, nil
		}
		return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "UserAlert"}, State: "firing", ActiveAt: activeAt}}, nil, nil
	}}
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.now = func() time.Time { return now }
	collector.leading, collector.term = true, 1
	refresh := func() {
		collector.sync(context.Background(), k8s.AlertSourcePlatform)
		collector.sync(context.Background(), k8s.AlertSourceUser)
	}
	refresh()
	key := snapshotKey{source: k8s.AlertSourceUser}
	userFetchedAt := collector.snapshots[key].fetchedAt
	partial, platformName = true, "PlatformDuringOutage"
	now = now.Add(DefaultSyncInterval / 2)
	refresh()
	family := findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 2)
	for _, metric := range family.Metric {
		require.NotEqual(t, "PlatformBeforeOutage", labelValue(metric, "alertname"), "healthy platform data must refresh during user-workload outages")
	}
	require.Equal(t, userFetchedAt, collector.snapshots[key].fetchedAt)
	// The user snapshot is now older than two refresh intervals, the maximum
	// age a source can reach while its fetches keep failing.
	now = now.Add(3*DefaultSyncInterval/2 + time.Second)
	refresh()
	family = findFamily(collectMetrics(t, collector), metricName)
	require.NotNil(t, family)
	require.Len(t, family.Metric, 1, "cached user-workload data expires despite successful platform refreshes")
	require.Equal(t, "PlatformDuringOutage", labelValue(family.Metric[0], "alertname"))
	partial = false
	refresh()
	family = findFamily(collectMetrics(t, collector), metricName)
	require.Len(t, family.Metric, 2, "user-workload metrics resume after recovery")
	mock.alerts = nil
	mock.fetch = nil
	refresh()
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
	collector.sync(context.Background(), k8s.AlertSourcePlatform)
	require.Empty(t, collectMetrics(t, collector), "a fetch slower than two refresh intervals cannot extend snapshot freshness")
	require.Equal(t, started, collector.snapshots[snapshotKey{source: k8s.AlertSourcePlatform}].fetchedAt)
}

func TestCollectorPublishesPlatformWhileUserFetchIsBlocked(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	userStarted := make(chan struct{})
	mock := &mockAlertsFetcher{fetch: func(ctx context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		if req.Metrics.Source == k8s.AlertSourceUser {
			close(userStarted)
			<-ctx.Done()
			return nil, nil, ctx.Err()
		}
		return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "Platform"}, State: "firing", ActiveAt: time.Now()}}, nil, nil
	}}
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.startLeading(ctx)
	select {
	case <-userStarted:
	case <-time.After(time.Second):
		t.Fatal("user fetch did not start")
	}
	require.Eventually(t, func() bool {
		return findFamily(collectMetrics(t, collector), metricName) != nil
	}, time.Second, 10*time.Millisecond)
}

func TestCollectorRetainsPendingDuringPrometheusOutage(t *testing.T) {
	now := time.Now()
	activeAt := now.Add(-time.Hour)
	unavailable := false
	mock := &mockAlertsFetcher{fetch: func(_ context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
		if unavailable {
			req.Metrics.PendingUnavailable = true
			return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "NewActive"}, State: "firing", ActiveAt: activeAt}}, nil, nil
		}
		return []k8s.PrometheusAlert{{Labels: map[string]string{"alertname": "Pending"}, State: "pending", ActiveAt: activeAt}}, nil, nil
	}}
	collector := NewAlertsCollector(mock, DefaultSyncInterval)
	collector.now = func() time.Time { return now }
	collector.leading, collector.term = true, 1
	collector.sync(context.Background(), k8s.AlertSourcePlatform)

	unavailable = true
	now = now.Add(DefaultSyncInterval)
	collector.sync(context.Background(), k8s.AlertSourcePlatform)
	require.Len(t, findFamily(collectMetrics(t, collector), metricName).Metric, 2)

	now = now.Add(DefaultSyncInterval)
	family := findFamily(collectMetrics(t, collector), metricName)
	require.Len(t, family.Metric, 1)
	require.Equal(t, "NewActive", labelValue(family.Metric[0], "alertname"))
}
