package k8s

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	routev1 "github.com/openshift/api/route/v1"
	routefake "github.com/openshift/client-go/route/clientset/versioned/fake"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
)

// --- parseAlertmanagerResponse ---

func TestParseAlertmanagerResponse_ValidAlerts(t *testing.T) {
	raw, _ := json.Marshal([]alertmanagerAlert{
		{
			Labels:      map[string]string{"alertname": "TestAlert", "severity": "critical"},
			Annotations: map[string]string{"summary": "test"},
			StartsAt:    time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC),
			Status:      alertmanagerAlertStatus{State: "active"},
		},
		{
			Labels: map[string]string{"alertname": "SilencedAlert"},
			Status: alertmanagerAlertStatus{State: "suppressed"},
		},
	})

	alerts, err := parseAlertmanagerResponse(raw)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 2 {
		t.Fatalf("expected 2 alerts, got %d", len(alerts))
	}
	if alerts[0].State != "firing" {
		t.Errorf("expected state=firing for active alert, got %q", alerts[0].State)
	}
	if alerts[0].Labels["alertname"] != "TestAlert" {
		t.Errorf("expected alertname=TestAlert, got %q", alerts[0].Labels["alertname"])
	}
	if alerts[1].State != "silenced" {
		t.Errorf("expected state=silenced for suppressed alert, got %q", alerts[1].State)
	}
}

func TestParseAlertmanagerResponse_UnknownStateSkipped(t *testing.T) {
	raw, _ := json.Marshal([]alertmanagerAlert{
		{
			Labels: map[string]string{"alertname": "UnknownState"},
			Status: alertmanagerAlertStatus{State: "unprocessed"},
		},
	})

	alerts, err := parseAlertmanagerResponse(raw)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 0 {
		t.Fatalf("expected 0 alerts for unknown state, got %d", len(alerts))
	}
}

func TestParseAlertmanagerResponse_InvalidJSON(t *testing.T) {
	_, err := parseAlertmanagerResponse([]byte("not json"))
	if err == nil {
		t.Fatal("expected error for invalid JSON")
	}
}

func TestParseAlertmanagerResponse_EmptyArray(t *testing.T) {
	alerts, err := parseAlertmanagerResponse([]byte("[]"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 0 {
		t.Fatalf("expected 0 alerts, got %d", len(alerts))
	}
}

// --- mapAlertmanagerState ---

func TestMapAlertmanagerState(t *testing.T) {
	cases := []struct {
		input string
		want  string
	}{
		{"active", "firing"},
		{"suppressed", "silenced"},
		{"unprocessed", ""},
		{"", ""},
		{"unknown", ""},
	}
	for _, tc := range cases {
		got := mapAlertmanagerState(tc.input)
		if got != tc.want {
			t.Errorf("mapAlertmanagerState(%q) = %q, want %q", tc.input, got, tc.want)
		}
	}
}

// --- filterAlertsByState ---

func TestFilterAlertsByState(t *testing.T) {
	alerts := []PrometheusAlert{
		{Labels: map[string]string{"alertname": "A"}, State: "firing"},
		{Labels: map[string]string{"alertname": "B"}, State: "pending"},
		{Labels: map[string]string{"alertname": "C"}, State: "firing"},
		{Labels: map[string]string{"alertname": "D"}, State: "silenced"},
	}

	firing := filterAlertsByState(alerts, "firing")
	if len(firing) != 2 {
		t.Fatalf("expected 2 firing alerts, got %d", len(firing))
	}

	pending := filterAlertsByState(alerts, "pending")
	if len(pending) != 1 {
		t.Fatalf("expected 1 pending alert, got %d", len(pending))
	}
	if pending[0].Labels["alertname"] != "B" {
		t.Errorf("expected pending alert B, got %q", pending[0].Labels["alertname"])
	}

	none := filterAlertsByState(alerts, "resolved")
	if len(none) != 0 {
		t.Fatalf("expected 0 resolved alerts, got %d", len(none))
	}
}

// --- buildRouteURL ---

func TestBuildRouteURL(t *testing.T) {
	cases := []struct {
		name        string
		host        string
		routePath   string
		requestPath string
		want        string
	}{
		{
			name:        "no route path",
			host:        "prometheus.example.com",
			routePath:   "",
			requestPath: "/api/v1/alerts",
			want:        "https://prometheus.example.com/api/v1/alerts",
		},
		{
			name:        "route path with trailing slash",
			host:        "prometheus.example.com",
			routePath:   "/prom/",
			requestPath: "/api/v1/alerts",
			want:        "https://prometheus.example.com/prom/api/v1/alerts",
		},
		{
			name:        "request path already prefixed",
			host:        "prometheus.example.com",
			routePath:   "/api",
			requestPath: "/api/v1/alerts",
			want:        "https://prometheus.example.com/api/v1/alerts",
		},
		{
			name:        "route path equals request path",
			host:        "prometheus.example.com",
			routePath:   "/api/v1/alerts",
			requestPath: "/api/v1/alerts",
			want:        "https://prometheus.example.com/api/v1/alerts",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := buildRouteURL(tc.host, tc.routePath, tc.requestPath)
			if got != tc.want {
				t.Errorf("buildRouteURL(%q, %q, %q) = %q, want %q", tc.host, tc.routePath, tc.requestPath, got, tc.want)
			}
		})
	}
}

// --- namespaceFromLabels ---

func TestNamespaceFromLabels(t *testing.T) {
	cases := []struct {
		name   string
		labels map[string]string
		want   string
	}{
		{"nil labels", nil, ""},
		{"missing namespace", map[string]string{"other": "val"}, ""},
		{"present namespace", map[string]string{"namespace": "test-ns"}, "test-ns"},
		{"whitespace-only namespace", map[string]string{"namespace": "  "}, ""},
		{"padded namespace", map[string]string{"namespace": " ns-a "}, "ns-a"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := namespaceFromLabels(tc.labels)
			if got != tc.want {
				t.Errorf("namespaceFromLabels(%v) = %q, want %q", tc.labels, got, tc.want)
			}
		})
	}
}

