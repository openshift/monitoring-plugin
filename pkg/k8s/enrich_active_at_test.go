package k8s

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	routev1 "github.com/openshift/api/route/v1"
	routefake "github.com/openshift/client-go/route/clientset/versioned/fake"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
)

func TestEnrichActiveAt_ReplacesAlertmanagerTimestamp(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	promTime := time.Date(2026, 3, 9, 8, 0, 0, 0, time.UTC)

	amAlerts := []PrometheusAlert{{
		Labels:   map[string]string{"alertname": "HighCPU", "severity": "critical", AlertSourceLabel: "platform", AlertBackendLabel: "am"},
		ActiveAt: amTime,
	}}
	promAlerts := []PrometheusAlert{{
		Labels:   map[string]string{"alertname": "HighCPU", "severity": "critical", AlertSourceLabel: "platform", AlertBackendLabel: "prom"},
		ActiveAt: promTime,
		State:    "firing",
	}}

	enrichActiveAt(amAlerts, promAlerts, nil)

	if !amAlerts[0].ActiveAt.Equal(promTime) {
		t.Errorf("expected ActiveAt=%v, got %v", promTime, amAlerts[0].ActiveAt)
	}
}

func TestEnrichActiveAt_NoMatchKeepsOriginal(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)

	amAlerts := []PrometheusAlert{{
		Labels:   map[string]string{"alertname": "HighCPU", "severity": "critical"},
		ActiveAt: amTime,
	}}
	promAlerts := []PrometheusAlert{{
		Labels:   map[string]string{"alertname": "DiskFull", "severity": "warning"},
		ActiveAt: time.Date(2026, 3, 9, 8, 0, 0, 0, time.UTC),
		State:    "firing",
	}}

	enrichActiveAt(amAlerts, promAlerts, nil)

	if !amAlerts[0].ActiveAt.Equal(amTime) {
		t.Errorf("expected ActiveAt to stay %v, got %v", amTime, amAlerts[0].ActiveAt)
	}
}

func TestEnrichActiveAt_EmptyPromAlerts(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)

	amAlerts := []PrometheusAlert{{
		Labels:   map[string]string{"alertname": "HighCPU"},
		ActiveAt: amTime,
	}}

	enrichActiveAt(amAlerts, nil, nil)

	if !amAlerts[0].ActiveAt.Equal(amTime) {
		t.Errorf("expected ActiveAt to stay %v, got %v", amTime, amAlerts[0].ActiveAt)
	}
}

func TestEnrichActiveAt_SkipsZeroPromActiveAt(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)

	amAlerts := []PrometheusAlert{{
		Labels:   map[string]string{"alertname": "HighCPU"},
		ActiveAt: amTime,
	}}
	promAlerts := []PrometheusAlert{{
		Labels: map[string]string{"alertname": "HighCPU"},
		State:  "firing",
	}}

	enrichActiveAt(amAlerts, promAlerts, nil)

	if !amAlerts[0].ActiveAt.Equal(amTime) {
		t.Errorf("expected ActiveAt to stay %v when prom has zero time, got %v", amTime, amAlerts[0].ActiveAt)
	}
}

func TestAlertFingerprint_PreservesGenuineReservedLabels(t *testing.T) {
	fp1 := alertFingerprint(map[string]string{
		"alertname":       "HighCPU",
		"severity":        "critical",
		AlertSourceLabel:  "platform",
		AlertBackendLabel: "am",
	})
	fp2 := alertFingerprint(map[string]string{
		"alertname":       "HighCPU",
		"severity":        "critical",
		AlertSourceLabel:  "platform",
		AlertBackendLabel: "prom",
	})

	if fp1 == fp2 {
		t.Errorf("fingerprints must retain genuine upstream reserved-label values:\n  fp1=%q\n  fp2=%q", fp1, fp2)
	}
}

func TestAlertFingerprint_DifferentLabelsProduceDifferentKeys(t *testing.T) {
	fp1 := alertFingerprint(map[string]string{"alertname": "HighCPU", "severity": "critical"})
	fp2 := alertFingerprint(map[string]string{"alertname": "HighCPU", "severity": "warning"})

	if fp1 == fp2 {
		t.Error("fingerprints should differ when label values differ")
	}
}

