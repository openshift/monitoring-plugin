package metrics

import (
	"context"
	"fmt"
	"sort"
	"strings"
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
	metricHelp = "The activeAt timestamp of effective alerts that survive ARC relabeling. " +
		"Value is the Unix timestamp when the alert became active."
	droppedMetricName = "alerts_dropped_active_at_timestamp_seconds"
	droppedMetricHelp = "The activeAt timestamp of active or pending alerts rejected by ARC relabeling. " +
		"Value is the Unix timestamp when the alert became active."

	DefaultSyncInterval = 30 * time.Second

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
	source          string
	dropped         bool
	// identity is the dedup projection of the exported series: the alert's
	// labels minus the source and backend labels and reserved "__" labels,
	// plus the alertstate label. The same alert served by different
	// sources or backends shares it.
	identity string
}

type alertSnapshot struct {
	metrics          []alertMetric
	fetchedAt        time.Time
	droppedFetchedAt time.Time
}

// alertSources lists the sources the collector refreshes. The fixed
// platform-first order also keeps Collect's cross-source merges
// deterministic: identical samples keep the platform snapshot's series.
var alertSources = []string{k8s.AlertSourcePlatform, k8s.AlertSourceUser}

// AlertsCollector implements prometheus.Collector. It periodically fetches
// alerts via the management client's EnrichAlerts (which applies ARC relabeling
// and computes classification) and exposes them as the
// alerts_effective_active_at_timestamp_seconds gauge. ARC-rejected instances
// use alerts_dropped_active_at_timestamp_seconds, retaining their pending or
// firing state and original activation timestamp.
//
// Only the leader pod (determined via Lease-based leader election) runs the
// sync loop and exposes metrics. Follower pods return nothing on Collect,
// ensuring each alert appears exactly once in Prometheus.
//
// Each alert produces one time series whose value is the alert's activeAt
// Unix timestamp. Labels are the alert's enriched labels (post-ARC, source,
// backend, component, layer) plus "alertstate". Overlapping backends are
// deduplicated within each family by labels and state, both within a source's
// refresh and across sources when their snapshots overlap. Annotations are excluded
// because they are available from the alert rule definition.
//
// Platform and user-workload alerts refresh on independent loops: a slow
// workload fetch (e.g. Thanos tenancy fanning out over many namespaces)
// cannot hold back a successful platform refresh past its freshness window.
// Each alert's snapshot routing uses the source it was fetched from, while
// the exported openshift_io_alert_source label keeps the rule-enriched
// source.
type AlertsCollector struct {
	fetcher      AlertsFetcher
	syncInterval time.Duration
	now          func() time.Time

	mu        sync.RWMutex
	snapshots map[string]alertSnapshot
	leading   bool
	term      uint64

	sentinelDescs []*prometheus.Desc
}

// Register adds cleanup metrics and a leader-elected alert collector to the
// server's registry when alert management is enabled. The returned start
// function begins the leader election; call it once the HTTP listener is
// bound, so a replica that cannot serve never becomes leader. The returned
// wait function stops the elector and waits, with a timeout, for its
// best-effort Lease release after the server context is cancelled.
// releaseAfter, when not nil, is closed once the HTTP server finished
// draining after a shutdown signal; the Lease release waits for it so
// in-flight scrapes complete before another replica can serve the same
// series.
func Register(ctx context.Context, registry *prometheus.Registry, fetcher AlertsFetcher, kubeConfig *rest.Config, releaseAfter <-chan struct{}) (func(), func(), error) {
	k8s.RegisterAlertRelabelConfigGCMetrics(registry)
	if kubeConfig == nil {
		return nil, nil, fmt.Errorf("metrics leader election requires Kubernetes configuration")
	}
	collector := NewAlertsCollector(fetcher, DefaultSyncInterval)
	// Register before starting the election so a failed registration cannot
	// leave an elector competing for the Lease.
	if err := registry.Register(collector); err != nil {
		return nil, nil, fmt.Errorf("register alerts collector: %w", err)
	}
	startLeaderElection, waitForLeaderElection, err := startLeaderElection(ctx, kubeConfig, k8s.ClusterMonitoringNamespace, releaseAfter, collector.startLeading, collector.stopLeading)
	if err != nil {
		if !registry.Unregister(collector) {
			metricsLog.Warn("failed to unregister alert collector after election setup failure")
		}
		return nil, nil, fmt.Errorf("start metrics leader election: %w", err)
	}
	return startLeaderElection, waitForLeaderElection, nil
}