// --- applyAlertMetadata ---

func TestApplyAlertMetadata(t *testing.T) {
	alerts := []PrometheusAlert{
		{Labels: map[string]string{"alertname": "A"}},
		{Labels: nil},
	}

	applyAlertMetadata(alerts, AlertSourcePlatform, AlertBackendAM)

	for i, a := range alerts {
		if a.Labels[AlertSourceLabel] != AlertSourcePlatform {
			t.Errorf("alert[%d] source = %q, want %q", i, a.Labels[AlertSourceLabel], AlertSourcePlatform)
		}
		if a.Labels[AlertBackendLabel] != AlertBackendAM {
			t.Errorf("alert[%d] backend = %q, want %q", i, a.Labels[AlertBackendLabel], AlertBackendAM)
		}
	}
}

func TestApplyAlertMetadata_NilLabelsInitialized(t *testing.T) {
	alerts := []PrometheusAlert{{Labels: nil}}
	applyAlertMetadata(alerts, "src", "be")
	if alerts[0].Labels == nil {
		t.Fatal("expected labels to be initialized, got nil")
	}
}

// --- shouldPreferUserAlertmanager ---

func TestShouldPreferUserAlertmanager(t *testing.T) {
	cases := []struct {
		state string
		want  bool
	}{
		{"firing", true},
		{"silenced", true},
		{"pending", false},
		{"", false},
	}
	for _, tc := range cases {
		got := shouldPreferUserAlertmanager(tc.state)
		if got != tc.want {
			t.Errorf("shouldPreferUserAlertmanager(%q) = %v, want %v", tc.state, got, tc.want)
		}
	}
}

// --- matchesAlertState ---

func TestMatchesAlertState(t *testing.T) {
	cases := []struct {
		requested string
		alert     string
		want      bool
	}{
		{"", "firing", true},
		{"", "pending", true},
		{"", "silenced", true},
		{"firing", "firing", true},
		{"firing", "silenced", true},
		{"firing", "pending", false},
		{"pending", "pending", true},
		{"pending", "firing", false},
		{"silenced", "silenced", true},
		{"silenced", "firing", false},
	}
	for _, tc := range cases {
		got := matchesAlertState(tc.requested, tc.alert)
		if got != tc.want {
			t.Errorf("matchesAlertState(%q, %q) = %v, want %v", tc.requested, tc.alert, got, tc.want)
		}
	}
}