func TestEnrichActiveAt_DeliveryLabels(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	promTime := amTime.Add(-time.Hour)
	for _, tc := range []struct {
		name       string
		config     string
		promLabels map[string]string
		amLabels   map[string]string
		wantMatch  bool
	}{
		{
			name: "unread defaults may vary and explicitly dropped labels stay absent",
			config: `global:
  external_labels: {cluster: cluster-a, prometheus_replica: prometheus-0}
alerting:
  alert_relabel_configs:
  - action: labeldrop
    regex: prometheus_replica
`,
			promLabels: map[string]string{"alertname": "HighCPU", "instance": "node-a"},
			amLabels:   map[string]string{"alertname": "HighCPU", "instance": "node-a", "cluster": "cluster-a"},
			wantMatch:  true,
		},
		{
			name:       "alert labels override external labels",
			config:     "global:\n  external_labels: {cluster: external-cluster}\n",
			promLabels: map[string]string{"alertname": "HighCPU", "cluster": "alert-cluster"},
			amLabels:   map[string]string{"alertname": "HighCPU", "cluster": "alert-cluster"},
			wantMatch:  true,
		},
		{
			name: "replace uses external labels and excludes plugin metadata",
			config: `global:
  external_labels: {cluster: cluster-a}
alerting:
  alert_relabel_configs:
  - source_labels: [cluster]
    target_label: severity
    replacement: critical
  - source_labels: [openshift_io_alert_backend]
    regex: .+
    action: drop
`,
			promLabels: map[string]string{"alertname": "HighCPU", "severity": "warning", "cluster": "cluster-a", AlertBackendLabel: AlertBackendProm},
			amLabels:   map[string]string{"alertname": "HighCPU", "severity": "critical", "cluster": "cluster-a", AlertBackendLabel: AlertBackendAM},
			wantMatch:  true,
		},
		{
			name: "UTF-8 label names validate even when the scheme is legacy",
			config: `global:
  metric_name_validation_scheme: legacy
alerting:
  alert_relabel_configs:
  - source_labels: [alertname]
    regex: NeverMatches
    target_label: team.name
    replacement: owned
`,
			promLabels: map[string]string{"alertname": "HighCPU", "label_name": "team.name"},
			amLabels:   map[string]string{"alertname": "HighCPU", "label_name": "team.name"},
			wantMatch:  true,
		},
		{
			name:       "dropped alert cannot enrich an old Alertmanager alert",
			config:     "alerting:\n  alert_relabel_configs:\n  - source_labels: [alertname]\n    regex: HighCPU\n    action: drop\n",
			promLabels: map[string]string{"alertname": "HighCPU"},
			amLabels:   map[string]string{"alertname": "HighCPU"},
		},
		{
			name:       "different instances remain distinct",
			config:     "global:\n  external_labels: {cluster: cluster-a}\n",
			promLabels: map[string]string{"alertname": "HighCPU", "instance": "node-a"},
			amLabels:   map[string]string{"alertname": "HighCPU", "instance": "node-b", "cluster": "cluster-a"},
		},
		{
			name: "earlier overwrite makes later external reads known",
			config: `global:
  external_labels: {cluster: cluster-a}
alerting:
  alert_relabel_configs:
  - target_label: cluster
    replacement: fixed
  - source_labels: [cluster]
    regex: (.+)
    target_label: team
    replacement: $1
`,
			promLabels: map[string]string{"alertname": "HighCPU"},
			amLabels:   map[string]string{"alertname": "HighCPU", "cluster": "fixed", "team": "fixed"},
			wantMatch:  true,
		},
		{
			name: "external read before overwrite stays rejected",
			config: `global:
  external_labels: {cluster: cluster-a}
alerting:
  alert_relabel_configs:
  - source_labels: [cluster]
    regex: (.+)
    target_label: team
    replacement: $1
  - target_label: cluster
    replacement: fixed
`,
			promLabels: map[string]string{"alertname": "HighCPU"},
			amLabels:   map[string]string{"alertname": "HighCPU", "cluster": "fixed", "team": "cluster-a"},
		},
		{
			name: "external target of dropequal is delivery-read",
			config: `global:
  external_labels: {cluster: cluster-a}
alerting:
  alert_relabel_configs:
  - source_labels: [team]
    target_label: cluster
    action: dropequal
`,
			promLabels: map[string]string{"alertname": "HighCPU", "team": "owned"},
			amLabels:   map[string]string{"alertname": "HighCPU", "team": "owned", "cluster": "cluster-b"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := json.Marshal(map[string]any{"status": "success", "data": map[string]string{"yaml": tc.config}})
			require.NoError(t, err)
			config, err := parseAlertDeliveryConfig(raw)
			require.NoError(t, err)
			originalPromLabels, originalAMLabels := maps.Clone(tc.promLabels), maps.Clone(tc.amLabels)
			promAlerts := []PrometheusAlert{{Labels: tc.promLabels, ActiveAt: promTime, State: "firing"}}
			amAlerts := []PrometheusAlert{{Labels: tc.amLabels, ActiveAt: amTime}}

			enrichActiveAt(amAlerts, promAlerts, config)

			want := amTime
			if tc.wantMatch {
				want = promTime
			}
			require.Equal(t, want, amAlerts[0].ActiveAt)
			require.Equal(t, originalPromLabels, promAlerts[0].Labels)
			require.Equal(t, originalAMLabels, amAlerts[0].Labels)
		})
	}
}

