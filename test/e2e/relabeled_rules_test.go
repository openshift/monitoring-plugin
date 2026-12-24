//go:build e2e

package e2e

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/apimachinery/pkg/util/wait"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/test/e2e/framework"
)

type listRulesResponse struct {
	Data struct {
		Groups []struct {
			Rules []k8s.AlertingRule `json:"rules"`
		} `json:"groups"`
	} `json:"data"`
}

func listAlertingRules(ctx context.Context, f *framework.Framework) ([]*k8s.AlertingRule, error) {
	rules, status, err := listAlertingRulesWithToken(ctx, f, f.BearerToken, "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("unexpected status code: %d", status)
	}
	return rules, nil
}

func TestPrometheusRuleAppearsInMemory(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	ctx := context.Background()

	testNamespace, cleanup, err := f.CreateUserNamespace(ctx, "test-prometheus-rule")
	if err != nil {
		t.Fatalf("Failed to create test namespace: %v", err)
	}
	defer func() {
		if err := cleanup(); err != nil {
			t.Logf("cleanup failed: %v", err)
		}
	}()

	testAlertName := "TestAlert"
	forDuration := monitoringv1.Duration("5m")
	testRule := monitoringv1.Rule{
		Alert: testAlertName,
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			"severity": "warning",
		},
		Annotations: map[string]string{
			"description": "Test alert for e2e testing",
			"summary":     "Test alert",
		},
	}

	_, err = createPrometheusRule(ctx, f, testNamespace, testRule)
	if err != nil {
		t.Fatalf("Failed to create PrometheusRule: %v", err)
	}

	err = wait.PollUntilContextTimeout(ctx, 2*time.Second, 2*time.Minute, true, func(ctx context.Context) (bool, error) {
		rules, err := listAlertingRules(ctx, f)
		if err != nil {
			t.Logf("Failed to list rules: %v", err)
			return false, nil
		}

		for _, rule := range rules {
			if rule.Name == testAlertName {
				expectedLabels := map[string]string{
					k8s.PrometheusRuleLabelNamespace: testNamespace,
					k8s.PrometheusRuleLabelName:      "test-prometheus-rule",
				}

				if err := compareRuleLabels(t, testAlertName, rule.Labels, expectedLabels); err != nil {
					return false, err
				}

				if _, ok := rule.Labels[k8s.AlertRuleLabelId]; !ok {
					t.Errorf("Alert %s missing openshift_io_alert_rule_id label", testAlertName)
					return false, fmt.Errorf("alert missing openshift_io_alert_rule_id label")
				}

				t.Logf("Found alert %s in memory with all expected labels", testAlertName)
				return true, nil
			}
		}

		t.Logf("Alert %s not found in memory yet (found %d rules)", testAlertName, len(rules))
		return false, nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for alert to appear in memory: %v", err)
	}
}