// --- labelsMatch ---

func TestLabelsMatch(t *testing.T) {
	cases := []struct {
		name  string
		req   map[string]string
		alert map[string]string
		want  bool
	}{
		{
			name:  "empty request matches everything",
			req:   nil,
			alert: map[string]string{"severity": "critical"},
			want:  true,
		},
		{
			name:  "exact match",
			req:   map[string]string{"severity": "critical"},
			alert: map[string]string{"severity": "critical", "alertname": "X"},
			want:  true,
		},
		{
			name:  "value mismatch",
			req:   map[string]string{"severity": "warning"},
			alert: map[string]string{"severity": "critical"},
			want:  false,
		},
		{
			name:  "label absent on alert",
			req:   map[string]string{"team": "infra"},
			alert: map[string]string{"severity": "critical"},
			want:  false,
		},
		{
			name:  "multiple labels all match",
			req:   map[string]string{"severity": "critical", "namespace": "ns-a"},
			alert: map[string]string{"severity": "critical", "namespace": "ns-a", "extra": "val"},
			want:  true,
		},
		{
			name:  "multiple labels partial mismatch",
			req:   map[string]string{"severity": "critical", "namespace": "ns-b"},
			alert: map[string]string{"severity": "critical", "namespace": "ns-a"},
			want:  false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := &GetAlertsRequest{Labels: tc.req}
			alert := &PrometheusAlert{Labels: tc.alert}
			got := labelsMatch(req, alert)
			if got != tc.want {
				t.Errorf("labelsMatch(%v, %v) = %v, want %v", tc.req, tc.alert, got, tc.want)
			}
		})
	}
}

// --- parsePrometheusRulesResponse ---