func TestExternalLabelsReadWithoutValue_RespectsOrderedWrites(t *testing.T) {
	for _, tc := range []struct {
		name   string
		config string
		read   bool
	}{
		{
			name: "write before read resolves the dependency",
			config: `global:
  external_labels: {cluster: cluster-a}
alerting:
  alert_relabel_configs:
  - target_label: cluster
    replacement: fixed
  - source_labels: [cluster]
    regex: (.+)
    target_label: team
    replacement: $1
`,
			read: false,
		},
		{
			name: "read before write keeps the dependency",
			config: `global:
  external_labels: {cluster: cluster-a}
alerting:
  alert_relabel_configs:
  - source_labels: [cluster]
    regex: (.+)
    target_label: team
    replacement: $1
  - target_label: cluster
    replacement: fixed
`,
			read: true,
		},
		{
			name: "write that does not fire keeps the dependency",
			config: `global:
  external_labels: {cluster: cluster-a}
alerting:
  alert_relabel_configs:
  - source_labels: [alertname]
    regex: NeverMatches
    target_label: cluster
    replacement: fixed
  - source_labels: [cluster]
    regex: (.+)
    target_label: team
    replacement: $1
`,
			read: true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := json.Marshal(map[string]any{"status": "success", "data": map[string]string{"yaml": tc.config}})
			require.NoError(t, err)
			config, err := parseAlertDeliveryConfig(raw)
			require.NoError(t, err)
			require.Equal(t, tc.read, externalLabelsReadWithoutValue(map[string]string{"alertname": "HighCPU"}, config))
		})
	}
}

func TestDeliveryReadsLabel_CountsEqualActionsTarget(t *testing.T) {
	raw := []byte(`{"status":"success","data":{"yaml":"alerting:\n  alert_relabel_configs:\n  - source_labels: [team]\n    target_label: cluster\n    action: keepequal\n  - source_labels: [team]\n    target_label: region\n    action: dropequal\n"}}`)
	config, err := parseAlertDeliveryConfig(raw)
	require.NoError(t, err)
	require.True(t, deliveryReadsLabel("cluster", config.Alerting.RelabelConfigs), "expected cluster to be read as the keepequal target, got unread")
	require.True(t, deliveryReadsLabel("region", config.Alerting.RelabelConfigs), "expected region to be read as the dropequal target, got unread")
	require.False(t, deliveryReadsLabel("severity", config.Alerting.RelabelConfigs), "expected severity, referenced by no rule, to be unread, got read")
}

func TestEnrichActiveAt_CollapsedInstancesRetainEarliestTimestamp(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	raw := []byte(`{"status":"success","data":{"yaml":"alerting:\n  alert_relabel_configs:\n  - action: labeldrop\n    regex: instance\n"}}`)
	config, err := parseAlertDeliveryConfig(raw)
	require.NoError(t, err)
	for _, timestamps := range [][]time.Time{
		{amTime.Add(-time.Hour), amTime.Add(-2 * time.Hour), {}},
		{amTime.Add(-2 * time.Hour), amTime.Add(-time.Hour), {}},
	} {
		amAlerts := []PrometheusAlert{{Labels: map[string]string{"alertname": "HighCPU"}, ActiveAt: amTime}}
		promAlerts := []PrometheusAlert{
			{Labels: map[string]string{"alertname": "HighCPU", "instance": "a"}, ActiveAt: timestamps[0], State: "firing"},
			{Labels: map[string]string{"alertname": "HighCPU", "instance": "b"}, ActiveAt: timestamps[1], State: "firing"},
			{Labels: map[string]string{"alertname": "HighCPU", "instance": "c"}, ActiveAt: timestamps[2], State: "firing"},
		}
		enrichActiveAt(amAlerts, promAlerts, config)

		require.Equal(t, amTime.Add(-2*time.Hour), amAlerts[0].ActiveAt)
	}
}

func TestParseAlertDeliveryConfig_InvalidResponse(t *testing.T) {
	for _, raw := range []string{
		`not json`,
		`{"status":"error","data":{"yaml":"global: {}"}}`,
		`{"status":"success","data":{"yaml":""}}`,
		`{"status":"success","data":{"yaml":"global: ["}}`,
		`{"status":"success","data":{"yaml":"alerting:\n  alert_relabel_configs: [null]"}}`,
		`{"status":"success","data":{"yaml":"alerting:\n  alert_relabel_configs:\n  - action: hashmod\n    target_label: hash\n"}}`,
	} {
		t.Run(raw, func(t *testing.T) {
			_, err := parseAlertDeliveryConfig([]byte(raw))
			require.Error(t, err)
		})
	}
}