// NewAlertsCollector creates a collector. Leader election starts and stops its
// sync loop; followers expose no alert samples from either family.
func NewAlertsCollector(fetcher AlertsFetcher, syncInterval time.Duration) *AlertsCollector {
	return &AlertsCollector{
		fetcher:      fetcher,
		syncInterval: syncInterval,
		now:          time.Now,
		sentinelDescs: []*prometheus.Desc{
			prometheus.NewDesc(metricName, metricHelp, nil, nil),
			prometheus.NewDesc(droppedMetricName, droppedMetricHelp, nil, nil),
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
	go c.syncLoop(ctx)
}

func (c *AlertsCollector) stopLeading() {
	c.mu.Lock()
	defer c.mu.Unlock()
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

	now := c.now()
	// The same alert can be served by both sources (for example the
	// platform's Alertmanager copy and the user workload's Thanos copy).
	// Merge fresh samples that share an identity into one series: the
	// higher backend priority's labels win. Unlike the within-source merge,
	// the activation timestamp is not minimized here: the copies can
	// originate from different fetches, and a staler copy must not move an
	// occurrence's activation backward in time. The emitted activation is
	// the newest fresh one, so a re-fired occurrence is not reported with
	// the previous occurrence's activation time.
	merged := make(map[string]alertMetric)
	for _, source := range alertSources {
		snapshot, ok := c.snapshots[source]
		if !ok {
			continue
		}
		// Each source expires independently from the start of its fetch. A
		// partial result cannot refresh the unavailable source's old samples.
		// The freshness limit is twice the refresh cadence: a fetch that
		// starts on schedule but completes after the next tick still
		// replaces the previous snapshot before it expires, so scrapes never
		// observe a sample gap while refreshes succeed.
		for i := range snapshot.metrics {
			m := snapshot.metrics[i]
			fetchedAt := snapshot.fetchedAt
			if m.dropped {
				fetchedAt = snapshot.droppedFetchedAt
			}
			if now.Sub(fetchedAt) > snapshotTTLIntervals*c.syncInterval {
				continue
			}
			key := fmt.Sprintf("%t:%s", m.dropped, m.identity)
			if prev, exists := merged[key]; exists {
				activation := max(prev.activeAtSec, m.activeAtSec)
				if m.backendPriority > prev.backendPriority {
					m.activeAtSec = activation
					merged[key] = m
				} else {
					prev.activeAtSec = activation
					merged[key] = prev
				}
				continue
			}
			merged[key] = m
		}
	}
	for _, m := range merged {
		metric, err := prometheus.NewConstMetric(m.desc, prometheus.GaugeValue, m.activeAtSec, m.labelValues...)
		if err != nil {
			metricsLog.WithError(err).Warn("failed to create metric")
			continue
		}
		ch <- metric
	}
}

func (c *AlertsCollector) syncLoop(ctx context.Context) {
	// Every source refreshes on its own loop, so a slow or stalled workload
	// fetch cannot hold back the platform refreshes, and each snapshot
	// keeps the start time of its own fetch.
	var wg sync.WaitGroup
	for _, source := range alertSources {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c.sourceLoop(ctx, source)
		}()
	}
	wg.Wait()
}

// sourceLoop refreshes one source on the sync cadence. The ticker starts
// before the first refresh: a first fetch that outlasts one interval would
// otherwise delay the next fetch by a full interval, and the buffered tick
// keeps the refresh chain on schedule.
func (c *AlertsCollector) sourceLoop(ctx context.Context, source string) {
	ticker := time.NewTicker(c.syncInterval)
	defer ticker.Stop()

	c.syncSource(ctx, source)

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.syncSource(ctx, source)
		}
	}
}

// syncSource refreshes one source while this replica is still the leader.
func (c *AlertsCollector) syncSource(ctx context.Context, source string) {
	c.mu.RLock()
	term, leading := c.term, c.leading
	c.mu.RUnlock()
	if !leading || ctx.Err() != nil {
		return
	}
	c.refreshSource(ctx, term, source)
}

// sync refreshes every source once. The sync loop refreshes each source on
// its own schedule instead; tests use this to drive a full refresh round.
func (c *AlertsCollector) sync(ctx context.Context) {
	for _, source := range alertSources {
		c.syncSource(ctx, source)
	}
}