func TestParsePrometheusRulesResponse_Success(t *testing.T) {
	var rules []json.RawMessage
	for _, rule := range []Rule{
		&AlertingRule{Name: "AlertA", Type: RuleTypeAlerting, Labels: map[string]string{"severity": "critical"}},
		&RecordingRule{Name: "record:foo", Type: RuleTypeRecording, Query: "vector(1)", Labels: map[string]string{"team": "infra"}},
	} {
		rawRule, err := json.Marshal(rule)
		if err != nil {
			t.Fatalf("marshal rule fixture: %v", err)
		}
		rules = append(rules, rawRule)
	}
	raw, err := json.Marshal(prometheusRulesResponse{
		Status: "success",
		Data: prometheusRulesData{
			Groups: []prometheusRuleGroupResponse{
				{
					PrometheusRuleGroup: PrometheusRuleGroup{Name: "group-a"},
					Rules:               rules,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("marshal fixture: %v", err)
	}

	groups, err := parsePrometheusRulesResponse(raw, "prometheus")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("expected 1 group, got %d", len(groups))
	}
	if groups[0].Name != "group-a" {
		t.Errorf("expected group name group-a, got %q", groups[0].Name)
	}
	if len(groups[0].Rules) != 2 {
		t.Fatalf("expected 2 rules, got %+v", groups[0].Rules)
	}
	alerting, ok := groups[0].Rules[0].(*AlertingRule)
	if !ok || alerting.Name != "AlertA" || alerting.Labels["severity"] != "critical" {
		t.Errorf("expected alerting rule AlertA with severity=critical, got %+v", groups[0].Rules[0])
	}
	recording, ok := groups[0].Rules[1].(*RecordingRule)
	if !ok || recording.Name != "record:foo" || recording.Query != "vector(1)" || recording.Labels["team"] != "infra" {
		t.Errorf("expected recording rule record:foo with query and labels preserved, got %+v", groups[0].Rules[1])
	}
}

func TestParsePrometheusRulesResponse_InvalidResponse(t *testing.T) {
	_, err := parsePrometheusRulesResponse([]byte("not json"), "prometheus")
	if err == nil {
		t.Fatal("expected error for invalid JSON")
	}
	for _, rawRule := range []string{
		`{"type":42,"name":"AlertA"}`,
		`{"type":"unknown","name":"AlertA"}`,
		`{"type":"alerting","name":"AlertA","duration":"invalid"}`,
	} {
		t.Run(rawRule, func(t *testing.T) {
			raw := []byte(`{"status":"success","data":{"groups":[{"name":"group-a","rules":[` + rawRule + `]}]}}`)
			_, err := parsePrometheusRulesResponse(raw, "thanos")
			if err == nil {
				t.Fatal("expected error for invalid rule")
			}
			for _, expected := range []string{"thanos", "group-a"} {
				if !strings.Contains(err.Error(), expected) {
					t.Errorf("expected error to include %q, got %v", expected, err)
				}
			}
		})
	}
}

func TestParsePrometheusRulesResponse_NonSuccessStatus(t *testing.T) {
	raw, err := json.Marshal(prometheusRulesResponse{Status: "error"})
	if err != nil {
		t.Fatalf("marshal fixture: %v", err)
	}
	_, err = parsePrometheusRulesResponse(raw, "thanos")
	if err == nil {
		t.Fatal("expected error for non-success status")
	}
}

// --- applyRuleSource ---

func TestApplyRuleSource(t *testing.T) {
	groups := []PrometheusRuleGroup{
		{
			Name: "g",
			Rules: []Rule{
				&AlertingRule{
					Name:   "A",
					Type:   RuleTypeAlerting,
					Labels: nil,
					Alerts: []PrometheusRuleAlert{{Labels: nil}, {Labels: map[string]string{"alertname": "A"}}},
				},
				&RecordingRule{Name: "record:foo", Type: RuleTypeRecording},
			},
		},
	}
	applyRuleSource(groups, AlertSourcePlatform)
	rule := groups[0].Rules[0].(*AlertingRule)
	if rule.Labels[AlertSourceLabel] != AlertSourcePlatform {
		t.Errorf("rule source = %q, want %q", rule.Labels[AlertSourceLabel], AlertSourcePlatform)
	}
	if rule.Alerts[0].Labels[AlertSourceLabel] != AlertSourcePlatform {
		t.Errorf("alert[0] source = %q, want %q", rule.Alerts[0].Labels[AlertSourceLabel], AlertSourcePlatform)
	}
	if rule.Alerts[1].Labels[AlertSourceLabel] != AlertSourcePlatform {
		t.Errorf("alert[1] source = %q, want %q", rule.Alerts[1].Labels[AlertSourceLabel], AlertSourcePlatform)
	}
	if rule.Alerts[1].Labels["alertname"] != "A" {
		t.Errorf("alert[1] alertname = %q, want %q", rule.Alerts[1].Labels["alertname"], "A")
	}
	recording := groups[0].Rules[1].(*RecordingRule)
	if recording.Labels[AlertSourceLabel] != AlertSourcePlatform {
		t.Errorf("recording rule %s source = %q, want %q", recording.Name, recording.Labels[AlertSourceLabel], AlertSourcePlatform)
	}
}

// --- mergeRuleFetchResults ---

func TestMergeRuleFetchResults(t *testing.T) {
	platform := []PrometheusRuleGroup{{Name: "platform"}}
	user := []PrometheusRuleGroup{{Name: "user"}}
	platErr := errors.New("platform down")
	userErr := errors.New("user down")

	t.Run("both succeed", func(t *testing.T) {
		groups, warnings, err := mergeRuleFetchResults(platform, nil, user, nil, false)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(groups) != 2 {
			t.Fatalf("expected 2 groups, got %d", len(groups))
		}
		if len(warnings) != 0 {
			t.Errorf("expected no warnings, got %v", warnings)
		}
	})

	t.Run("cluster-wide platform error is fatal", func(t *testing.T) {
		_, _, err := mergeRuleFetchResults(nil, platErr, user, nil, false)
		if err == nil {
			t.Fatal("expected platform error")
		}
		if !errors.Is(err, platErr) {
			t.Errorf("expected platform error, got %v", err)
		}
	})

	t.Run("namespace-scoped platform error is a warning", func(t *testing.T) {
		groups, warnings, err := mergeRuleFetchResults(nil, platErr, user, nil, true)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(groups) != 1 || groups[0].Name != "user" {
			t.Fatalf("expected user group, got %+v", groups)
		}
		if len(warnings) != 1 {
			t.Fatalf("expected 1 warning, got %v", warnings)
		}
		if warnings[0] != "failed to get platform rules: platform down" {
			t.Errorf("unexpected warning %q", warnings[0])
		}
	})

	t.Run("user error is a warning", func(t *testing.T) {
		groups, warnings, err := mergeRuleFetchResults(platform, nil, nil, userErr, false)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(groups) != 1 || groups[0].Name != "platform" {
			t.Fatalf("expected platform group, got %+v", groups)
		}
		if len(warnings) != 1 {
			t.Fatalf("expected 1 warning, got %v", warnings)
		}
		if warnings[0] != "failed to get user workload rules: user down" {
			t.Errorf("unexpected warning %q", warnings[0])
		}
	})

	t.Run("both errors are fatal", func(t *testing.T) {
		_, _, err := mergeRuleFetchResults(nil, platErr, nil, userErr, true)
		if err == nil {
			t.Fatal("expected combined error")
		}
		if !errors.Is(err, platErr) {
			t.Errorf("expected platform error, got %v", err)
		}
		if !errors.Is(err, userErr) {
			t.Errorf("expected user error, got %v", err)
		}
	})
}

func TestForbiddenUpstreamResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/denied" {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		http.Error(w, "Unavailable", http.StatusServiceUnavailable)
	}))
	defer server.Close()

	for _, tc := range []struct {
		path      string
		forbidden bool
	}{
		{path: "/denied", forbidden: true},
		{path: "/unavailable", forbidden: false},
	} {
		req, err := http.NewRequest(http.MethodGet, server.URL+tc.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		_, err = (&prometheusAlerts{}).performRequest(server.Client(), req)
		if err == nil || isForbiddenResponse(err) != tc.forbidden {
			t.Fatalf("request %s: error = %v, forbidden = %t, want %t", tc.path, err, isForbiddenResponse(err), tc.forbidden)
		}
	}
}