func TestFetchAlertsForMetrics_TracksBackendAvailability(t *testing.T) {
	for _, amStatus := range []int{http.StatusOK, http.StatusForbidden} {
		t.Run(http.StatusText(amStatus), func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == AlertmanagerAlertsPath && amStatus == http.StatusOK {
					_ = json.NewEncoder(w).Encode([]alertmanagerAlert{{
						Labels: map[string]string{"alertname": "Active"}, StartsAt: time.Now(),
						Status: alertmanagerAlertStatus{State: "active"},
					}})
					return
				}
				w.WriteHeader(http.StatusForbidden)
			}))
			defer server.Close()
			host := strings.TrimPrefix(server.URL, "https://")
			routes := routefake.NewSimpleClientset(
				&routev1.Route{ObjectMeta: metav1.ObjectMeta{Name: PlatformRouteName, Namespace: ClusterMonitoringNamespace}, Spec: routev1.RouteSpec{Host: host}},
				&routev1.Route{ObjectMeta: metav1.ObjectMeta{Name: PlatformAlertmanagerRouteName, Namespace: ClusterMonitoringNamespace}, Spec: routev1.RouteSpec{Host: host}},
				&routev1.Route{ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadRouteName, Namespace: UserWorkloadMonitoringNamespace}, Spec: routev1.RouteSpec{Host: host}},
				&routev1.Route{ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadAlertmanagerRouteName, Namespace: UserWorkloadMonitoringNamespace}, Spec: routev1.RouteSpec{Host: host}},
			)
			pa := &prometheusAlerts{routeClient: routes, config: &rest.Config{
				BearerToken:     "test-token",
				TLSClientConfig: rest.TLSClientConfig{CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})},
			}}
			status := AlertMetricsFetch{Source: AlertSourcePlatform}
			alerts, warnings, err := pa.FetchAlerts(context.Background(), GetAlertsRequest{Metrics: &status})
			require.NoError(t, err)
			require.NotEmpty(t, warnings)
			require.True(t, status.PendingUnavailable)
			require.Equal(t, amStatus == http.StatusForbidden, status.ActiveUnavailable)
			if amStatus == http.StatusOK {
				require.Len(t, alerts, 1)
				require.Equal(t, "firing", alerts[0].State)
				userStatus := AlertMetricsFetch{Source: AlertSourceUser}
				_, warnings, err = pa.FetchAlerts(context.Background(), GetAlertsRequest{Metrics: &userStatus})
				require.NoError(t, err)
				require.Contains(t, warnings[0], "incomplete Thanos tenancy alert fetch")
				require.True(t, userStatus.ActiveUnavailable, "Alertmanager alone cannot replace an incomplete user snapshot")
				require.True(t, userStatus.PendingUnavailable)
			} else {
				require.Empty(t, alerts)
				alerts, err = pa.getAlertsForSource(context.Background(), ClusterMonitoringNamespace, PlatformRouteName, PlatformAlertmanagerRouteName, AlertSourcePlatform)
				require.NoError(t, err)
				require.Empty(t, alerts)
			}
		})
	}
}

func TestFanOutTenancyAlerts_ReportsPartialResults(t *testing.T) {
	for _, available := range [][]PrometheusAlert{nil, {{State: "firing"}}} {
		alerts, warnings, err := fanOutTenancyAlerts(context.Background(), []string{"healthy", "unavailable"}, func(namespace string) ([]PrometheusAlert, []string, error) {
			if namespace == "healthy" {
				return available, nil, nil
			}
			return nil, nil, context.DeadlineExceeded
		})
		require.ErrorIs(t, err, context.DeadlineExceeded)
		require.Empty(t, warnings)
		require.Len(t, alerts, len(available))
	}
}

func TestFanOutTenancyAlerts_AccumulatesWarnings(t *testing.T) {
	alerts, warnings, err := fanOutTenancyAlerts(context.Background(), []string{"healthy", "warned"}, func(namespace string) ([]PrometheusAlert, []string, error) {
		if namespace == "warned" {
			return []PrometheusAlert{{State: "firing"}}, []string{"partial response: store unavailable"}, nil
		}
		return []PrometheusAlert{{State: "pending"}}, nil, nil
	})
	require.NoError(t, err)
	require.Len(t, alerts, 2)
	require.Equal(t, []string{`namespace "warned": partial response: store unavailable`}, warnings)
}

func TestPrometheusAlertsResponse_DecodesWarnings(t *testing.T) {
	var resp prometheusAlertsResponse
	err := json.Unmarshal([]byte(`{"status":"success","data":{"alerts":[]},"warnings":["query was partially skipped"]}`), &resp)
	require.NoError(t, err)
	require.Equal(t, "success", resp.Status)
	require.Empty(t, resp.Data.Alerts)
	require.Equal(t, []string{"query was partially skipped"}, resp.Warnings)
}

