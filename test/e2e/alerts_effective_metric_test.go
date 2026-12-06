//go:build e2e

package e2e

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	dto "github.com/prometheus/client_model/go"
	"github.com/prometheus/common/expfmt"
	"github.com/prometheus/common/model"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/test/e2e/framework"
)

// The e2e suite pins the wire contract of the metric instead of importing
// the backend's unexported constant.
const alertsEffectiveMetricName = "alerts_effective_active_at_timestamp_seconds"

const (
	metricPollInterval = 5 * time.Second
	metricPollTimeout  = 3 * time.Minute

	// metricWarmupTimeout bounds the one-time wait for the metrics
	// endpoint to go live. On fresh CI clusters the plugin rollout, leader
	// election and first collector sync can lag the suite by more than ten
	// minutes, which no single test's poll budget should absorb.
	metricWarmupTimeout = 15 * time.Minute
)

// fetchMetrics scrapes the /metrics endpoint of the plugin replica holding
// the alert-metrics Lease. The endpoint only accepts requests
// authenticated with the prometheus-k8s client certificate, the same
// certificate the cluster-monitoring-operator mounts for the ServiceMonitor
// with the tls-client-certificate-auth scrape class. The scrape goes
// through a port-forward to the leader pod: the Service balances across
// all replicas, and only the leader serves the alert metrics.
func fetchMetrics(ctx context.Context, f *framework.Framework) (string, error) {
	scrapeURL, closeForward, err := leaderScrapeURL(ctx, f)
	if err != nil {
		return "", err
	}
	defer closeForward()
	return scrapeMetrics(ctx, f, scrapeURL)
}