func TestFanOutThanosTenancySkipsDeniedNamespaces(t *testing.T) {
	denied := &upstreamHTTPError{statusCode: http.StatusForbidden, body: "Forbidden"}
	outage := errors.New("tenancy unavailable")
	for _, tc := range []struct {
		name         string
		results      map[string][]string
		errors       map[string]error
		want         []string
		wantComplete bool
		wantErr      error
	}{
		{
			name:   "all namespaces denied",
			errors: map[string]error{"a": denied, "b": denied},
		},
		{
			name:         "one visible namespace",
			results:      map[string][]string{"a": {"visible"}},
			errors:       map[string]error{"b": denied},
			want:         []string{"visible"},
			wantComplete: true,
		},
		{
			name:         "visible namespace has no alerts",
			errors:       map[string]error{"a": denied},
			wantComplete: true,
		},
		{
			name:    "upstream outage remains an error when nothing was fetched",
			errors:  map[string]error{"a": denied, "b": outage},
			wantErr: outage,
		},
		{
			name:    "upstream outage with partial results is incomplete, not an error",
			results: map[string][]string{"a": {"visible"}},
			errors:  map[string]error{"b": outage},
			want:    []string{"visible"},
		},
		{
			name:         "all namespaces fetched",
			results:      map[string][]string{"a": {"x"}, "b": {"y"}},
			want:         []string{"x", "y"},
			wantComplete: true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, complete, err := fanOutThanosTenancy([]string{"a", "b"}, func(namespace string) ([]string, error) {
				return tc.results[namespace], tc.errors[namespace]
			})
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("error = %v, want %v", err, tc.wantErr)
			}
			if complete != tc.wantComplete {
				t.Fatalf("complete = %v, want %v", complete, tc.wantComplete)
			}
			if len(got) != len(tc.want) {
				t.Fatalf("results = %v, want %v", got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("results = %v, want %v", got, tc.want)
				}
			}
		})
	}
}