func TestMergeUserWorkloadDeliveryState(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	promTime := amTime.Add(-time.Hour)

	for _, tc := range []struct {
		name         string
		amStatus     int
		wantWarnings bool
	}{
		{name: "alertmanager delivery state wins", amStatus: http.StatusOK},
		{name: "alertmanager unreachable degrades to thanos", amStatus: http.StatusForbidden, wantWarnings: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case AlertmanagerAlertsPath:
					if tc.amStatus != http.StatusOK {
						w.WriteHeader(tc.amStatus)
						return
					}
					_ = json.NewEncoder(w).Encode([]alertmanagerAlert{{
						Labels:   map[string]string{"alertname": "HighCPU", "namespace": "ns1", "prometheus": "openshift-user-workload-monitoring/user-workload"},
						StartsAt: amTime,
						Status:   alertmanagerAlertStatus{State: "suppressed"},
					}})
				case PrometheusConfigPath:
					_, _ = w.Write([]byte(`{"status":"success","data":{"yaml":"global:\n  external_labels:\n    prometheus: openshift-user-workload-monitoring/user-workload\n"}}`))
				default:
					t.Errorf("unexpected request path %s", r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			routes := routefake.NewSimpleClientset(
				&routev1.Route{ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadRouteName, Namespace: UserWorkloadMonitoringNamespace}, Spec: routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://")}},
				&routev1.Route{ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadAlertmanagerRouteName, Namespace: UserWorkloadMonitoringNamespace}, Spec: routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://")}},
			)
			pa := &prometheusAlerts{routeClient: routes, config: &rest.Config{
				BearerToken:     "test-token",
				TLSClientConfig: rest.TLSClientConfig{CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})},
			}}
			thanosAlerts := []PrometheusAlert{
				{Labels: map[string]string{"alertname": "HighCPU", "namespace": "ns1"}, State: "firing", ActiveAt: promTime},
				{Labels: map[string]string{"alertname": "Waiting", "namespace": "ns1"}, State: "pending", ActiveAt: promTime},
			}
			applyAlertMetadata(thanosAlerts, AlertSourceUser, AlertBackendThanos)

			merged, warnings := pa.mergeUserWorkloadDeliveryState(context.Background(), thanosAlerts)
			if tc.wantWarnings {
				require.NotEmpty(t, warnings)
				require.Equal(t, thanosAlerts, merged)
				require.Equal(t, map[string]string{"prometheus": "openshift-user-workload-monitoring/user-workload"}, merged[0].DeliveryDefaults)
				require.NotContains(t, merged[0].Labels, "prometheus")
				require.Empty(t, merged[1].DeliveryDefaults)
				return
			}
			require.Empty(t, warnings)
			require.Len(t, merged, 2)
			require.Equal(t, "silenced", merged[0].State)
			require.Equal(t, promTime, merged[0].ActiveAt)
			require.Equal(t, AlertBackendAM, merged[0].Labels[AlertBackendLabel])
			require.Equal(t, "pending", merged[1].State)
			require.Equal(t, AlertBackendThanos, merged[1].Labels[AlertBackendLabel])
			for _, alert := range merged {
				if alert.Labels["alertname"] == "HighCPU" && alert.State == "firing" {
					t.Fatal("firing copy of a silenced alert survived the merge")
				}
			}
		})
	}
}

