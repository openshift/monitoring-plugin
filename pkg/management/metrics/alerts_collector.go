package metrics

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/sirupsen/logrus"
	"k8s.io/client-go/rest"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

var metricsLog = logrus.WithField("module", "metrics")

const (
	metricName = "alerts_effective_active_at_timestamp_seconds"
	metricHelp = "The activeAt timestamp of effective platform alerts that survive ARC relabeling. " +
		"User-workload alerts skip ARC relabeling. " +
		"Value is the Unix timestamp when the alert became active."

	DefaultSyncInterval = 30 * time.Second
	sourceFetchTimeout  = 25 * time.Second

	// A snapshot stays valid for two refresh intervals: one slow or partial
	// fetch must not blank the metric family between syncs, while a source
	// whose fetches stop succeeding disappears within two intervals.
	snapshotTTLIntervals = 2

	labelAlertState = "alertstate"
)

// AlertsFetcher retrieves enriched alerts for both metrics. The management.Client
// satisfies this interface — it applies ARC relabeling and computes
// classification (AlertComponent / AlertLayer) on every alert.
type AlertsFetcher interface {
	EnrichAlerts(ctx context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error)
}

// alertMetric holds a single alert's pre-built metric data.
// The prometheus.Desc is created once during sync, not on every scrape.
type alertMetric struct {
	desc            *prometheus.Desc
	labelValues     []string
	activeAtSec     float64
	backendPriority int
	// identity is the series key with the backend label removed and
	// alertstate set: copies of one alert from different backends or
	// snapshots share it.
	identity          string
	deliveredIdentity string
}

type alertSnapshot struct {
	metrics   []alertMetric
	fetchedAt time.Time
}

type snapshotKey struct {
	source  string
	pending bool
}

// AlertsCollector implements prometheus.Collector. It periodically fetches
// alerts via the management client's EnrichAlerts (which applies ARC relabeling
// and computes classification) and exposes them as the
// alerts_effective_active_at_timestamp_seconds gauge.
//
// Only the leader pod (determined via Lease-based leader election) runs the
// sync loop and exposes metrics. Follower pods return nothing on Collect,
// ensuring each alert appears exactly once in Prometheus.
//
// Each alert produces one time series whose value is the alert's activeAt
// Unix timestamp. Labels are the alert's enriched labels (post-ARC, source,
// backend, component, layer) plus "alertstate". Overlapping backends and
// snapshots are deduplicated within each family by labels and state.
// Annotations are excluded because they are available from the alert rule
// definition.
type AlertsCollector struct {
	fetcher      AlertsFetcher
	syncInterval time.Duration
	now          func() time.Time

	mu        sync.RWMutex
	snapshots map[snapshotKey]alertSnapshot
	leading   bool
	term      uint64

	sentinelDescs []*prometheus.Desc
}

// Register adds a leader-elected alert collector to the server's registry
// when alert management is enabled. The returned function blocks until the
// leader election has stopped after ctx is cancelled and the lease has been
// released, so callers can defer process exit until then.
func Register(ctx context.Context, registry *prometheus.Registry, fetcher AlertsFetcher, kubeConfig *rest.Config) (func(), error) {
	if kubeConfig == nil {
		return nil, fmt.Errorf("metrics leader election requires Kubernetes configuration")
	}
	collector := NewAlertsCollector(fetcher, DefaultSyncInterval)
	// Register before starting the election so a failed registration cannot
	// leave an elector competing for the Lease.
	if err := registry.Register(collector); err != nil {
		return nil, fmt.Errorf("register alerts collector: %w", err)
	}
	waitForLeaderElection, err := startLeaderElection(ctx, kubeConfig, k8s.ClusterMonitoringNamespace, collector.startLeading, collector.stopLeading)
	if err != nil {
		registry.Unregister(collector)
		return nil, fmt.Errorf("start metrics leader election: %w", err)
	}
	return waitForLeaderElection, nil
}

// NewAlertsCollector creates a collector. Leader election starts and stops its
// sync loop; followers expose no alert samples.
func NewAlertsCollector(fetcher AlertsFetcher, syncInterval time.Duration) *AlertsCollector {
	return &AlertsCollector{
		fetcher:      fetcher,
		syncInterval: syncInterval,
		now:          time.Now,
		sentinelDescs: []*prometheus.Desc{
			prometheus.NewDesc(metricName, metricHelp, nil, nil),
		},
	}
}