func TestLoadCACertPool_TrustsServiceCAAlongsideKubeconfigCA(t *testing.T) {
	kubeLeaf := mustLeafSignedBy(t, "kube")
	serviceLeaf := mustLeafSignedBy(t, "service")

	servicePath := filepath.Join(t.TempDir(), "service-ca.crt")
	if err := os.WriteFile(servicePath, serviceLeaf.caPEM, 0o600); err != nil {
		t.Fatalf("write service CA: %v", err)
	}
	t.Setenv(serviceCAFileEnv, servicePath)

	pa := &prometheusAlerts{config: &rest.Config{
		TLSClientConfig: rest.TLSClientConfig{CAData: kubeLeaf.caPEM},
	}}
	pool, err := pa.loadCACertPool()
	if err != nil {
		t.Fatalf("load CA pool: %v", err)
	}
	if _, err := kubeLeaf.leaf.Verify(x509.VerifyOptions{Roots: pool}); err != nil {
		t.Fatalf("kube API CA not trusted: %v", err)
	}
	if _, err := serviceLeaf.leaf.Verify(x509.VerifyOptions{Roots: pool}); err != nil {
		t.Fatalf("service CA not trusted: %v", err)
	}
}

func TestLoadCACertPool_ExplicitServiceCAMustExist(t *testing.T) {
	t.Setenv(serviceCAFileEnv, filepath.Join(t.TempDir(), "missing.crt"))
	pa := &prometheusAlerts{config: &rest.Config{}}
	if _, err := pa.loadCACertPool(); err == nil {
		t.Fatal("expected error when MONITORING_PLUGIN_SERVICE_CA_FILE is missing")
	}
}

func TestLoadCACertPool_MissingDefaultServiceCAIsOptional(t *testing.T) {
	t.Setenv(serviceCAFileEnv, "")
	pa := &prometheusAlerts{config: &rest.Config{}}
	pool, err := pa.loadCACertPool()
	if err != nil {
		t.Fatalf("missing default service CA should be ignored: %v", err)
	}
	if pool == nil {
		t.Fatal("expected cert pool")
	}
}

type signedLeaf struct {
	caPEM []byte
	leaf  *x509.Certificate
}

func mustLeafSignedBy(t *testing.T, commonName string) signedLeaf {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate CA key: %v", err)
	}
	caTemplate := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: commonName + "-ca"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		IsCA:                  true,
		BasicConstraintsValid: true,
		KeyUsage:              x509.KeyUsageCertSign,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTemplate, caTemplate, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatalf("create CA certificate: %v", err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatalf("parse CA certificate: %v", err)
	}

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate leaf key: %v", err)
	}
	leafTemplate := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: commonName + "-leaf"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTemplate, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatalf("create leaf certificate: %v", err)
	}
	leaf, err := x509.ParseCertificate(leafDER)
	if err != nil {
		t.Fatalf("parse leaf certificate: %v", err)
	}
	return signedLeaf{
		caPEM: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}),
		leaf:  leaf,
	}
}

// A caller denied by both platform backends gets an empty result, but the
// collector must see the source as unavailable so it keeps the previous
// snapshot instead of recording an empty refresh.
func TestFetchAlerts_BothBackendsDeniedReportsPlatformUnavailable(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "Forbidden", http.StatusForbidden)
	}))
	defer server.Close()

	routes := routefake.NewSimpleClientset(&routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: PlatformRouteName, Namespace: ClusterMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://"), Path: "/api"},
	}, &routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: PlatformAlertmanagerRouteName, Namespace: ClusterMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://"), Path: "/api"},
	})
	pa := &prometheusAlerts{routeClient: routes, config: &rest.Config{
		BearerToken:     "test-token",
		TLSClientConfig: rest.TLSClientConfig{CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})},
	}}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	status := AlertFetchStatus{}
	alerts, err := pa.getAlertsForSource(ctx, ClusterMonitoringNamespace, PlatformRouteName, PlatformAlertmanagerRouteName, AlertSourcePlatform, GetAlertsRequest{FetchStatus: &status})
	require.NoError(t, err)
	require.Empty(t, alerts)
	require.True(t, status.PlatformUnavailable)
}