// scrapeMetrics scrapes the /metrics endpoint at the given plugin pod URL
// with the prometheus-k8s client certificate.
func scrapeMetrics(ctx context.Context, f *framework.Framework, scrapeURL string) (string, error) {
	secret, err := f.Clientset.CoreV1().Secrets(k8s.ClusterMonitoringNamespace).Get(
		ctx, "metrics-client-certs", metav1.GetOptions{},
	)
	if err != nil {
		return "", fmt.Errorf("reading prometheus-k8s client certificate: %w", err)
	}

	cert, err := tls.X509KeyPair(secret.Data["tls.crt"], secret.Data["tls.key"])
	if err != nil {
		return "", fmt.Errorf("parsing prometheus-k8s client certificate: %w", err)
	}

	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{
		Certificates: []tls.Certificate{cert},
		// The plugin pod's serving certificate is issued by the service CA
		// for the Service DNS name, not for the forwarded loopback address.
		InsecureSkipVerify: true,
	}
	client := &http.Client{Timeout: 30 * time.Second, Transport: transport}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, scrapeURL, nil)
	if err != nil {
		return "", fmt.Errorf("creating request: %w", err)
	}

	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("executing request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("reading response body: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("GET %s: unexpected status %d: %s",
			scrapeURL, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return string(body), nil
}

// leaderScrapeURL port-forwards to the plugin pod currently holding the
// monitoring-plugin-metrics Lease and returns its /metrics URL together
// with the function closing the tunnel. The Lease is re-read on every
// scrape so a leader change is picked up by the next poll.
func leaderScrapeURL(ctx context.Context, f *framework.Framework) (string, func(), error) {
	podName, err := leaseHolder(ctx, f)
	if err != nil {
		return "", nil, err
	}
	return podScrapeURL(ctx, f, podName)
}

// podScrapeURL port-forwards to the given plugin pod and returns its
// /metrics URL together with the function closing the tunnel.
func podScrapeURL(ctx context.Context, f *framework.Framework, podName string) (string, func(), error) {
	port, err := podHTTPSPort(ctx, f, podName)
	if err != nil {
		return "", nil, err
	}

	addr, stop, err := f.PortForward(ctx, k8s.ClusterMonitoringNamespace, podName, port)
	if err != nil {
		return "", nil, err
	}
	return "https://" + addr + "/metrics", stop, nil
}

// leaseHolder returns the name of the pod holding the metrics Lease.
func leaseHolder(ctx context.Context, f *framework.Framework) (string, error) {
	lease, err := f.Clientset.CoordinationV1().Leases(k8s.ClusterMonitoringNamespace).Get(
		ctx, k8s.MetricsLeaderLeaseName, metav1.GetOptions{},
	)
	if err != nil {
		return "", fmt.Errorf("reading %s Lease: %w", k8s.MetricsLeaderLeaseName, err)
	}
	if lease.Spec.HolderIdentity == nil || *lease.Spec.HolderIdentity == "" {
		return "", fmt.Errorf("%s Lease has no holder yet", k8s.MetricsLeaderLeaseName)
	}
	return *lease.Spec.HolderIdentity, nil
}

// podHTTPSPort resolves the numeric https port of a plugin pod, the same
// port the monitoring-plugin Service targets by name.
func podHTTPSPort(ctx context.Context, f *framework.Framework, podName string) (int, error) {
	pod, err := f.Clientset.CoreV1().Pods(k8s.ClusterMonitoringNamespace).Get(
		ctx, podName, metav1.GetOptions{},
	)
	if err != nil {
		return 0, fmt.Errorf("reading plugin pod %s: %w", podName, err)
	}
	for _, container := range pod.Spec.Containers {
		for _, containerPort := range container.Ports {
			if containerPort.Name == "https" {
				return int(containerPort.ContainerPort), nil
			}
		}
	}
	return 0, fmt.Errorf("plugin pod %s exposes no https port", podName)
}

// scrapePodMetrics scrapes the /metrics endpoint of the given plugin pod
// through a port-forward.
func scrapePodMetrics(ctx context.Context, f *framework.Framework, podName string) (string, error) {
	scrapeURL, closeForward, err := podScrapeURL(ctx, f, podName)
	if err != nil {
		return "", err
	}
	defer closeForward()
	return scrapeMetrics(ctx, f, scrapeURL)
}

// metricsClientCAMissingMsg is the fail-closed 401 body returned when
// TLS is on but no client CA bundle is configured.
const metricsClientCAMissingMsg = "metrics client CA unavailable"

// requireMetricsClientCAWiring skips when the deployed operator has not
// wired the client CA yet (cluster-monitoring-operator#3175), so every
// metrics scrape fails closed with 401. Discovery errors such as a Lease
// without a holder are retried within a bounded period first, so a slow
// leader election cannot hide a missing client CA behind a later poll
// failure.
func requireMetricsClientCAWiring(t *testing.T, f *framework.Framework) {
	err := framework.PollWithContext(context.Background(), metricPollInterval, metricPollTimeout, func(ctx context.Context) error {
		_, err := fetchMetrics(ctx, f)
		switch {
		case err == nil:
			// The endpoint is reachable and serves with the client CA wired.
			return nil
		case strings.Contains(err.Error(), "unexpected status 401") &&
			strings.Contains(err.Error(), metricsClientCAMissingMsg):
			t.Skipf("plugin metrics endpoint has no client CA bundle wired: %v"+
				" (requires the cluster-monitoring-operator change,"+
				" openshift/cluster-monitoring-operator#3175)", err)
			return nil
		default:
			return err
		}
	})
	if err == nil {
		return
	}
	switch {
	case strings.Contains(err.Error(), "connection refused"),
		strings.Contains(err.Error(), "no such host"),
		strings.Contains(err.Error(), "404 page not found"):
		t.Skipf("plugin metrics endpoint is not available: %v", err)
	default:
		t.Fatalf("Failed to probe the plugin metrics endpoint: %v", err)
	}
}

// parseMetricFamilies parses a Prometheus text exposition body.
func parseMetricFamilies(body string) (map[string]*dto.MetricFamily, error) {
	// A shared zero-value TextParser panics on concurrent use, and
	// prometheus/common v0.67+ requires explicit UTF-8 validation.
	parser := expfmt.NewTextParser(model.UTF8Validation)
	families, err := parser.TextToMetricFamilies(strings.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("parse metrics body: %w", err)
	}
	return families, nil
}

// parseMetricSamples returns the samples of the given metric families
// (defaulting to the effective-alerts family) as a model.Vector.
func parseMetricSamples(body string, metricNames ...string) (model.Vector, error) {
	if len(metricNames) == 0 {
		metricNames = []string{alertsEffectiveMetricName}
	}

	families, err := parseMetricFamilies(body)
	if err != nil {
		return nil, err
	}

	wanted := make(map[string]struct{}, len(metricNames))
	for _, name := range metricNames {
		wanted[name] = struct{}{}
	}

	var samples model.Vector
	for name, family := range families {
		if _, ok := wanted[name]; !ok {
			continue
		}
		if family.GetType() != dto.MetricType_GAUGE {
			return nil, fmt.Errorf("metric %s is a %s, only gauges are supported", name, family.GetType())
		}
		for _, m := range family.Metric {
			sample := &model.Sample{
				Metric: model.Metric{model.MetricNameLabel: model.LabelValue(name)},
				Value:  model.SampleValue(m.GetGauge().GetValue()),
			}
			for _, lp := range m.Label {
				sample.Metric[model.LabelName(lp.GetName())] = model.LabelValue(lp.GetValue())
			}
			samples = append(samples, sample)
		}
	}
	return samples, nil
}

// samplesForAlert returns the samples whose alertname label matches.
func samplesForAlert(samples model.Vector, alertName string) model.Vector {
	var filtered model.Vector
	for _, sample := range samples {
		if sample.Metric["alertname"] == model.LabelValue(alertName) {
			filtered = append(filtered, sample)
		}
	}
	return filtered
}

// metricEndpointWarm caches the one-time wait for the metrics endpoint to
// go live, so only the first metric test pays the cluster warm-up.
var metricEndpointWarm struct {
	once sync.Once
	err  error
}

// ensureMetricEndpointWarm waits until the leader replica serves the
// effective-alert metric. On fresh CI clusters the plugin rollout, leader
// election and first collector sync can lag the suite by more than ten
// minutes: the first test waits once with a dedicated budget and the rest
// reuse the outcome, keeping each test's own poll budget for its
// assertion instead of the warm-up.
func ensureMetricEndpointWarm(t *testing.T, f *framework.Framework) {
	t.Helper()

	metricEndpointWarm.once.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), metricWarmupTimeout)
		defer cancel()
		metricEndpointWarm.err = framework.PollWithContext(ctx, metricPollInterval, metricWarmupTimeout, func(ctx context.Context) error {
			body, err := fetchMetrics(ctx, f)
			if err != nil {
				return err
			}
			if !strings.Contains(body, alertsEffectiveMetricName) {
				return fmt.Errorf("metric %s not served yet (plugin rollout, leader election or first collector sync may be in progress)", alertsEffectiveMetricName)
			}
			return nil
		})
	})
	if metricEndpointWarm.err != nil {
		t.Fatalf("Metrics endpoint did not become ready: %v", metricEndpointWarm.err)
	}
}