func (c *AlertsCollector) startLeading(ctx context.Context) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if ctx.Err() != nil {
		return
	}
	c.term++
	c.leading = true
	c.snapshots = nil
	metricsLog.Info("became leader for alert management metrics")
	go c.syncLoop(ctx, k8s.AlertSourcePlatform)
	go c.syncLoop(ctx, k8s.AlertSourceUser)
}

func (c *AlertsCollector) stopLeading() {
	c.mu.Lock()
	defer c.mu.Unlock()
	// client-go also invokes OnStoppedLeading on replicas that never led.
	if !c.leading {
		return
	}
	c.term++
	c.leading = false
	c.snapshots = nil
	metricsLog.Info("lost leadership for alert management metrics")
}

// Describe sends a sentinel descriptor for each metric family.
func (c *AlertsCollector) Describe(ch chan<- *prometheus.Desc) {
	for _, desc := range c.sentinelDescs {
		ch <- desc
	}
}

// Collect emits the current set of alert metrics using pre-built Descs.
// Returns nothing if this replica is not the leader.
func (c *AlertsCollector) Collect(ch chan<- prometheus.Metric) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.leading {
		return
	}

	type candidate struct {
		metric    alertMetric
		fetchedAt time.Time
		source    string
	}
	selected := make(map[string]candidate)
	rawByDelivery := make(map[string]string)
	now := c.now()
	for key, snapshot := range c.snapshots {
		if c.expired(snapshot, now) {
			continue
		}
		for _, m := range snapshot.metrics {
			if m.backendPriority == alertBackendPriority(k8s.AlertBackendThanos) {
				target := m.deliveredIdentity
				if target == "" {
					target = m.identity
				}
				if other, ok := rawByDelivery[target]; ok && other != m.identity {
					rawByDelivery[target] = "" // More than one raw alert could explain this delivery.
				} else {
					rawByDelivery[target] = m.identity
				}
			}
			previous, found := selected[m.identity]
			winner := candidate{metric: m, fetchedAt: snapshot.fetchedAt, source: key.source}
			if found {
				if previous.metric.backendPriority > m.backendPriority ||
					(previous.metric.backendPriority == m.backendPriority &&
						(previous.fetchedAt.After(snapshot.fetchedAt) ||
							(previous.fetchedAt.Equal(snapshot.fetchedAt) && previous.source < key.source))) {
					winner = previous
				}
				winner.metric.activeAtSec = min(previous.metric.activeAtSec, m.activeAtSec)
			}
			selected[m.identity] = winner
		}
	}
	// Exact matches take precedence. Use a projected Thanos identity only
	// when a still-valid Alertmanager sample confirms the delivery.
	for key, raw := range selected {
		if raw.metric.deliveredIdentity == "" || rawByDelivery[raw.metric.deliveredIdentity] != key {
			continue
		}
		am, ok := selected[raw.metric.deliveredIdentity]
		if ok && am.metric.backendPriority == alertBackendPriority(k8s.AlertBackendAM) {
			am.metric.activeAtSec = min(am.metric.activeAtSec, raw.metric.activeAtSec)
			selected[raw.metric.deliveredIdentity] = am
			delete(selected, key)
		}
	}
	for _, winner := range selected {
		m := winner.metric
		metric, err := prometheus.NewConstMetric(m.desc, prometheus.GaugeValue, m.activeAtSec, m.labelValues...)
		if err != nil {
			metricsLog.WithError(err).Warn("failed to create metric")
			continue
		}
		ch <- metric
	}
}

func (c *AlertsCollector) expired(snapshot alertSnapshot, now time.Time) bool {
	return now.Sub(snapshot.fetchedAt) >= snapshotTTLIntervals*c.syncInterval
}

func (c *AlertsCollector) syncLoop(ctx context.Context, source string) {
	ticker := time.NewTicker(c.syncInterval)
	defer ticker.Stop()

	c.sync(ctx, source)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.sync(ctx, source)
		}
	}
}