// A caller denied by both user-workload backends gets an empty result, but
// the collector must see the source as unavailable so it keeps the previous
// snapshot instead of recording an empty refresh.
func TestFetchAlerts_BothBackendsDeniedReportsUserUnavailable(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "Forbidden", http.StatusForbidden)
	}))
	defer server.Close()

	routes := routefake.NewSimpleClientset(&routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadRouteName, Namespace: UserWorkloadMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://"), Path: "/api"},
	}, &routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadAlertmanagerRouteName, Namespace: UserWorkloadMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(server.URL, "https://"), Path: "/api"},
	})
	// A prometheusAlerts without Kubernetes clients has no rule namespaces
	// to fan out over, so the user fetch runs the same route fallback a
	// caller without tenancy visibility takes.
	pa := &prometheusAlerts{routeClient: routes, config: &rest.Config{
		BearerToken:     "test-token",
		TLSClientConfig: rest.TLSClientConfig{CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})},
	}}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	status := AlertFetchStatus{}
	alerts, _, err := pa.FetchAlerts(ctx, GetAlertsRequest{
		FetchSources: []string{AlertSourceUser},
		FetchStatus:  &status,
	})
	require.NoError(t, err)
	require.Empty(t, alerts)
	require.True(t, status.UserUnavailable)
}

// A fetch scoped to user-workload alerts must not touch the platform routes
// at all, and a fetch scoped to the platform must not touch user routes:
// the collector relies on this to refresh each source independently.
func TestFetchAlerts_FetchSourcesScopesUpstreamRequests(t *testing.T) {
	var userHits, platformHits atomic.Int32
	userServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		userHits.Add(1)
		switch r.URL.Path {
		case AlertmanagerAlertsPath:
			w.Header().Set("Content-Type", "application/json")
			writeAlertFixture(t, w, `[{"labels":{"alertname":"UserFiring"},"status":{"state":"active"},"startsAt":"2026-12-07T20:00:00Z"}]`)
		case PrometheusAlertsPath:
			w.Header().Set("Content-Type", "application/json")
			writeAlertFixture(t, w, `{"status":"success","data":{"alerts":[{"labels":{"alertname":"UserPending"},"state":"pending","activeAt":"2026-12-07T20:00:00Z"}]}}`)
		case PrometheusConfigPath:
			w.Header().Set("Content-Type", "application/json")
			writeAlertFixture(t, w, `{"status":"success","data":{"yaml":"global:\n  external_labels: {}\n"}}`)
		default:
			http.Error(w, "not found", http.StatusNotFound)
		}
	}))
	defer userServer.Close()
	platformServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		platformHits.Add(1)
		http.Error(w, "Forbidden", http.StatusForbidden)
	}))
	defer platformServer.Close()

	caData := append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: userServer.Certificate().Raw}),
		pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: platformServer.Certificate().Raw})...)

	routes := routefake.NewSimpleClientset(&routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: PlatformRouteName, Namespace: ClusterMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(platformServer.URL, "https://"), Path: "/api"},
	}, &routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: PlatformAlertmanagerRouteName, Namespace: ClusterMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(platformServer.URL, "https://"), Path: "/api"},
	}, &routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadRouteName, Namespace: UserWorkloadMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(userServer.URL, "https://"), Path: "/api"},
	}, &routev1.Route{
		ObjectMeta: metav1.ObjectMeta{Name: UserWorkloadAlertmanagerRouteName, Namespace: UserWorkloadMonitoringNamespace},
		Spec:       routev1.RouteSpec{Host: strings.TrimPrefix(userServer.URL, "https://"), Path: "/api"},
	})
	pa := &prometheusAlerts{routeClient: routes, config: &rest.Config{
		BearerToken:     "test-token",
		TLSClientConfig: rest.TLSClientConfig{CAData: caData},
	}}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	alerts, _, err := pa.FetchAlerts(ctx, GetAlertsRequest{State: "firing", FetchSources: []string{AlertSourceUser}})
	require.NoError(t, err)
	require.Equal(t, int32(0), platformHits.Load(), "a user-scoped fetch must not touch platform routes")
	require.Len(t, alerts, 1)
	require.Equal(t, "UserFiring", alerts[0].Labels["alertname"])
	require.Equal(t, AlertSourceUser, alerts[0].FetchSource)
	require.Equal(t, AlertSourceUser, alerts[0].Labels[AlertSourceLabel])

	alerts, _, err = pa.FetchAlerts(ctx, GetAlertsRequest{State: "firing", FetchSources: []string{AlertSourcePlatform}})
	require.NoError(t, err)
	require.Empty(t, alerts, "a platform-scoped fetch against a denied platform returns no alerts")
	require.Greater(t, platformHits.Load(), int32(0), "a platform-scoped fetch must query the platform routes")
	require.Equal(t, int32(3), userHits.Load(), "a platform-scoped fetch must not add user route requests")
}