// refreshSource fetches one source's alerts and commits them as that source's
// snapshot. fetchStarted is captured before the fetch, so a snapshot's age is
// measured from the start of its own refresh rather than its completion.
func (c *AlertsCollector) refreshSource(ctx context.Context, term uint64, source string) {
	fetchStarted := c.now()
	var status k8s.AlertFetchStatus
	// AllowPartialResults keeps the remaining sources refreshing while this
	// source's backend is unavailable; the unavailable source's previous
	// snapshot is retained instead of expiring.
	alerts, _, err := c.fetcher.EnrichAlerts(ctx, k8s.GetAlertsRequest{
		IncludeDropped:      true,
		FetchStatus:         &status,
		AllowPartialResults: true,
		FetchSources:        []string{source},
	})
	if err != nil {
		// The raw error can embed request URLs and service DNS names, which
		// must not reach the logs at warn level.
		metricsLog.Warnf("failed to fetch %s alerts for metrics", source)
		return
	}
	if (source == k8s.AlertSourcePlatform && status.PlatformUnavailable) ||
		(source == k8s.AlertSourceUser && status.UserUnavailable) {
		// Retain the previous snapshot: its series stay visible from their
		// last successful refresh and expire on their own.
		return
	}

	built := make([]alertMetric, 0, len(alerts))
	seen := make(map[string]int, len(alerts))
	for i := range alerts {
		alert := &alerts[i]

		enrichClassificationLabels(alert)

		m := buildAlertMetric(alert)
		if m != nil {
			m.dropped = alert.Dropped
			key := fmt.Sprintf("%t:%s", m.dropped, m.identity)
			if index, exists := seen[key]; exists {
				earliest := min(m.activeAtSec, built[index].activeAtSec)
				if m.backendPriority > built[index].backendPriority {
					built[index] = *m
				}
				built[index].activeAtSec = earliest
				continue
			}
			seen[key] = len(built)
			built = append(built, *m)
		}
	}

	snapshot := alertSnapshot{metrics: built, fetchedAt: fetchStarted, droppedFetchedAt: fetchStarted}

	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.leading || c.term != term || ctx.Err() != nil {
		return
	}
	if source == k8s.AlertSourcePlatform && status.PlatformDropsIncomplete {
		// The dropped family is withheld rather than published partial:
		// drop the partially evaluated metrics and keep the previous ones,
		// with their own fetch time, until a complete refresh.
		complete := snapshot.metrics[:0]
		for _, metric := range snapshot.metrics {
			if !metric.dropped {
				complete = append(complete, metric)
			}
		}
		snapshot.metrics = complete
		if previous, ok := c.snapshots[source]; ok {
			snapshot.droppedFetchedAt = previous.droppedFetchedAt
			for _, metric := range previous.metrics {
				if metric.dropped {
					snapshot.metrics = append(snapshot.metrics, metric)
				}
			}
		}
	}
	if c.snapshots == nil {
		c.snapshots = make(map[string]alertSnapshot)
	}
	c.snapshots[source] = snapshot

	metricsLog.Debugf("synced %d %s alerts for metrics", len(built), source)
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
// pre-built prometheus.Desc. Uses the alert's labels plus the alertstate
// label. Labels with the reserved "__" prefix are skipped: the client
// library rejects them and would drop the whole sample.
func buildAlertMetric(alert *k8s.PrometheusAlert) *alertMetric {
	if alert.ActiveAt.IsZero() {
		return nil
	}
	name, help := metricName, metricHelp
	if alert.Dropped {
		if alert.State != "pending" && alert.State != "firing" {
			return nil
		}
		name, help = droppedMetricName, droppedMetricHelp
	}

	labelNames := make([]string, 0, len(alert.Labels)+1)
	for k := range alert.Labels {
		if k != labelAlertState && !strings.HasPrefix(k, "__") {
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

	// The identity must match the exported series except for the source and
	// backend labels, so the same alert served by different sources or
	// backends deduplicates instead of emitting overlapping series.
	identity := labels.NewBuilder(labels.FromMap(alert.Labels))
	identity.Del(k8s.AlertBackendLabel)
	identity.Del(k8s.AlertSourceLabel)
	for name := range alert.Labels {
		if strings.HasPrefix(name, "__") {
			identity.Del(name)
		}
	}
	identity.Set(labelAlertState, alert.State)

	return &alertMetric{
		desc:            prometheus.NewDesc(name, help, labelNames, nil),
		labelValues:     labelValues,
		activeAtSec:     float64(alert.ActiveAt.Unix()),
		backendPriority: alertBackendPriority(alert.Labels[k8s.AlertBackendLabel]),
		source:          alertFetchSource(alert),
		identity:        identity.Labels().String(),
	}
}

// alertFetchSource returns the source the alert was fetched from, falling
// back to the enriched source label for alerts built without a fetch.
func alertFetchSource(alert *k8s.PrometheusAlert) string {
	if alert.FetchSource != "" {
		return alert.FetchSource
	}
	return alert.Labels[k8s.AlertSourceLabel]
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