func (c *AlertsCollector) sync(ctx context.Context, source string) {
	c.mu.RLock()
	term, leading := c.term, c.leading
	c.mu.RUnlock()
	if !leading || ctx.Err() != nil {
		return
	}

	fetchStarted := c.now()
	fetchCtx, cancel := context.WithTimeout(ctx, min(sourceFetchTimeout, c.syncInterval))
	defer cancel()
	status := k8s.AlertMetricsFetch{Source: source}
	alerts, warnings, err := c.fetcher.EnrichAlerts(fetchCtx, k8s.GetAlertsRequest{Metrics: &status})
	logger := metricsLog.WithField("source", source)
	if err != nil {
		logger.WithError(err).Warn("failed to fetch alerts for metrics")
		return
	}
	for _, warning := range warnings {
		logger.Warn(warning)
	}

	active := alertSnapshot{fetchedAt: fetchStarted}
	pending := alertSnapshot{fetchedAt: fetchStarted}
	for i := range alerts {
		alert := &alerts[i]
		enrichClassificationLabels(alert)
		if m := buildAlertMetric(alert); m != nil {
			if alert.State == "pending" {
				pending.metrics = append(pending.metrics, *m)
			} else {
				active.metrics = append(active.metrics, *m)
			}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.leading || c.term != term || ctx.Err() != nil {
		return
	}
	if c.snapshots == nil {
		c.snapshots = make(map[snapshotKey]alertSnapshot)
	}
	for key, snapshot := range c.snapshots {
		if c.expired(snapshot, c.now()) {
			delete(c.snapshots, key)
		}
	}
	if !status.ActiveUnavailable {
		c.snapshots[snapshotKey{source: source}] = active
	}
	if !status.PendingUnavailable {
		c.snapshots[snapshotKey{source: source, pending: true}] = pending
	}
	logger.Debugf("fetched %d alerts for metrics", len(alerts))
}

// enrichClassificationLabels copies the management-computed AlertComponent and
// AlertLayer into the alert's Labels map so they appear on the metric. Labels
// already set (e.g. via ARC) take precedence.
func enrichClassificationLabels(alert *k8s.PrometheusAlert) {
	if alert.AlertComponent != "" {
		if _, exists := alert.Labels[k8s.AlertRuleClassificationComponentKey]; !exists {
			alert.Labels[k8s.AlertRuleClassificationComponentKey] = alert.AlertComponent
		}
	}
	if alert.AlertLayer != "" {
		if _, exists := alert.Labels[k8s.AlertRuleClassificationLayerKey]; !exists {
			alert.Labels[k8s.AlertRuleClassificationLayerKey] = alert.AlertLayer
		}
	}
}

// buildAlertMetric converts a PrometheusAlert into an alertMetric with a
// pre-built prometheus.Desc. Uses the alert's labels plus the alertstate label.
func buildAlertMetric(alert *k8s.PrometheusAlert) *alertMetric {
	if alert.ActiveAt.IsZero() {
		return nil
	}

	labelNames := make([]string, 0, len(alert.Labels)+1)
	for k := range alert.Labels {
		// The backend label must not reach the series: the same alert
		// flips between backends when a fetch fails over, which would
		// churn the series identity that the dedup key already strips.
		if k != labelAlertState && k != k8s.AlertBackendLabel {
			labelNames = append(labelNames, k)
		}
	}
	sort.Strings(labelNames)
	labelNames = append(labelNames, labelAlertState)

	labelValues := make([]string, 0, len(labelNames))
	for _, name := range labelNames {
		if name == labelAlertState {
			labelValues = append(labelValues, alert.State)
		} else {
			labelValues = append(labelValues, alert.Labels[name])
		}
	}

	identity := labels.NewBuilder(labels.FromMap(alert.Labels))
	identity.Del(k8s.AlertBackendLabel)
	identity.Set(labelAlertState, alert.State)
	key := identity.Labels().String()
	var deliveredKey string
	if len(alert.DeliveryDefaults) > 0 {
		for name, value := range alert.DeliveryDefaults {
			if identity.Get(name) == "" && name != k8s.AlertBackendLabel {
				identity.Set(name, value)
			}
		}
		deliveredKey = identity.Labels().String()
	}

	return &alertMetric{
		desc:              prometheus.NewDesc(metricName, metricHelp, labelNames, nil),
		labelValues:       labelValues,
		activeAtSec:       float64(alert.ActiveAt.Unix()),
		backendPriority:   alertBackendPriority(alert.Labels[k8s.AlertBackendLabel]),
		identity:          key,
		deliveredIdentity: deliveredKey,
	}
}

// Prefer Alertmanager's delivery labels and state when sources overlap, while
// retaining alerts that are available only from Prometheus or Thanos tenancy.
func alertBackendPriority(backend string) int {
	switch backend {
	case k8s.AlertBackendAM:
		return 3
	case k8s.AlertBackendProm:
		return 2
	case k8s.AlertBackendThanos:
		return 1
	default:
		return 0
	}
}