func TestRelabelAlert(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	ctx := context.Background()

	testNamespace, cleanup, err := f.CreatePlatformNamespace(ctx, "test-relabel-alert")
	if err != nil {
		t.Fatalf("Failed to create test namespace: %v", err)
	}
	defer func() {
		if err := cleanup(); err != nil {
			t.Logf("cleanup failed: %v", err)
		}
	}()

	forDuration := monitoringv1.Duration("5m")

	criticalRule := monitoringv1.Rule{
		Alert: "TestRelabelAlert",
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			"severity": "critical",
			"team":     "web",
		},
		Annotations: map[string]string{
			"description": "Critical alert for relabel testing",
			"summary":     "Critical test alert",
		},
	}

	warningRule := monitoringv1.Rule{
		Alert: "TestRelabelAlert",
		Expr:  intstr.FromString("up == 1"),
		For:   &forDuration,
		Labels: map[string]string{
			"severity": "warning",
			"team":     "web",
		},
		Annotations: map[string]string{
			"description": "Warning alert for relabel testing",
			"summary":     "Warning test alert",
		},
	}

	_, err = createPrometheusRule(ctx, f, testNamespace, criticalRule, warningRule)
	if err != nil {
		t.Fatalf("Failed to create PrometheusRule: %v", err)
	}

	relabelConfigName := "change-critical-team"
	arc := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name:      relabelConfigName,
			Namespace: k8s.ClusterMonitoringNamespace,
		},
		Spec: osmv1.AlertRelabelConfigSpec{
			Configs: []osmv1.RelabelConfig{
				{
					SourceLabels: []osmv1.LabelName{"alertname", "severity"},
					Regex:        "TestRelabelAlert;critical",
					Separator:    ";",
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
		err = f.Osmv1clientset.MonitoringV1().AlertRelabelConfigs(k8s.ClusterMonitoringNamespace).Delete(ctx, relabelConfigName, metav1.DeleteOptions{})
		if err != nil {
			t.Fatalf("Failed to delete AlertRelabelConfig: %v", err)
		}
	}()

	err = wait.PollUntilContextTimeout(ctx, 2*time.Second, 2*time.Minute, true, func(ctx context.Context) (bool, error) {
		rules, err := listAlertingRules(ctx, f)
		if err != nil {
			t.Logf("Failed to list rules: %v", err)
			return false, nil
		}

		foundCriticalWithOps := false

		for _, rule := range rules {
			if rule.Name == "TestRelabelAlert" {
				if rule.Labels["team"] == "ops" && rule.Labels["severity"] == "critical" {
					t.Logf("Found critical alert with team=ops (relabeling successful)")
					foundCriticalWithOps = true
				}
			}
		}

		if foundCriticalWithOps {
			t.Logf("Relabeling verified: critical alert has team=ops")
			return true, nil
		}

		t.Logf("Waiting for relabeling to take effect")
		return false, nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for relabeling to take effect: %v", err)
	}
}

// TestGetRules_AlertingRuleEnabled verifies that GET /rules reports
// alertingRuleEnabled=false while a platform rule is dropped and true again
// after it is restored. The rule must stay listed while dropped.
func TestGetRules_AlertingRuleEnabled(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	ctx := context.Background()

	testNamespace, cleanup, err := f.CreatePlatformNamespace(ctx, "test-rules-enabled")
	if err != nil {
		t.Fatalf("Failed to create test namespace: %v", err)
	}
	defer func() {
		if err := cleanup(); err != nil {
			t.Logf("cleanup failed: %v", err)
		}
	}()

	testAlertName := "TestGetRulesAlertingRuleEnabled"
	forDuration := monitoringv1.Duration("5m")
	testRule := monitoringv1.Rule{
		Alert: testAlertName,
		// The expression never matches a series, so the rule stays inactive
		// and the test proves the flag is served even without active alerts.
		Expr: intstr.FromString(`nonexistent{e2e_test="alerting_rule_enabled"}`),
		For:  &forDuration,
		Labels: map[string]string{
			"severity": "warning",
		},
	}

	_, err = createPrometheusRule(ctx, f, testNamespace, testRule)
	if err != nil {
		t.Fatalf("Failed to create PrometheusRule: %v", err)
	}

	ruleID := alertrule.GetAlertingRuleId(&testRule)

	defer cleanupARCsForRule(t, f, ctx, k8s.ClusterMonitoringNamespace, ruleID)

	// Wait until GET /rules serves the rule with its cache-enriched alert
	// rule ID. The ID label is applied from the relabeled-rules cache, so its
	// presence proves the cache has synced the rule, which the drop request
	// requires to resolve it.
	err = framework.Poll(2*time.Second, 2*time.Minute, func() error {
		rules, err := listAlertingRules(ctx, f)
		if err != nil {
			return err
		}
		for _, rule := range rules {
			if rule.Name == testAlertName {
				if got := rule.Labels[k8s.AlertRuleLabelId]; got != ruleID {
					return fmt.Errorf("alert rule ID label = %q, want %q", got, ruleID)
				}
				if !rule.AlertingRuleEnabled {
					return fmt.Errorf("alertingRuleEnabled=false, want true")
				}
				return nil
			}
		}
		return fmt.Errorf("alert rule %s not found in GET /rules response", testAlertName)
	})
	if err != nil {
		t.Fatalf("Timeout waiting for enabled rule %s: %v", testAlertName, err)
	}

	patchDrop(t, f, ctx, ruleID, false)
	droppedRuleID := waitForAlertingRuleEnabled(ctx, t, f, testAlertName, false)

	// Restore using the rule ID served by GET /rules rather than the locally
	// computed one, so the restore path exercises the API-sourced identity.
	patchDrop(t, f, ctx, droppedRuleID, true)
	waitForAlertingRuleEnabled(ctx, t, f, testAlertName, true)
}

// waitForAlertingRuleEnabled polls GET /rules until the named rule is listed
// with the wanted alertingRuleEnabled value, returning the rule ID served
// with the rule. Dropped rules stay listed, so absence from the response is
// an error, not a pass.
func waitForAlertingRuleEnabled(ctx context.Context, t *testing.T, f *framework.Framework, alertName string, wantEnabled bool) string {
	t.Helper()

	var servedRuleID string
	err := framework.Poll(2*time.Second, 2*time.Minute, func() error {
		rules, err := listAlertingRules(ctx, f)
		if err != nil {
			return err
		}
		for _, rule := range rules {
			if rule.Name == alertName {
				if rule.AlertingRuleEnabled != wantEnabled {
					return fmt.Errorf("alertingRuleEnabled=%t, want %t", rule.AlertingRuleEnabled, wantEnabled)
				}
				servedRuleID = rule.Labels[k8s.AlertRuleLabelId]
				if servedRuleID == "" {
					return fmt.Errorf("alert rule ID label is empty")
				}
				return nil
			}
		}
		return fmt.Errorf("alert rule %s not found in GET /rules response", alertName)
	})
	if err != nil {
		t.Fatalf("Timeout waiting for alertingRuleEnabled=%t on rule %s: %v", wantEnabled, alertName, err)
	}
	return servedRuleID
}

// TestDroppedRuleSuppressesAlert verifies the alert-facing side of dropping:
// while a platform rule is dropped, its firing alert is suppressed from
// GET /alerts while the rule stays listed in GET /rules, and the alert
// returns after the rule is restored.
func TestDroppedRuleSuppressesAlert(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	ctx := context.Background()

	testNamespace, cleanup, err := f.CreatePlatformNamespace(ctx, "test-drop-suppresses")
	if err != nil {
		t.Fatalf("Failed to create test namespace: %v", err)
	}
	defer func() {
		if err := cleanup(); err != nil {
			t.Logf("cleanup failed: %v", err)
		}
	}()

	testAlertName := "TestDroppedRuleSuppressesAlert"
	forDuration := monitoringv1.Duration("1s")
	testRule := monitoringv1.Rule{
		Alert: testAlertName,
		// absent() always matches one series, so the alert fires without
		// waiting for real metric data, and the expression is unique to
		// this test to avoid spec-equality conflicts.
		Expr: intstr.FromString(`absent(nonexistent{e2e_test="dropped_alert_suppressed"})`),
		For:  &forDuration,
		Labels: map[string]string{
			"severity": "warning",
		},
	}

	if _, err = createPrometheusRule(ctx, f, testNamespace, testRule); err != nil {
		t.Fatalf("Failed to create PrometheusRule: %v", err)
	}

	ruleID := alertrule.GetAlertingRuleId(&testRule)

	defer cleanupARCsForRule(t, f, ctx, k8s.ClusterMonitoringNamespace, ruleID)

	// Wait until GET /rules serves the rule with its cache-enriched ID;
	// the drop request resolves the rule against the relabeled-rules cache.
	servedRuleID := waitForAlertingRuleEnabled(ctx, t, f, testAlertName, true)

	// The rule fires, so its alert must be served by GET /alerts before
	// the drop; this makes the later absence assertion meaningful.
	waitForAlertInGetAlerts(ctx, t, f, testAlertName, true)

	patchDrop(t, f, ctx, servedRuleID, false)

	// While dropped: the rule stays listed with alertingRuleEnabled=false
	// and its alert is suppressed from GET /alerts.
	droppedRuleID := waitForAlertingRuleEnabled(ctx, t, f, testAlertName, false)
	waitForAlertInGetAlerts(ctx, t, f, testAlertName, false)

	patchDrop(t, f, ctx, droppedRuleID, true)

	waitForAlertingRuleEnabled(ctx, t, f, testAlertName, true)
	waitForAlertInGetAlerts(ctx, t, f, testAlertName, true)
}

// waitForAlertInGetAlerts waits for a firing instance or for all instances to disappear.
func waitForAlertInGetAlerts(ctx context.Context, t *testing.T, f *framework.Framework, alertName string, wantPresent bool) {
	t.Helper()

	httpClient := f.HTTPClient()
	err := framework.Poll(2*time.Second, 2*time.Minute, func() (err error) {
		alertsURL := f.PluginURL + "/api/v1/alerting/alerts"
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, alertsURL, nil)
		if err != nil {
			return err
		}
		if f.BearerToken != "" {
			req.Header.Set("Authorization", "Bearer "+f.BearerToken)
		}

		resp, err := httpClient.Do(req)
		if err != nil {
			return fmt.Errorf("failed to query alerts: %w", err)
		}
		defer func() {
			if closeErr := resp.Body.Close(); closeErr != nil && err == nil {
				err = fmt.Errorf("closing response body: %w", closeErr)
			}
		}()

		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("GET /alerts returned status %d", resp.StatusCode)
		}

		var alertsResp struct {
			Data struct {
				Alerts []k8s.PrometheusAlert `json:"alerts"`
			} `json:"data"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&alertsResp); err != nil {
			return fmt.Errorf("failed to decode alerts response: %w", err)
		}

		for _, alert := range alertsResp.Data.Alerts {
			if alert.Labels["alertname"] == alertName {
				if !wantPresent {
					return fmt.Errorf("alert %s still listed in GET /alerts", alertName)
				}
				if alert.State == "firing" {
					return nil
				}
			}
		}

		if wantPresent {
			return fmt.Errorf("no firing instance of %s in GET /alerts response", alertName)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for alert %s in GET /alerts (wantPresent=%t): %v", alertName, wantPresent, err)
	}
}

func createPrometheusRule(ctx context.Context, f *framework.Framework, namespace string, rules ...monitoringv1.Rule) (*monitoringv1.PrometheusRule, error) {
	interval := monitoringv1.Duration("30s")
	prometheusRule := &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "test-prometheus-rule",
			Namespace: namespace,
		},
		Spec: monitoringv1.PrometheusRuleSpec{
			Groups: []monitoringv1.RuleGroup{
				{
					Name:     "test-group",
					Interval: &interval,
					Rules:    rules,
				},
			},
		},
	}

	return f.Monitoringv1clientset.MonitoringV1().PrometheusRules(namespace).Create(
		ctx, prometheusRule, metav1.CreateOptions{},
	)
}

func compareRuleLabels(t *testing.T, alertName string, foundLabels map[string]string, wantedLabels map[string]string) error {
	t.Helper()
	if foundLabels == nil {
		t.Errorf("Alert %s has no labels", alertName)
		return fmt.Errorf("alert has no labels")
	}

	for key, wantValue := range wantedLabels {
		if gotValue, ok := foundLabels[key]; !ok {
			t.Errorf("Alert %s missing %s label", alertName, key)
			return fmt.Errorf("alert missing %s label", key)
		} else if gotValue != wantValue {
			t.Errorf("Alert %s has wrong %s label. Expected %s, got %s",
				alertName, key, wantValue, gotValue)
			return fmt.Errorf("alert has wrong %s label", key)
		}
	}

	return nil
}

// TestRBAC_GetRules verifies Thanos-tenancy RBAC for GET /rules.
//
// With ?namespace=: User A (no perms) gets HTTP 200 without the UWM rule in
// ns Y; User B (monitoring-rules-view in Y) sees Y but not Z; cluster-admin
// sees Y.
//
// Without ?namespace=: fan-out must not leak the rule to unprivileged users
// and must still return it for namespace-scoped viewers.
func TestRBAC_GetRules(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	ctx := context.Background()

	nsY, cleanupY, err := f.CreateUserNamespace(ctx, "test-rbac-get-rules-y")
	if err != nil {
		t.Fatalf("Failed to create namespace Y: %v", err)
	}
	defer func() {
		if err := cleanupY(); err != nil {
			t.Logf("cleanup namespace Y failed: %v", err)
		}
	}()

	nsZ, cleanupZ, err := f.CreateUserNamespace(ctx, "test-rbac-get-rules-z")
	if err != nil {
		t.Fatalf("Failed to create namespace Z: %v", err)
	}
	defer func() {
		if err := cleanupZ(); err != nil {
			t.Logf("cleanup namespace Z failed: %v", err)
		}
	}()

	userA, err := f.CreateAnonymousUser(ctx, "e2e-rbac-rules-a", "default")
	if err != nil {
		t.Fatalf("Failed to create unprivileged user A: %v", err)
	}
	defer func() {
		if err := userA.Cleanup(); err != nil {
			t.Logf("cleanup user A failed: %v", err)
		}
	}()

	userB, err := f.CreateUserWithClusterRole(ctx, "e2e-rbac-rules-b", nsY, "monitoring-rules-view")
	if err != nil {
		t.Fatalf("Failed to create scoped user B: %v", err)
	}
	defer func() {
		if err := userB.Cleanup(); err != nil {
			t.Logf("cleanup user B failed: %v", err)
		}
	}()

	nsYName := "E2ERBACGetRulesTestY"
	nsZName := "E2ERBACGetRulesTestZ"
	forDuration := monitoringv1.Duration("5m")
	ruleY := monitoringv1.Rule{
		Alert: nsYName,
		Expr:  intstr.FromString("vector(1)"),
		For:   &forDuration,
		Labels: map[string]string{
			"severity": "none",
			"e2e_test": "rbac_get_rules",
		},
	}
	ruleZ := monitoringv1.Rule{
		Alert: nsZName,
		Expr:  intstr.FromString("vector(1)"),
		For:   &forDuration,
		Labels: map[string]string{
			"severity": "none",
			"e2e_test": "rbac_get_rules",
		},
	}

	if _, err = createPrometheusRule(ctx, f, nsY, ruleY); err != nil {
		t.Fatalf("Failed to create PrometheusRule in nsY: %v", err)
	}
	if _, err = createPrometheusRule(ctx, f, nsZ, ruleZ); err != nil {
		t.Fatalf("Failed to create PrometheusRule in nsZ: %v", err)
	}

	err = wait.PollUntilContextTimeout(ctx, 2*time.Second, 2*time.Minute, true, func(ctx context.Context) (bool, error) {
		rulesY, status, err := listAlertingRulesWithToken(ctx, f, f.BearerToken, nsY)
		if err != nil {
			t.Logf("Admin GET /rules nsY failed: %v", err)
			return false, nil
		}
		if status != http.StatusOK {
			t.Logf("Admin GET /rules nsY returned status %d, retrying", status)
			return false, nil
		}
		rulesZ, status, err := listAlertingRulesWithToken(ctx, f, f.BearerToken, nsZ)
		if err != nil {
			t.Logf("Admin GET /rules nsZ failed: %v", err)
			return false, nil
		}
		if status != http.StatusOK {
			t.Logf("Admin GET /rules nsZ returned status %d, retrying", status)
			return false, nil
		}
		// Note: with an empty namespace cache this falls back to the UWM
		// proxy, so it does not prove cache convergence; see the user B wait
		// below.
		rulesAll, status, err := listAlertingRulesWithToken(ctx, f, f.BearerToken, "")
		if err != nil || status != http.StatusOK {
			t.Logf("Admin GET /rules (all namespaces) not ready: status %d, err %v", status, err)
			return false, nil
		}
		if containsRule(rulesY, nsYName) && containsRule(rulesZ, nsZName) &&
			containsRule(rulesAll, nsYName) && containsRule(rulesAll, nsZName) {
			return true, nil
		}
		t.Logf("Waiting for rules %s and %s", nsYName, nsZName)
		return false, nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for admin to see rules: %v", err)
	}

	// The admin namespace-less check above can pass while the namespace
	// cache is still empty: with no user namespaces cached, the admin falls
	// back to the UWM proxy, which user B cannot read. Wait for user B's
	// namespace-less fan-out to converge before asserting.
	err = wait.PollUntilContextTimeout(ctx, 2*time.Second, namespaceCacheConvergeTimeout, true, func(ctx context.Context) (bool, error) {
		rules, status, err := listAlertingRulesWithToken(ctx, f, userB.Token, "")
		if err != nil || status != http.StatusOK {
			t.Logf("UserB GET /rules (all namespaces) not ready: status %d, err %v", status, err)
			return false, nil
		}
		if !containsRule(rules, nsYName) {
			t.Logf("Waiting for user B namespace-less fan-out (sees %d rules)", len(rules))
			return false, nil
		}
		// The cache is now non-empty, so the admin's namespace-less view comes
		// from the fan-out (not the UWM fallback). Make sure nsZ is cached too,
		// so the NoNamespace_Z cases cannot pass just because nsZ was never
		// queried.
		adminRules, status, err := listAlertingRulesWithToken(ctx, f, f.BearerToken, "")
		if err != nil || status != http.StatusOK || !containsRule(adminRules, nsZName) {
			t.Logf("Waiting for nsZ in namespace cache: status %d, err %v", status, err)
			return false, nil
		}
		t.Logf("UserB sees rule %s and namespace cache includes nsZ", nsYName)
		return true, nil
	})
	if err != nil {
		// Best effort: the cases table below reports the actual failure, and
		// the negative cases still run.
		t.Logf("User B namespace-less rules did not converge, continuing so the cases table reports it: %v", err)
	}

	cases := []struct {
		name      string
		token     string
		namespace string
		ruleName  string
		wantRule  bool
	}{
		{"UserA_NoPerms_NamespaceY", userA.Token, nsY, nsYName, false},
		{"UserA_NoPerms_NamespaceZ", userA.Token, nsZ, nsZName, false},
		{"UserA_NoPerms_NoNamespace_Y", userA.Token, "", nsYName, false},
		{"UserA_NoPerms_NoNamespace_Z", userA.Token, "", nsZName, false},
		{"UserB_RulesView_NamespaceY", userB.Token, nsY, nsYName, true},
		{"UserB_RulesView_NamespaceZ", userB.Token, nsZ, nsZName, false},
		{"UserB_RulesView_NoNamespace_Y", userB.Token, "", nsYName, true},
		{"UserB_RulesView_NoNamespace_Z", userB.Token, "", nsZName, false},
		{"UserC_ClusterAdmin_NamespaceY", f.BearerToken, nsY, nsYName, true},
		{"UserC_ClusterAdmin_NamespaceZ", f.BearerToken, nsZ, nsZName, true},
		{"UserC_ClusterAdmin_NoNamespace_Z", f.BearerToken, "", nsZName, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rules, status, err := listAlertingRulesWithToken(ctx, f, tc.token, tc.namespace)
			if err != nil {
				t.Fatalf("GET /rules request failed: %v", err)
			}
			if status != http.StatusOK {
				t.Fatalf("Expected status %d, got %d", http.StatusOK, status)
			}
			got := containsRule(rules, tc.ruleName)
			if got != tc.wantRule {
				t.Fatalf("Rule %s visibility: want %v, got %v (%d rules returned)", tc.ruleName, tc.wantRule, got, len(rules))
			}
		})
	}
}

func containsRule(rules []*k8s.AlertingRule, alertName string) bool {
	for _, r := range rules {
		if r.Name == alertName {
			return true
		}
	}
	return false
}

// listAlertingRulesWithToken calls GET /rules and returns only alerting rules.
// A non-OK status is not an error — callers must assert on status explicitly.
func listAlertingRulesWithToken(ctx context.Context, f *framework.Framework, token, namespace string) (rules []*k8s.AlertingRule, status int, err error) {
	rulesURL := f.PluginURL + "/api/v1/alerting/rules"
	if namespace != "" {
		rulesURL += "?" + url.Values{"namespace": {namespace}}.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rulesURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := f.HTTPClient().Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer func() {
		if closeErr := resp.Body.Close(); closeErr != nil && err == nil {
			err = fmt.Errorf("closing response body: %w", closeErr)
		}
	}()

	if resp.StatusCode != http.StatusOK {
		return nil, resp.StatusCode, nil
	}

	var listResp listRulesResponse
	if decodeErr := json.NewDecoder(resp.Body).Decode(&listResp); decodeErr != nil {
		return nil, resp.StatusCode, decodeErr
	}

	for _, group := range listResp.Data.Groups {
		for i := range group.Rules {
			if group.Rules[i].Type == k8s.RuleTypeAlerting {
				rules = append(rules, &group.Rules[i])
			}
		}
	}
	return rules, resp.StatusCode, nil
}