func TestFetchAlerts_DeliveryConfig(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	promTime := amTime.Add(-time.Hour)
	for _, source := range []string{AlertSourcePlatform, AlertSourceUser} {
		for _, configStatus := range []int{http.StatusOK, http.StatusForbidden} {
			t.Run(source+"/"+http.StatusText(configStatus), func(t *testing.T) {
				server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if got := r.Header.Get("Authorization"); got != "Bearer test-token" {
						t.Errorf("expected Authorization Bearer test-token, got %q", got)
					}
					switch r.URL.Path {
					case AlertmanagerAlertsPath:
						_ = json.NewEncoder(w).Encode([]alertmanagerAlert{
							{Labels: map[string]string{"alertname": "HighCPU", "cluster": "cluster-a", "severity": "critical"}, StartsAt: amTime, Status: alertmanagerAlertStatus{State: "active"}},
							{Labels: map[string]string{"alertname": "ExactMatch", "cluster": "cluster-a"}, StartsAt: amTime, Status: alertmanagerAlertStatus{State: "suppressed"}},
						})
					case PrometheusAlertsPath:
						_ = json.NewEncoder(w).Encode(prometheusAlertsResponse{Status: "success", Data: prometheusAlertsData{Alerts: []PrometheusAlert{
							{Labels: map[string]string{"alertname": "HighCPU", "cluster": "cluster-a", "severity": "warning"}, State: "firing", ActiveAt: promTime},
							{Labels: map[string]string{"alertname": "ExactMatch", "cluster": "cluster-a"}, State: "firing", ActiveAt: promTime},
							{Labels: map[string]string{"alertname": "Waiting"}, State: "pending", ActiveAt: promTime},
						}}})
					case PrometheusConfigPath:
						w.WriteHeader(configStatus)
						if configStatus == http.StatusOK {
							_, _ = w.Write([]byte(`{"status":"success","data":{"yaml":"global:\n  external_labels: {cluster: cluster-a}\nalerting:\n  alert_relabel_configs:\n  - source_labels: [alertname]\n    regex: HighCPU\n    target_label: severity\n    replacement: critical\n"}}`))
						}
					default:
						t.Errorf("unexpected request path %s", r.URL.Path)
						w.WriteHeader(http.StatusNotFound)
					}
				}))
				defer server.Close()
				namespace, promRoute, amRoute := ClusterMonitoringNamespace, PlatformRouteName, PlatformAlertmanagerRouteName
				if source == AlertSourceUser {
					namespace, promRoute, amRoute = UserWorkloadMonitoringNamespace, UserWorkloadRouteName, UserWorkloadAlertmanagerRouteName
				}
				routes := routefake.NewSimpleClientset(&routev1.Route{
					ObjectMeta: metav1.ObjectMeta{Name: promRoute, Namespace: namespace},
					Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://"), Path: "/api"},
				}, &routev1.Route{
					ObjectMeta: metav1.ObjectMeta{Name: amRoute, Namespace: namespace},
					Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://"), Path: "/api"},
				})
				pa := &prometheusAlerts{routeClient: routes, config: &rest.Config{
					BearerToken:     "test-token",
					TLSClientConfig: rest.TLSClientConfig{CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})},
				}}
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				var alerts []PrometheusAlert
				var err error
				if source == AlertSourceUser {
					alerts, err = pa.getUserWorkloadAlertsViaAlertmanager(ctx)
				} else {
					alerts, err = pa.getAlertsForSource(ctx, namespace, promRoute, amRoute, source)
				}
				require.NoError(t, err)
				require.Len(t, alerts, 3)
				// Without a config, only the exact label match enriches.
				wantTransformed, wantExact := promTime, promTime
				if configStatus != http.StatusOK {
					wantTransformed, wantExact = amTime, promTime
				}
				require.Equal(t, wantTransformed, alerts[0].ActiveAt)
				require.Equal(t, wantExact, alerts[1].ActiveAt)
				require.Equal(t, "silenced", alerts[1].State)
				require.Equal(t, "pending", alerts[2].State)
				require.Equal(t, promTime, alerts[2].ActiveAt)
			})
		}
	}
}

func TestEnrichActiveAt_PreservesOriginalMetadataForRelabeling(t *testing.T) {
	activeAt := time.Now().Add(-time.Hour)
	promAlerts := []PrometheusAlert{{Labels: map[string]string{"alertname": "MetadataCollision", AlertSourceLabel: "original-source", AlertBackendLabel: "original-backend"}, ActiveAt: activeAt, State: "firing"}}
	amAlerts := []PrometheusAlert{{Labels: map[string]string{"alertname": "MetadataCollision", AlertSourceLabel: "original-source", AlertBackendLabel: "original-backend", "team": "original-source;original-backend"}, ActiveAt: time.Now()}}

	applyAlertMetadata(promAlerts, AlertSourcePlatform, AlertBackendProm)
	applyAlertMetadata(amAlerts, AlertSourcePlatform, AlertBackendAM)

	config, err := parseAlertDeliveryConfig([]byte(`{"status":"success","data":{"yaml":"alerting:\n  alert_relabel_configs:\n  - source_labels: [openshift_io_alert_source, openshift_io_alert_backend]\n    target_label: team\n"}}`))
	require.NoError(t, err)

	enrichActiveAt(amAlerts, promAlerts, config)
	require.Equal(t, activeAt, amAlerts[0].ActiveAt)
	require.Equal(t, AlertBackendProm, promAlerts[0].Labels[AlertBackendLabel])
	require.Equal(t, AlertBackendAM, amAlerts[0].Labels[AlertBackendLabel])
}