// Two fetches for the same cache key with different credentials can run
// concurrently and complete out of order. The write order must follow the
// fetch start order, so a slower, older fetch never overwrites a newer one.
func TestLoadAlertDeliveryConfig_NewerFetchWins(t *testing.T) {
	newConfig := func(name string) []byte {
		return []byte(`{"status":"success","data":{"yaml":"global:\n  external_labels:\n    cluster: ` + name + `\n"}}`)
	}

	t.Run("older success cannot overwrite newer success", func(t *testing.T) {
		pa := &prometheusAlerts{}
		started := make(chan struct{})
		release := make(chan struct{})
		done := make(chan struct{})
		var olderConfig *alertDeliveryConfig
		var olderErr error
		go func() {
			defer close(done)
			olderConfig, olderErr = pa.loadAlertDeliveryConfig(context.Background(), "key", true, func(context.Context) ([]byte, error) {
				close(started)
				<-release
				return newConfig("older"), nil
			})
		}()
		<-started
		newer, err := pa.loadAlertDeliveryConfig(context.Background(), "key", true, func(context.Context) ([]byte, error) {
			return newConfig("newer"), nil
		})
		// Unblock the older fetch before asserting, so a panicking require
		// cannot leak a goroutine blocked on release.
		close(release)
		<-done

		require.NoError(t, err)
		require.NotNil(t, newer)
		require.Equal(t, "newer", newer.Global.ExternalLabels["cluster"])
		require.NoError(t, olderErr)
		require.NotNil(t, olderConfig)
		require.Equal(t, "older", olderConfig.Global.ExternalLabels["cluster"])

		entry, ok := pa.lookupAlertDeliveryConfig("key", true)
		require.True(t, ok)
		require.Equal(t, "newer", entry.config.Global.ExternalLabels["cluster"])
	})

	t.Run("older success cannot overwrite newer failure", func(t *testing.T) {
		pa := &prometheusAlerts{}
		started := make(chan struct{})
		release := make(chan struct{})
		done := make(chan struct{})
		var olderConfig *alertDeliveryConfig
		var olderErr error
		go func() {
			defer close(done)
			olderConfig, olderErr = pa.loadAlertDeliveryConfig(context.Background(), "key", true, func(context.Context) ([]byte, error) {
				close(started)
				<-release
				return newConfig("older"), nil
			})
		}()
		<-started
		newer, err := pa.loadAlertDeliveryConfig(context.Background(), "key", true, func(context.Context) ([]byte, error) {
			return nil, errors.New("upstream unavailable")
		})
		// Unblock the older fetch before asserting, so a panicking require
		// cannot leak a goroutine blocked on release.
		close(release)
		<-done

		require.EqualError(t, err, "upstream unavailable")
		require.Nil(t, newer)
		require.NoError(t, olderErr)
		require.NotNil(t, olderConfig)
		require.Equal(t, "older", olderConfig.Global.ExternalLabels["cluster"])

		// The newer fetch failed, so a service-account caller sees the
		// failure rather than the older fetch's config.
		entry, ok := pa.lookupAlertDeliveryConfig("key", true)
		require.True(t, ok)
		require.Error(t, entry.err)
		require.Nil(t, entry.config)
	})
}