func waitForMetricSamples(t *testing.T, f *framework.Framework, match func(*model.Sample) bool) model.Vector {
	t.Helper()

	var matched model.Vector
	err := framework.PollWithContext(context.Background(), metricPollInterval, metricPollTimeout, func(ctx context.Context) error {
		body, err := fetchMetrics(ctx, f)
		if err != nil {
			return err
		}
		samples, err := parseMetricSamples(body)
		if err != nil {
			return err
		}

		var found model.Vector
		for _, sample := range samples {
			if match == nil || match(sample) {
				found = append(found, sample)
			}
		}
		if len(found) == 0 {
			return fmt.Errorf("no matching %s series yet", alertsEffectiveMetricName)
		}
		matched = found
		return nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for metric series: %v", err)
	}
	return matched
}

func alwaysFiringRule(alertName, exprLabel string, labels map[string]string) monitoringv1.Rule {
	forDuration := monitoringv1.Duration("1s")
	ruleLabels := map[string]string{
		"severity": "none",
	}
	for k, v := range labels {
		ruleLabels[k] = v
	}
	return monitoringv1.Rule{
		Alert:  alertName,
		Expr:   intstr.FromString(fmt.Sprintf(`absent(nonexistent{test_label=%q})`, exprLabel)),
		For:    &forDuration,
		Labels: ruleLabels,
		Annotations: map[string]string{
			"summary":     "e2e effective metric test",
			"description": "should not appear as a metric label",
			"runbook_url": "https://example.invalid/runbook",
		},
	}
}

func assertRequiredMetricLabels(t *testing.T, sample *model.Sample) {
	t.Helper()

	requiredLabels := []model.LabelName{
		"alertname",
		"alertstate",
		k8s.AlertSourceLabel,
		k8s.AlertBackendLabel,
	}
	for _, label := range requiredLabels {
		if sample.Metric[label] == "" {
			t.Errorf("missing required label %q: %s", label, sample.Metric.String())
		}
	}

	state := sample.Metric["alertstate"]
	switch state {
	case "firing", "pending", "silenced":
	default:
		t.Errorf("unexpected alertstate=%q: %s", state, sample.Metric.String())
	}

	if ts := float64(sample.Value); ts < 9.46e+08 {
		t.Errorf("suspiciously low timestamp value: %g (before year 2000): %s", ts, sample.Metric.String())
	}
}

func assertNoAnnotationLabels(t *testing.T, sample *model.Sample) {
	t.Helper()

	for _, annLabel := range []model.LabelName{"summary", "description", "runbook_url"} {
		if sample.Metric[annLabel] != "" {
			t.Errorf("contains annotation label %q (annotations should be excluded): %s",
				annLabel, sample.Metric.String())
		}
	}
}

func assertClassificationLabels(t *testing.T, sample *model.Sample) {
	t.Helper()

	if sample.Metric[k8s.AlertRuleClassificationComponentKey] == "" {
		t.Errorf("missing %s label: %s", k8s.AlertRuleClassificationComponentKey, sample.Metric.String())
	}
	if sample.Metric[k8s.AlertRuleClassificationLayerKey] == "" {
		t.Errorf("missing %s label: %s", k8s.AlertRuleClassificationLayerKey, sample.Metric.String())
	}
}

// TestMetricEndpointExposesEffectiveMetric verifies that /metrics exposes
// alerts_effective_active_at_timestamp_seconds as a gauge.
func TestMetricEndpointExposesEffectiveMetric(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	requireMetricsClientCAWiring(t, f)

	ensureMetricEndpointWarm(t, f)

	var metricBody string
	err = framework.PollWithContext(context.Background(), metricPollInterval, metricPollTimeout, func(ctx context.Context) error {
		body, err := fetchMetrics(ctx, f)
		if err != nil {
			return err
		}
		if !strings.Contains(body, alertsEffectiveMetricName) {
			return fmt.Errorf("metric %s not found yet (leader election may be in progress)", alertsEffectiveMetricName)
		}
		metricBody = body
		return nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for metric to appear: %v", err)
	}

	families, err := parseMetricFamilies(metricBody)
	if err != nil {
		t.Fatalf("Failed to parse metrics body: %v", err)
	}
	family, ok := families[alertsEffectiveMetricName]
	if !ok {
		t.Fatalf("Expected metric family %s, got none", alertsEffectiveMetricName)
	}
	if family.GetHelp() == "" {
		t.Error("Missing HELP line for metric")
	}
	if family.GetType() != dto.MetricType_GAUGE {
		t.Errorf("Missing or incorrect TYPE line for metric (expected gauge, got %s)", family.GetType())
	}

	samples, err := parseMetricSamples(metricBody)
	if err != nil {
		t.Fatalf("Failed to parse metric samples: %v", err)
	}
	if len(samples) == 0 {
		t.Fatal("Expected at least one metric series, got none")
	}
	t.Logf("Found %d metric series for %s", len(samples), alertsEffectiveMetricName)
}

// TestMetricSeriesHaveRequiredLabels verifies every series has alertname,
// alertstate, source, backend, and a valid timestamp.
func TestMetricSeriesHaveRequiredLabels(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	requireMetricsClientCAWiring(t, f)

	ensureMetricEndpointWarm(t, f)

	samples := waitForMetricSamples(t, f, nil)
	for _, sample := range samples {
		assertRequiredMetricLabels(t, sample)
	}
	t.Logf("All %d series have required labels and valid values", len(samples))
}

// TestMetricIncludesClassificationLabels verifies component and layer labels.
func TestMetricIncludesClassificationLabels(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	requireMetricsClientCAWiring(t, f)

	ensureMetricEndpointWarm(t, f)

	samples := waitForMetricSamples(t, f, nil)
	for _, sample := range samples {
		assertClassificationLabels(t, sample)
	}
	t.Logf("All %d series have classification labels (component + layer)", len(samples))
}

// TestMetricExcludesAnnotations verifies summary/description/runbook_url are
// not metric labels.
func TestMetricExcludesAnnotations(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	requireMetricsClientCAWiring(t, f)

	ensureMetricEndpointWarm(t, f)

	samples := waitForMetricSamples(t, f, nil)
	for _, sample := range samples {
		assertNoAnnotationLabels(t, sample)
	}
	t.Logf("Verified %d series - none contain annotation labels", len(samples))
}

// TestMetricIncludesCreatedFiringAlert creates a unique always-firing alert
// and checks it appears on the effective metric with expected labels and a
// timestamp that matches GET /alerts ActiveAt.
func TestMetricIncludesCreatedFiringAlert(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	requireMetricsClientCAWiring(t, f)

	ensureMetricEndpointWarm(t, f)

	ctx := context.Background()
	testNamespace, cleanup, err := f.CreateUserNamespace(ctx, "test-effective-metric")
	if err != nil {
		t.Fatalf("Failed to create test namespace: %v", err)
	}
	defer func() {
		if err := cleanup(); err != nil {
			t.Logf("cleanup failed: %v", err)
		}
	}()

	alertName := "E2EEffectiveMetricFiring"
	rule := alwaysFiringRule(alertName, "e2e_effective_metric_firing", map[string]string{
		"team": "e2e",
	})
	if _, err := createPrometheusRule(ctx, f, testNamespace, rule); err != nil {
		t.Fatalf("Failed to create PrometheusRule: %v", err)
	}

	samples := waitForMetricSamples(t, f, func(sample *model.Sample) bool {
		return sample.Metric["alertname"] == model.LabelValue(alertName)
	})
	sample := samples[0]
	assertRequiredMetricLabels(t, sample)
	assertClassificationLabels(t, sample)
	assertNoAnnotationLabels(t, sample)

	if got := sample.Metric["team"]; got != "e2e" {
		t.Errorf("expected team=e2e, got %q", got)
	}
	state := sample.Metric["alertstate"]
	if state != "firing" && state != "pending" {
		t.Errorf("expected alertstate firing or pending, got %q", state)
	}

	metricTS := float64(sample.Value)

	// Collector EnrichAlerts uses the cluster-wide path; match that here so
	// tenancy lag on a brand-new namespace cannot flake the timestamp check.
	alerts, status, err := getAlertsWithToken(f, ctx, f.BearerToken, "")
	if err != nil {
		t.Fatalf("GET /alerts failed: %v", err)
	}
	if status != http.StatusOK {
		t.Fatalf("GET /alerts status %d", status)
	}
	var alertActiveAt time.Time
	for _, alert := range alerts {
		if alert.Labels["alertname"] == alertName {
			alertActiveAt = alert.ActiveAt
			break
		}
	}
	if alertActiveAt.IsZero() {
		t.Fatalf("GET /alerts did not return %s", alertName)
	}
	if got := float64(alertActiveAt.Unix()); got != metricTS {
		t.Errorf("metric timestamp %g does not match GET /alerts ActiveAt %g", metricTS, got)
	}
}

// TestMetricReflectsAlertRelabelConfig creates a firing platform alert and an
// ARC that rewrites team, then checks the metric exposes the post-relabel
// value. Instances the ARC rejects have no series in this family.
func TestMetricReflectsAlertRelabelConfig(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	requireMetricsClientCAWiring(t, f)

	ensureMetricEndpointWarm(t, f)

	ctx := context.Background()
	testNamespace, cleanup, err := f.CreatePlatformNamespace(ctx, "test-effective-metric-relabel")
	if err != nil {
		t.Fatalf("Failed to create test namespace: %v", err)
	}
	defer func() {
		if err := cleanup(); err != nil {
			t.Logf("cleanup failed: %v", err)
		}
	}()

	alertName := "E2EEffectiveMetricRelabel"
	rule := alwaysFiringRule(alertName, "e2e_effective_metric_relabel", map[string]string{
		"team": "web",
	})
	if _, err := createPrometheusRule(ctx, f, testNamespace, rule); err != nil {
		t.Fatalf("Failed to create PrometheusRule: %v", err)
	}

	relabelConfigName := "e2e-effective-metric-team"
	arc := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name:      relabelConfigName,
			Namespace: k8s.ClusterMonitoringNamespace,
		},
		Spec: osmv1.AlertRelabelConfigSpec{
			Configs: []osmv1.RelabelConfig{
				{
					SourceLabels: []osmv1.LabelName{"alertname"},
					Regex:        alertName,
					TargetLabel:  "team",
					Replacement:  "ops",
					Action:       "Replace",
				},
			},
		},
	}
	_, err = f.Osmv1clientset.MonitoringV1().AlertRelabelConfigs(k8s.ClusterMonitoringNamespace).Create(
		ctx, arc, metav1.CreateOptions{},
	)
	if err != nil {
		t.Fatalf("Failed to create AlertRelabelConfig: %v", err)
	}
	defer func() {
		err := f.Osmv1clientset.MonitoringV1().AlertRelabelConfigs(k8s.ClusterMonitoringNamespace).Delete(
			ctx, relabelConfigName, metav1.DeleteOptions{},
		)
		if err != nil {
			t.Logf("Failed to delete AlertRelabelConfig: %v", err)
		}
	}()

	var effectiveForAlert model.Vector
	err = framework.PollWithContext(ctx, metricPollInterval, metricPollTimeout, func(ctx context.Context) error {
		body, fetchErr := fetchMetrics(ctx, f)
		if fetchErr != nil {
			return fetchErr
		}

		samples, parseErr := parseMetricSamples(body)
		if parseErr != nil {
			return parseErr
		}

		effectiveForAlert = samplesForAlert(samples, alertName)
		for _, sample := range effectiveForAlert {
			if sample.Metric["team"] == "ops" {
				return nil
			}
		}
		return fmt.Errorf("no %s series with team=ops yet", alertName)
	})
	if err != nil {
		t.Fatalf("Timeout waiting for relabeled metric: %v", err)
	}

	for _, sample := range effectiveForAlert {
		if sample.Metric["team"] != "ops" {
			t.Errorf("unexpected pre-relabel series for %s: %s", alertName, sample.Metric.String())
		}
		assertRequiredMetricLabels(t, sample)
		assertNoAnnotationLabels(t, sample)
	}
	t.Logf("Relabeling verified on metric: %s", effectiveForAlert[0].Metric.String())
}