func TestEnrichActiveAt_AmbiguousReplicaIdentity(t *testing.T) {
	activeAt, receivedAt := time.Now().Add(-time.Hour), time.Now()
	for _, tc := range []struct {
		name       string
		rules      string
		promLabels map[string]string
		amLabels   map[string]string
		match      bool
	}{
		{name: "unread default matches a different replica value", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert", "prometheus_replica": "prometheus-0"}, match: true},
		{name: "a surviving default must be present in Alertmanager", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert"}},
		{name: "different alert-carried replica values do not match", promLabels: map[string]string{"alertname": "ReplicaAlert", "prometheus_replica": "prometheus-0"}, amLabels: map[string]string{"alertname": "ReplicaAlert", "prometheus_replica": "prometheus-1"}},
		{name: "alert-carried replica matches on both sides", promLabels: map[string]string{"alertname": "ReplicaAlert", "prometheus_replica": "prometheus-0"}, amLabels: map[string]string{"alertname": "ReplicaAlert", "prometheus_replica": "prometheus-0"}, match: true},
		{name: "relabeling can overwrite the default with a known value", rules: "  - target_label: prometheus_replica\n    replacement: fixed\n", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert", "prometheus_replica": "fixed"}, match: true},
		{name: "a relabel-written value cannot match a different replica", rules: "  - target_label: prometheus_replica\n    replacement: fixed\n", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert", "prometheus_replica": "prometheus-1"}},
		{name: "discarding replica before any read is safe", rules: "  - action: labeldrop\n    regex: prometheus_replica\n", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert"}, match: true},
		{name: "reading replica before discarding remains ambiguous", rules: "  - source_labels: [prometheus_replica]\n    target_label: replica_copy\n  - action: labeldrop\n    regex: prometheus_replica\n", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert", "replica_copy": "prometheus-1"}},
		{name: "mapping replica before discarding remains ambiguous", rules: "  - action: labelmap\n    regex: prometheus_replica\n    replacement: replica_copy\n  - action: labeldrop\n    regex: prometheus_replica\n", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert", "replica_copy": "prometheus-1"}},
		{name: "keeping only other labels discards replica", rules: "  - action: labelkeep\n    regex: alertname\n", promLabels: map[string]string{"alertname": "ReplicaAlert"}, amLabels: map[string]string{"alertname": "ReplicaAlert"}, match: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			yaml := "global:\n  external_labels: {prometheus_replica: prometheus-1}\n"
			if tc.rules != "" {
				yaml += "alerting:\n  alert_relabel_configs:\n" + tc.rules
			}
			raw, err := json.Marshal(map[string]any{"status": "success", "data": map[string]string{"yaml": yaml}})
			require.NoError(t, err)
			config, err := parseAlertDeliveryConfig(raw)
			require.NoError(t, err)
			amAlerts := []PrometheusAlert{{Labels: tc.amLabels, ActiveAt: receivedAt}}
			enrichActiveAt(amAlerts, []PrometheusAlert{{Labels: tc.promLabels, ActiveAt: activeAt, State: "firing"}}, config)
			want := receivedAt
			if tc.match {
				want = activeAt
			}
			require.Equal(t, want, amAlerts[0].ActiveAt)
		})
	}
}

func TestEnrichActiveAt_ExternalLabelCandidates(t *testing.T) {
	startsAt := time.Now().UTC()
	config := &alertDeliveryConfig{}
	config.Global.ExternalLabels = map[string]string{"cluster": "default"}
	promAlerts := []PrometheusAlert{
		{Labels: map[string]string{"alertname": "Test", "cluster": "a"}, ActiveAt: startsAt.Add(-time.Hour), State: "firing"},
		{Labels: map[string]string{"alertname": "Test", "cluster": "b"}, ActiveAt: startsAt.Add(-2 * time.Hour), State: "firing"},
		{Labels: map[string]string{"alertname": "Test"}, ActiveAt: startsAt.Add(-3 * time.Hour), State: "firing"},
	}
	newAlertmanagerAlerts := func() []PrometheusAlert {
		return []PrometheusAlert{
			{Labels: map[string]string{"alertname": "Test", "cluster": "a"}, ActiveAt: startsAt},
			{Labels: map[string]string{"alertname": "Test", "cluster": "b"}, ActiveAt: startsAt},
		}
	}
	amAlerts := newAlertmanagerAlerts()
	enrichActiveAt(amAlerts, promAlerts[:2], config)
	require.Equal(t, promAlerts[0].ActiveAt, amAlerts[0].ActiveAt)
	require.Equal(t, promAlerts[1].ActiveAt, amAlerts[1].ActiveAt)

	amAlerts = newAlertmanagerAlerts()
	enrichActiveAt(amAlerts, promAlerts, config)
	require.Equal(t, startsAt, amAlerts[0].ActiveAt)
	require.Equal(t, startsAt, amAlerts[1].ActiveAt)
}

// TestEnrichActiveAt_PlatformExternalLabels mirrors the default OpenShift
// platform Prometheus: external labels identify the instance
// (prometheus=openshift-monitoring/k8s) and the replica
// (prometheus_replica), and delivery drops only the replica. Alerts from
// /api/v1/alerts carry neither label, so enrichment must not treat their
// identity as ambiguous.
func TestEnrichActiveAt_PlatformExternalLabels(t *testing.T) {
	amTime := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	promTime := amTime.Add(-time.Hour)
	for _, tc := range []struct {
		name     string
		config   string
		amLabels map[string]string
	}{
		{
			name: "delivery drops the replica label",
			config: `global:
  external_labels: {prometheus: openshift-monitoring/k8s, prometheus_replica: prometheus-k8s-0}
alerting:
  alert_relabel_configs:
  - action: labeldrop
    regex: prometheus_replica
`,
			amLabels: map[string]string{"alertname": "KubePodCrashLooping", "namespace": "default", "prometheus": "openshift-monitoring/k8s"},
		},
		{
			name: "delivery keeps the replica label",
			config: `global:
  external_labels: {prometheus: openshift-monitoring/k8s, prometheus_replica: prometheus-k8s-0}
`,
			amLabels: map[string]string{"alertname": "KubePodCrashLooping", "namespace": "default", "prometheus": "openshift-monitoring/k8s", "prometheus_replica": "prometheus-k8s-1"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := json.Marshal(map[string]any{"status": "success", "data": map[string]string{"yaml": tc.config}})
			require.NoError(t, err)
			config, err := parseAlertDeliveryConfig(raw)
			require.NoError(t, err)
			promAlerts := []PrometheusAlert{{Labels: map[string]string{"alertname": "KubePodCrashLooping", "namespace": "default"}, ActiveAt: promTime, State: "firing"}}
			amAlerts := []PrometheusAlert{{Labels: tc.amLabels, ActiveAt: amTime}}

			enrichActiveAt(amAlerts, promAlerts, config)

			require.Equal(t, promTime, amAlerts[0].ActiveAt)
		})
	}
}

func TestUserWorkloadAlertDeliveryConfig_ServiceFallback(t *testing.T) {
	activeAt, receivedAt := time.Now().UTC().Add(-time.Hour).Truncate(time.Second), time.Now().UTC().Truncate(time.Second)
	serviceHost := UserWorkloadPrometheusServiceName + "." + UserWorkloadMonitoringNamespace + ".svc"
	caPEM, certificate := mustServiceServerCert(t, serviceHost)
	requests := make(chan string, 8)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.Host + r.URL.Path
		switch r.URL.Path {
		case AlertmanagerAlertsPath:
			_ = json.NewEncoder(w).Encode([]alertmanagerAlert{{Labels: map[string]string{"alertname": "ServiceFallback", "cluster": "service-config", "team": "ops"}, StartsAt: receivedAt, Status: alertmanagerAlertStatus{State: "active"}}})
		case PrometheusAlertsPath:
			_ = json.NewEncoder(w).Encode(prometheusAlertsResponse{Status: "success", Data: prometheusAlertsData{Alerts: []PrometheusAlert{{Labels: map[string]string{"alertname": "ServiceFallback", "cluster": "service-config", "team": "web"}, ActiveAt: activeAt, State: "firing"}}}})
		case PrometheusConfigPath:
			_, _ = w.Write([]byte(`{"status":"success","data":{"yaml":"global:\n  external_labels: {cluster: service-config}\nalerting:\n  alert_relabel_configs:\n  - target_label: team\n    replacement: ops\n"}}`))
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12}
	server.StartTLS()
	defer server.Close()
	// Only Alertmanager has a Route; Prometheus must use its Service.
	routes := routefake.NewSimpleClientset(&routev1.Route{ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadAlertmanagerRouteName, Namespace: UserWorkloadMonitoringNamespace}, Spec: routev1.RouteSpec{Host: strings.Replace(strings.TrimPrefix(server.URL, "https://"), "127.0.0.1", serviceHost, 1)}})
	pa := &prometheusAlerts{routeClient: routes, config: &rest.Config{BearerToken: "test-token", TLSClientConfig: rest.TLSClientConfig{CAData: caPEM}, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
		var dialer net.Dialer
		return dialer.DialContext(ctx, network, server.Listener.Addr().String())
	}}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	alerts, err := pa.getUserWorkloadAlertsViaAlertmanager(ctx)
	require.NoError(t, err)
	require.Len(t, alerts, 1)
	require.Equal(t, activeAt, alerts[0].ActiveAt)
	require.Len(t, requests, 3)
	<-requests // Alertmanager Route.
	require.Equal(t, fmt.Sprintf("%s:%d%s", serviceHost, UserWorkloadPrometheusPort, PrometheusAlertsPath), <-requests)
	require.Equal(t, fmt.Sprintf("%s:%d%s", serviceHost, UserWorkloadPrometheusPort, PrometheusConfigPath), <-requests)
}
