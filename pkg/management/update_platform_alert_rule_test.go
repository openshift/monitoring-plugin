package management_test

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"testing"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/management"
	"github.com/openshift/monitoring-plugin/pkg/management/testutils"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

var (
	// upOriginalPlatformRule is as stored in the PrometheusRule (without k8s labels).
	upOriginalPlatformRule = monitoringv1.Rule{
		Alert: "PlatformAlert",
		Expr:  intstr.FromString("node_down == 1"),
		Labels: map[string]string{
			"severity": "critical",
		},
	}
	upOriginalPlatformRuleId = alertrule.GetAlertingRuleId(&upOriginalPlatformRule)

	// upPlatformRule is as seen by RelabeledRules (with k8s labels added).
	upPlatformRule = monitoringv1.Rule{
		Alert: "PlatformAlert",
		Expr:  intstr.FromString("node_down == 1"),
		Labels: map[string]string{
			"severity":                       "critical",
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      "platform-rule",
			k8s.AlertRuleLabelId:             upOriginalPlatformRuleId,
		},
	}
	upPlatformRuleId = alertrule.GetAlertingRuleId(&upPlatformRule)

	upUserRule = monitoringv1.Rule{
		Alert: "UserAlert",
		Labels: map[string]string{
			k8s.PrometheusRuleLabelNamespace: "user-namespace",
			k8s.PrometheusRuleLabelName:      "user-rule",
		},
	}
	upUserRuleId = alertrule.GetAlertingRuleId(&upUserRule)
)

func newUpdatePlatformClient(t *testing.T) (management.Client, *testutils.MockClient) {
	t.Helper()
	mockK8s := &testutils.MockClient{}
	mockK8s.NamespaceFunc = func() k8s.NamespaceInterface {
		return &testutils.MockNamespaceInterface{
			IsClusterMonitoringNamespaceFunc: func(name string) bool {
				return name == "openshift-monitoring"
			},
		}
	}
	return management.New(context.Background(), mockK8s), mockK8s
}

func mockPlatformRelabeledGet(ruleId string, rule monitoringv1.Rule) func() k8s.RelabeledRulesInterface {
	return func() k8s.RelabeledRulesInterface {
		return &testutils.MockRelabeledRulesInterface{
			GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
				if id == ruleId {
					return rule, true
				}
				return monitoringv1.Rule{}, false
			},
		}
	}
}

func makePlatformPR(namespace, name string, rules ...monitoringv1.Rule) *testutils.MockPrometheusRuleInterface {
	return &testutils.MockPrometheusRuleInterface{
		GetFunc: func(_ context.Context, ns, n string) (*monitoringv1.PrometheusRule, bool, error) {
			return &monitoringv1.PrometheusRule{
				ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: n},
				Spec: monitoringv1.PrometheusRuleSpec{
					Groups: []monitoringv1.RuleGroup{{Name: "grp", Rules: rules}},
				},
			}, true, nil
		},
	}
}

// --- Managed-by / GitOps blocks ---

func TestUpdatePlatformAlertRule_BlocksOperatorManagedWithGitOpsPR(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	opRule := copyRuleWithLabels(upPlatformRule, managementlabels.RuleManagedByLabel, managementlabels.ManagedByOperator)
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upPlatformRuleId, opRule)
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{
			GetFunc: func(_ context.Context, namespace, name string) (*monitoringv1.PrometheusRule, bool, error) {
				return &monitoringv1.PrometheusRule{
					ObjectMeta: metav1.ObjectMeta{
						Namespace:   namespace,
						Name:        name,
						Annotations: map[string]string{"argocd.argoproj.io/tracking-id": "gitops-track"},
					},
					Spec: monitoringv1.PrometheusRuleSpec{
						Groups: []monitoringv1.RuleGroup{{Name: "grp", Rules: []monitoringv1.Rule{upOriginalPlatformRule}}},
					},
				}, true, nil
			},
		}
	}
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
				return nil, false, nil
			},
		}
	}

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, upOriginalPlatformRule)
	if err == nil || !strings.Contains(err.Error(), "managed by GitOps") {
		t.Errorf("expected GitOps block, got: %v", err)
	}
}

func TestUpdatePlatformAlertRule_BlocksGitOpsManagedARC(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	opRule := copyRuleWithLabels(upPlatformRule, managementlabels.RuleManagedByLabel, managementlabels.ManagedByOperator)
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upPlatformRuleId, opRule)
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return makePlatformPR("openshift-monitoring", "platform-rule", upOriginalPlatformRule)
	}
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, ns, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				return &osmv1.AlertRelabelConfig{
					ObjectMeta: metav1.ObjectMeta{
						Name: name, Namespace: ns,
						Annotations: map[string]string{"argocd.argoproj.io/tracking-id": "abc"},
					},
				}, true, nil
			},
		}
	}

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, upOriginalPlatformRule)
	if err == nil || !strings.Contains(err.Error(), "managed by GitOps") {
		t.Errorf("expected GitOps block (ARC), got: %v", err)
	}
}

func TestUpdatePlatformAlertRule_BlocksGitOpsManagedRule(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	gitopsRule := copyRuleWithLabels(upPlatformRule, managementlabels.RuleManagedByLabel, managementlabels.ManagedByGitOps)
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upPlatformRuleId, gitopsRule)
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return makePlatformPR("openshift-monitoring", "platform-rule", upOriginalPlatformRule)
	}
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
				return nil, false, nil
			},
		}
	}

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, upOriginalPlatformRule)
	if err == nil || !strings.Contains(err.Error(), "managed by GitOps") {
		t.Errorf("expected GitOps block (rule), got: %v", err)
	}
}

// --- Not found / wrong type ---

func TestUpdatePlatformAlertRule_NotFound(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)
	mockK8s.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
		return &testutils.MockRelabeledRulesInterface{
			GetFunc: func(_ context.Context, _ string) (monitoringv1.Rule, bool) { return monitoringv1.Rule{}, false },
		}
	}

	err := client.UpdatePlatformAlertRule(context.Background(), "nonexistent-id", upPlatformRule)
	var nf *management.NotFoundError
	if !errors.As(err, &nf) || nf.Resource != "AlertRule" {
		t.Errorf("expected NotFoundError for AlertRule, got: %v", err)
	}
}

func TestUpdatePlatformAlertRule_UserRuleReturnsError(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upUserRuleId, upUserRule)

	err := client.UpdatePlatformAlertRule(context.Background(), upUserRuleId, upUserRule)
	if err == nil || !strings.Contains(err.Error(), "only supported for platform alert rules") {
		t.Errorf("expected user workload error, got: %v", err)
	}
}

func TestUpdatePlatformAlertRule_PRNotFound(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upPlatformRuleId, upPlatformRule)
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{
			GetFunc: func(_ context.Context, _, _ string) (*monitoringv1.PrometheusRule, bool, error) {
				return nil, false, nil
			},
		}
	}

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, upPlatformRule)
	var nf *management.NotFoundError
	if !errors.As(err, &nf) || nf.Resource != "PrometheusRule" {
		t.Errorf("expected NotFoundError for PrometheusRule, got: %v", err)
	}
}

func TestUpdatePlatformAlertRule_PRGetError(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upPlatformRuleId, upPlatformRule)
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{
			GetFunc: func(_ context.Context, _, _ string) (*monitoringv1.PrometheusRule, bool, error) {
				return nil, false, errors.New("failed to get PrometheusRule")
			},
		}
	}

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, upPlatformRule)
	if err == nil || !strings.Contains(err.Error(), "failed to get PrometheusRule") {
		t.Errorf("expected PR get error, got: %v", err)
	}
}

// --- No label changes / revert ---

func setupPlatformWithARC(t *testing.T, mockK8s *testutils.MockClient, arcFn func() k8s.AlertRelabelConfigInterface) {
	t.Helper()
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upPlatformRuleId, upPlatformRule)
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return makePlatformPR("openshift-monitoring", "platform-rule", upOriginalPlatformRule)
	}
	mockK8s.AlertRelabelConfigsFunc = arcFn
}

func TestUpdatePlatformAlertRule_DeletesARCOnRevert(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	deleted := false
	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, ns, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				return &osmv1.AlertRelabelConfig{
					ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
					Spec:       osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{}},
				}, true, nil
			},
			DeleteFunc: func(_ context.Context, _, _ string) error { deleted = true; return nil },
		}
	})

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, upOriginalPlatformRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !deleted {
		t.Error("expected ARC to be deleted on revert")
	}
}

// --- Label changes / ARC creation ---

func TestUpdatePlatformAlertRule_CreatesARCForLabelChange(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	var createdARC *osmv1.AlertRelabelConfig
	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) { return nil, false, nil },
			CreateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
				createdARC = &arc
				return &arc, nil
			},
		}
	})

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels["new_label"] = "new_value"

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if createdARC == nil {
		t.Fatal("expected ARC to be created")
	}
	if createdARC.Namespace != "openshift-monitoring" {
		t.Errorf("expected ARC namespace openshift-monitoring, got %q", createdARC.Namespace)
	}
	if !strings.HasPrefix(createdARC.Name, "arc-") {
		t.Errorf("expected ARC name to start with arc-, got %q", createdARC.Name)
	}
	if len(createdARC.Spec.Configs) == 0 {
		t.Error("expected ARC to have relabel configs")
	}
}

func TestUpdatePlatformAlertRule_IdStampAndSeverityChange(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	var createdARC *osmv1.AlertRelabelConfig
	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) { return nil, false, nil },
			CreateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
				createdARC = &arc
				return &arc, nil
			},
		}
	})

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels["severity"] = "info"

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if createdARC == nil {
		t.Fatal("expected ARC to be created")
	}
	if len(createdARC.Spec.Configs) != 2 {
		t.Fatalf("expected 2 relabel configs (id-stamp + severity), got %d", len(createdARC.Spec.Configs))
	}
	cfg0 := createdARC.Spec.Configs[0]
	if string(cfg0.Action) != "Replace" || string(cfg0.TargetLabel) != "openshift_io_alert_rule_id" {
		t.Errorf("cfg0: expected id-stamp Replace, got action=%s target=%s", cfg0.Action, cfg0.TargetLabel)
	}
	if cfg0.Replacement != upPlatformRuleId {
		t.Errorf("cfg0.Replacement: expected %q, got %q", upPlatformRuleId, cfg0.Replacement)
	}
	cfg1 := createdARC.Spec.Configs[1]
	if string(cfg1.Action) != "Replace" || string(cfg1.TargetLabel) != "severity" || cfg1.Replacement != "info" {
		t.Errorf("cfg1: expected severity Replace info, got action=%s target=%s replacement=%s", cfg1.Action, cfg1.TargetLabel, cfg1.Replacement)
	}
}

func TestUpdatePlatformAlertRule_IdStampScopesStaticLabels(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	// Override PR to have extra stable labels.
	origWithExtras := copyRule(upOriginalPlatformRule)
	origWithExtras.Labels = map[string]string{"severity": "critical", "component": "kube", "team": "sre"}
	idForExtras := alertrule.GetAlertingRuleId(&origWithExtras)

	mockK8s.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
		return &testutils.MockRelabeledRulesInterface{
			GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
				if id == idForExtras {
					return monitoringv1.Rule{
						Alert: "PlatformAlert", Expr: intstr.FromString("node_down == 1"),
						Labels: map[string]string{
							k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
							k8s.PrometheusRuleLabelName:      "platform-rule",
							k8s.AlertRuleLabelId:             idForExtras,
							"severity":                       "critical",
						},
					}, true
				}
				return monitoringv1.Rule{}, false
			},
		}
	}
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{
			GetFunc: func(_ context.Context, namespace, name string) (*monitoringv1.PrometheusRule, bool, error) {
				return &monitoringv1.PrometheusRule{
					ObjectMeta: metav1.ObjectMeta{Namespace: namespace, Name: name},
					Spec: monitoringv1.PrometheusRuleSpec{
						Groups: []monitoringv1.RuleGroup{{Name: "test-group", Rules: []monitoringv1.Rule{origWithExtras}}},
					},
				}, true, nil
			},
		}
	}

	var createdARC *osmv1.AlertRelabelConfig
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) { return nil, false, nil },
			CreateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
				createdARC = &arc
				return &arc, nil
			},
		}
	}

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels = map[string]string{"severity": "info"}

	err := client.UpdatePlatformAlertRule(context.Background(), idForExtras, updatedRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if createdARC == nil || len(createdARC.Spec.Configs) != 2 {
		t.Fatalf("expected 2 ARC configs, got %d", len(createdARC.Spec.Configs))
	}

	idCfg := createdARC.Spec.Configs[0]
	if string(idCfg.Action) != "Replace" || string(idCfg.TargetLabel) != "openshift_io_alert_rule_id" {
		t.Errorf("expected id-stamp config, got action=%s target=%s", idCfg.Action, idCfg.TargetLabel)
	}
	var srcLabels []string
	for _, s := range idCfg.SourceLabels {
		srcLabels = append(srcLabels, string(s))
	}
	for _, expected := range []string{"alertname", "component", "severity", "team"} {
		found := false
		for _, sl := range srcLabels {
			if sl == expected {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("expected source label %q in id-stamp config", expected)
		}
	}
	for _, unexpected := range []string{"namespace"} {
		for _, sl := range srcLabels {
			if sl == unexpected {
				t.Errorf("unexpected source label %q in id-stamp config", unexpected)
			}
		}
	}
	if !strings.HasPrefix(idCfg.Regex, "^") || !strings.HasSuffix(idCfg.Regex, "$") {
		t.Errorf("expected anchored regex, got %q", idCfg.Regex)
	}
	if !strings.Contains(idCfg.Regex, "^PlatformAlert;kube;critical;sre$") {
		t.Errorf("expected sorted label values in regex, got %q", idCfg.Regex)
	}
}

func TestUpdatePlatformAlertRule_UpdatesExistingARC(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	expectedArcName := k8s.GetAlertRelabelConfigName("platform-rule", upPlatformRuleId)
	var updatedARC *osmv1.AlertRelabelConfig

	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		existing := &osmv1.AlertRelabelConfig{
			ObjectMeta: metav1.ObjectMeta{Name: expectedArcName, Namespace: "openshift-monitoring"},
			Spec: osmv1.AlertRelabelConfigSpec{
				Configs: []osmv1.RelabelConfig{{TargetLabel: "testing2", Replacement: "newlabel2", Action: "Replace"}},
			},
		}
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				if name == expectedArcName {
					return existing, true, nil
				}
				return nil, false, nil
			},
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { updatedARC = &arc; return nil },
		}
	})

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels["severity"] = "info"

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updatedARC == nil {
		t.Fatal("expected existing ARC to be updated")
	}
	if len(updatedARC.Spec.Configs) == 0 {
		t.Error("expected updated ARC to have configs")
	}
}

func TestUpdatePlatformAlertRule_DeletesARCWhenNoOverridesRemain(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	expectedArcName := k8s.GetAlertRelabelConfigName("platform-rule", upPlatformRuleId)
	deleted := false
	var updatedARC *osmv1.AlertRelabelConfig

	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		existing := &osmv1.AlertRelabelConfig{
			ObjectMeta: metav1.ObjectMeta{Name: expectedArcName, Namespace: "openshift-monitoring"},
			Spec: osmv1.AlertRelabelConfigSpec{
				Configs: []osmv1.RelabelConfig{{TargetLabel: "testing2", Replacement: "newlabel2", Action: "Replace"}},
			},
		}
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				if name == expectedArcName {
					return existing, true, nil
				}
				return nil, false, nil
			},
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { updatedARC = &arc; return nil },
			DeleteFunc: func(_ context.Context, _, _ string) error { deleted = true; return nil },
		}
	})

	// Drop testing2 (explicit delete); keep severity unchanged (no override needed)
	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels = map[string]string{"severity": "critical", "testing2": ""}

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updatedARC != nil {
		t.Error("expected ARC to be deleted, not updated")
	}
	if !deleted {
		t.Error("expected ARC to be deleted when no overrides remain")
	}
}

// --- Validation ---

func TestUpdatePlatformAlertRule_RejectDropSeverity(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)
	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{}
	})

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels = map[string]string{"severity": ""}

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	if err == nil || !strings.Contains(err.Error(), `label "severity" cannot be dropped`) {
		t.Errorf("expected severity drop error, got: %v", err)
	}
}

func TestUpdatePlatformAlertRule_IgnoresProtectedLabels(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	var createdARC *osmv1.AlertRelabelConfig
	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) { return nil, false, nil },
			CreateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
				createdARC = &arc
				return &arc, nil
			},
		}
	})

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels["openshift_io_alert_rule_id"] = "fake"
	updatedRule.Labels[k8s.AlertRuleDroppedLabel] = k8s.AlertRuleDroppedValue

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if createdARC != nil {
		for _, cfg := range createdARC.Spec.Configs {
			if string(cfg.TargetLabel) == "openshift_io_alert_rule_id" && cfg.Replacement == "fake" {
				t.Error("protected label openshift_io_alert_rule_id must not be overridden by the request")
			}
			if string(cfg.TargetLabel) == k8s.AlertRuleDroppedLabel {
				t.Errorf("unexpected relabel config targeting %q", cfg.TargetLabel)
			}
		}
	}
}

func TestUpdatePlatformAlertRule_IgnoresAlertNameChange(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	var createdARC *osmv1.AlertRelabelConfig
	setupPlatformWithARC(t, mockK8s, func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
				return nil, false, nil
			},
			CreateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
				createdARC = &arc
				return &arc, nil
			},
		}
	})

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels[managementlabels.AlertNameLabel] = "NewName"
	updatedRule.Labels["new_label"] = "new_value"

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if createdARC != nil {
		for _, cfg := range createdARC.Spec.Configs {
			if string(cfg.TargetLabel) == managementlabels.AlertNameLabel {
				t.Errorf("protected label %q must not be overridden by the request", managementlabels.AlertNameLabel)
			}
		}
	}
}

// ============================================================
// Drop/Restore Platform Alert Rule tests
// ============================================================

var (
	drOriginalPlatformRule = monitoringv1.Rule{
		Alert: "PlatformAlertDrop",
		Expr:  intstr.FromString("up == 0"),
		Labels: map[string]string{
			"severity": "warning",
			"team":     "sre",
		},
	}
	drOriginalPlatformRuleId = alertrule.GetAlertingRuleId(&drOriginalPlatformRule)

	drPlatformRule = monitoringv1.Rule{
		Alert: "PlatformAlertDrop",
		Expr:  intstr.FromString("up == 0"),
		Labels: map[string]string{
			"severity":                       "warning",
			"team":                           "sre",
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      "platform-rule-drop",
			k8s.AlertRuleLabelId:             drOriginalPlatformRuleId,
		},
	}
	drPlatformRuleId = alertrule.GetAlertingRuleId(&drPlatformRule)
)

func newDropRestoreClient(t *testing.T) (management.Client, *testutils.MockClient) {
	t.Helper()
	mockK8s := &testutils.MockClient{}
	mockK8s.NamespaceFunc = func() k8s.NamespaceInterface {
		return &testutils.MockNamespaceInterface{
			IsClusterMonitoringNamespaceFunc: func(name string) bool { return name == "openshift-monitoring" },
		}
	}
	mockK8s.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
		return &testutils.MockRelabeledRulesInterface{
			GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
				if id == drPlatformRuleId {
					return drPlatformRule, true
				}
				return monitoringv1.Rule{}, false
			},
		}
	}
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return makePlatformPR("openshift-monitoring", "platform-rule-drop", drOriginalPlatformRule)
	}
	return management.New(context.Background(), mockK8s), mockK8s
}

func TestDropAlertRule_CreatesARCWithIdStampAndDrop(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)

	var result *osmv1.AlertRelabelConfig
	existing := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{Name: "arc-platform-rule-drop-xxxx", Namespace: "openshift-monitoring"},
		Spec: osmv1.AlertRelabelConfigSpec{
			Configs: []osmv1.RelabelConfig{{TargetLabel: "component", Replacement: "kube-apiserver", Action: "Replace"}},
		},
	}

	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, ns, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				if ns == "openshift-monitoring" && strings.HasPrefix(name, "arc-") {
					return existing, true, nil
				}
				return nil, false, nil
			},
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { result = &arc; return nil },
			CreateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
				result = &arc
				return &arc, nil
			},
		}
	}

	err := client.DropAlertRule(context.Background(), drPlatformRuleId)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result == nil {
		t.Fatal("expected ARC to be created/updated")
	}
	if result.Namespace != "openshift-monitoring" || !strings.HasPrefix(result.Name, "arc-") {
		t.Errorf("unexpected ARC name/namespace: %s/%s", result.Namespace, result.Name)
	}

	var hasPriorReplace, hasIdStamp, hasDrop bool
	for _, rc := range result.Spec.Configs {
		switch string(rc.Action) {
		case "Replace":
			if string(rc.TargetLabel) == "component" && rc.Replacement == "kube-apiserver" {
				hasPriorReplace = true
			}
			if string(rc.TargetLabel) == "openshift_io_alert_rule_id" && rc.Replacement == drPlatformRuleId {
				hasIdStamp = true
			}
		case "Drop":
			if len(rc.SourceLabels) == 1 && string(rc.SourceLabels[0]) == "openshift_io_alert_rule_id" && rc.Regex == drPlatformRuleId {
				hasDrop = true
			}
		}
	}
	if !hasPriorReplace {
		t.Error("expected prior Replace config to be preserved")
	}
	if !hasIdStamp {
		t.Error("expected id-stamp Replace config")
	}
	if !hasDrop {
		t.Error("expected Drop config")
	}
}

func TestDropAlertRule_SameNameAcrossPlatformCRs(t *testing.T) {
	for _, peerTeam := range []string{"network", "storage"} {
		t.Run(peerTeam, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			target := drOriginalPlatformRule.DeepCopy()
			target.Labels = nil
			id := alertrule.GetAlertingRuleId(target)
			pr := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
				Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}
			peer := pr.DeepCopy()
			peer.Name = "other-rule"
			peer.Spec.Groups[0].Labels["team"] = peerTeam
			peer.Spec.Groups[0].Rules[0].Expr = intstr.FromString("up == 1")
			peerID := alertrule.GetAlertingRuleId(&peer.Spec.Groups[0].Rules[0])
			peerCached := monitoringv1.Rule{
				Alert: target.Alert,
				Labels: map[string]string{
					managementlabels.AlertNameLabel:  target.Alert,
					"team":                           peerTeam,
					k8s.PrometheusRuleLabelNamespace: peer.Namespace,
					k8s.PrometheusRuleLabelName:      peer.Name,
					k8s.AlertRuleLabelId:             peerID,
				},
			}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							return peerCached, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
					pr.Namespace + "/" + pr.Name: pr, peer.Namespace + "/" + peer.Name: peer,
				}}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }
			err := client.DropAlertRule(t.Context(), id)
			if peerTeam == "storage" {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Empty(t, arcs.AlertRelabelConfigs)
				return
			}
			require.NoError(t, err)
			require.Len(t, arcs.AlertRelabelConfigs, 1)
			var configs []*relabel.Config
			for _, arc := range arcs.AlertRelabelConfigs {
				for _, rc := range arc.Spec.Configs {
					cfg := relabel.DefaultRelabelConfig
					cfg.NameValidationScheme = model.UTF8Validation
					cfg.Action = relabel.Action(strings.ToLower(string(rc.Action)))
					cfg.Regex = relabel.MustNewRegexp(rc.Regex)
					cfg.Replacement, cfg.TargetLabel = rc.Replacement, string(rc.TargetLabel)
					for _, source := range rc.SourceLabels {
						cfg.SourceLabels = append(cfg.SourceLabels, model.LabelName(source))
					}
					configs = append(configs, &cfg)
				}
			}
			rule := func(team string) *k8s.AlertingRule {
				lbl := map[string]string{"alertname": target.Alert, "team": team}
				return &k8s.AlertingRule{Name: target.Alert, Labels: lbl, Alerts: []k8s.PrometheusRuleAlert{{State: "firing", Labels: lbl}}}
			}
			f := grFixture{relabelConfig: configs, groups: []k8s.PrometheusRuleGroup{{Rules: []k8s.Rule{rule("storage"), rule(peerTeam)}}}}
			groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			dropped, retained := groups[0].Rules[0].(*k8s.AlertingRule), groups[0].Rules[1].(*k8s.AlertingRule)
			require.False(t, dropped.AlertingRuleEnabled)
			require.Empty(t, dropped.Alerts)
			require.True(t, retained.AlertingRuleEnabled)
			require.Len(t, retained.Alerts, 1)
			require.Equal(t, "firing", retained.Alerts[0].State)
		})
	}
}

// TestDropAlertRule_PeerCacheEntryAmbiguity covers peers whose relabeled-rule
// cache entry cannot be tied to the peer itself. The cache keeps one entry
// per computed ID and the ID excludes group labels, so the entry for a
// peer's ID may describe a same-ID clone in the same or another
// PrometheusRule, or a stale CR. The peer's post-relabel labels are then
// unverifiable, and the drop must be refused rather than trusting the
// wrong entry in the distinctness check.
func TestDropAlertRule_PeerCacheEntryAmbiguity(t *testing.T) {
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	targetPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}

	peerRule := monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")}
	peerID := alertrule.GetAlertingRuleId(&peerRule)
	// Differs from peerRule only by group labels, so it shares the ID.
	cloneRule := monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")}
	require.Equal(t, peerID, alertrule.GetAlertingRuleId(&cloneRule))

	networkGroup := monitoringv1.RuleGroup{Name: "network", Labels: map[string]string{"team": "network"}, Rules: []monitoringv1.Rule{peerRule}}
	databaseGroup := monitoringv1.RuleGroup{Name: "database", Labels: map[string]string{"team": "database"}, Rules: []monitoringv1.Rule{cloneRule}}
	peerPR := func(groups ...monitoringv1.RuleGroup) *monitoringv1.PrometheusRule {
		return &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
			Spec: monitoringv1.PrometheusRuleSpec{Groups: groups}}
	}
	clonePR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "clone-rule"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{databaseGroup}}}

	cached := func(team, name string) monitoringv1.Rule {
		return monitoringv1.Rule{Alert: target.Alert, Labels: map[string]string{
			managementlabels.AlertNameLabel:  target.Alert,
			"team":                           team,
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      name,
			k8s.AlertRuleLabelId:             peerID,
		}}
	}

	for name, tc := range map[string]struct {
		peers []*monitoringv1.PrometheusRule
		entry monitoringv1.Rule
	}{
		"clone in another PrometheusRule":  {peers: []*monitoringv1.PrometheusRule{peerPR(networkGroup), clonePR}, entry: cached("database", "clone-rule")},
		"clone in the same PrometheusRule": {peers: []*monitoringv1.PrometheusRule{peerPR(networkGroup, databaseGroup)}, entry: cached("database", "peer-rule")},
		"stale entry from a deleted CR":    {peers: []*monitoringv1.PrometheusRule{peerPR(networkGroup)}, entry: cached("network", "gone-rule")},
	} {
		t.Run(name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			rules := map[string]*monitoringv1.PrometheusRule{targetPR.Namespace + "/" + targetPR.Name: targetPR}
			for _, peer := range tc.peers {
				rules[peer.Namespace+"/"+peer.Name] = peer
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: rules}
			}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							return tc.entry, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			require.ErrorAs(t, err, new(*management.ConflictError))
			require.Empty(t, arcs.AlertRelabelConfigs)
		})
	}
}

// TestDropAlertRule_ForeignStampOnPeer covers AlertRelabelConfigs other than
// the target's own that stamp the target's ID onto a peer's alerts: an
// orphan left by a rule that moved PrometheusRules, or a GitOps-managed
// config. The peer passes every distinctness check and the cache cannot
// reveal the overlap (collectAlerts overwrites each rule's ID label with
// its computed ID), so only the direct simulation of the foreign stamp
// catches it.
func TestDropAlertRule_ForeignStampOnPeer(t *testing.T) {
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	targetPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}

	peerRule := monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")}
	peerID := alertrule.GetAlertingRuleId(&peerRule)
	peerPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "network", Labels: map[string]string{"team": "network"}, Rules: []monitoringv1.Rule{peerRule}}}}}

	peerEntry := monitoringv1.Rule{Alert: target.Alert, Labels: map[string]string{
		managementlabels.AlertNameLabel:  target.Alert,
		"team":                           "network",
		k8s.PrometheusRuleLabelNamespace: peerPR.Namespace,
		k8s.PrometheusRuleLabelName:      peerPR.Name,
		k8s.AlertRuleLabelId:             peerID,
	}}

	// A broad stamp for the target's ID, as the pre-rewrite code generated
	// from the alert name alone.
	broadStamp := func(regex string) osmv1.RelabelConfig {
		return osmv1.RelabelConfig{
			SourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel},
			Regex:        regex,
			TargetLabel:  k8s.AlertRuleLabelId,
			Replacement:  id,
			Action:       "Replace",
		}
	}

	for name, tc := range map[string]struct {
		arcName      string
		regex        string
		wantConflict bool
	}{
		"foreign stamp matches the peer":               {arcName: "arc-orphan-legacy", regex: "^" + target.Alert + "$", wantConflict: true},
		"stamp in the target's own AlertRelabelConfig": {arcName: k8s.GetAlertRelabelConfigName(targetPR.Name, id), regex: "^" + target.Alert + "$"},
		"foreign stamp matches no rule":                {arcName: "arc-orphan-legacy", regex: "^NoAlertCalledThis$"},
	} {
		t.Run(name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			rules := map[string]*monitoringv1.PrometheusRule{
				targetPR.Namespace + "/" + targetPR.Name: targetPR,
				peerPR.Namespace + "/" + peerPR.Name:     peerPR,
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: rules}
			}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							return peerEntry, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
				"openshift-monitoring/" + tc.arcName: {ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: tc.arcName},
					Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{broadStamp(tc.regex)}}},
			}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			if tc.wantConflict {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Contains(t, err.Error(), "arc-orphan-legacy")
				require.Len(t, arcs.AlertRelabelConfigs, 1)
				return
			}
			require.NoError(t, err)
			targetARC, ok := arcs.AlertRelabelConfigs["openshift-monitoring/"+k8s.GetAlertRelabelConfigName(targetPR.Name, id)]
			require.True(t, ok)
			require.Len(t, targetARC.Spec.Configs, 2)
			require.Equal(t, "Drop", targetARC.Spec.Configs[1].Action)
			// The broad stamp must not survive in any written config.
			for _, cfg := range targetARC.Spec.Configs {
				require.NotEqual(t, tc.regex, cfg.Regex)
			}
		})
	}
}

// TestDropAlertRule_ForeignStampUnresolvable covers a foreign stamp whose
// source labels cannot be resolved from the peer's rule labels: a label set
// by the rule expression exists only on firing alerts, and a templated label
// value is unknown to the plugin, so the stamp may match a peer the
// simulation cannot show. The drop must be refused rather than kept on the
// hope the stamp never matches. A stamp whose source labels are all
// resolvable stays allowed when it simply does not match.
func TestDropAlertRule_ForeignStampUnresolvable(t *testing.T) {
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	targetPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}

	for name, tc := range map[string]struct {
		peerRule     monitoringv1.Rule
		sourceLabels []osmv1.LabelName
		regex        string
		wantConflict bool
	}{
		"expression label missing from rule labels": {
			peerRule:     monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")},
			sourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel, "pod"},
			regex:        "^" + target.Alert + ";prod$",
			wantConflict: true,
		},
		"templated label value": {
			peerRule:     monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1"), Labels: map[string]string{"instance": "{{ $labels.instance }}"}},
			sourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel, "instance"},
			regex:        "^" + target.Alert + ";prod$",
			wantConflict: true,
		},
		"resolvable labels that do not match stay allowed": {
			peerRule:     monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")},
			sourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel, "team"},
			regex:        "^" + target.Alert + ";storage$",
		},
	} {
		t.Run(name, func(t *testing.T) {
			peerID := alertrule.GetAlertingRuleId(&tc.peerRule)
			peerPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
				Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "network", Labels: map[string]string{"team": "network"}, Rules: []monitoringv1.Rule{tc.peerRule}}}}}
			peerEntry := monitoringv1.Rule{Alert: target.Alert, Labels: map[string]string{
				managementlabels.AlertNameLabel:  target.Alert,
				"team":                           "network",
				k8s.PrometheusRuleLabelNamespace: peerPR.Namespace,
				k8s.PrometheusRuleLabelName:      peerPR.Name,
				k8s.AlertRuleLabelId:             peerID,
			}}

			client, mock := newDropRestoreClient(t)
			rules := map[string]*monitoringv1.PrometheusRule{
				targetPR.Namespace + "/" + targetPR.Name: targetPR,
				peerPR.Namespace + "/" + peerPR.Name:     peerPR,
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: rules}
			}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							return peerEntry, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
				"openshift-monitoring/arc-orphan-legacy": {ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-orphan-legacy"},
					Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
						SourceLabels: tc.sourceLabels,
						Regex:        tc.regex,
						TargetLabel:  k8s.AlertRuleLabelId,
						Replacement:  id,
						Action:       "Replace",
					}}}},
			}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			if tc.wantConflict {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Contains(t, err.Error(), "arc-orphan-legacy")
				require.Contains(t, err.Error(), "conditions its ID stamp on labels that rule labels cannot resolve")
				require.Len(t, arcs.AlertRelabelConfigs, 1)
				return
			}
			require.NoError(t, err)
		})
	}
}

// TestDropAlertRule_ForeignStampAfterPeerTransform covers a foreign stamp
// that does not match the peer's pre-relabel labels but starts matching
// once another config transforms them mid-pipeline: the peer's own
// ID-scoped override rewrites the team label, or a transform that lives
// outside the AlertRelabelConfigs this check can list. The drop must be
// refused in both cases: its Drop action would suppress the peer's alerts.
func TestDropAlertRule_ForeignStampAfterPeerTransform(t *testing.T) {
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	targetPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}

	peerRule := monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")}
	peerID := alertrule.GetAlertingRuleId(&peerRule)
	peerPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "network", Labels: map[string]string{"team": "network"}, Rules: []monitoringv1.Rule{peerRule}}}}}

	// The peer's own configs: stamp its ID, then an ID-scoped override that
	// rewrites the distinguishing team label.
	peerStamp := osmv1.RelabelConfig{
		SourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel, "team"},
		Regex:        "^" + target.Alert + ";network$",
		TargetLabel:  k8s.AlertRuleLabelId,
		Replacement:  peerID,
		Action:       "Replace",
	}
	peerOverride := osmv1.RelabelConfig{
		SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId},
		Regex:        "^" + peerID + "$",
		TargetLabel:  "team",
		Replacement:  "routing",
		Action:       "Replace",
	}
	// A foreign stamp for the target's ID that matches the peer only after
	// its team label was rewritten to routing.
	foreignStamp := osmv1.RelabelConfig{
		SourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel, "team"},
		Regex:        "^" + target.Alert + ";routing$",
		TargetLabel:  k8s.AlertRuleLabelId,
		Replacement:  id,
		Action:       "Replace",
	}

	for name, tc := range map[string]struct {
		peerARC    *osmv1.AlertRelabelConfig
		foreignARC string
		// Cached team label of the peer: network is the pre-relabel state,
		// routing simulates a transform from a config outside the ARCs.
		cachedTeam   string
		wantConflict bool
	}{
		"peer override transforms labels before the foreign stamp": {
			// The walk order is namespace/name, so the peer's configs run
			// before the foreign stamp, which also precedes the Drop.
			peerARC: &osmv1.AlertRelabelConfig{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-a-peer-rule"},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{peerStamp, peerOverride}}},
			foreignARC:   "arc-b-orphan-legacy",
			cachedTeam:   "network",
			wantConflict: true,
		},
		"foreign stamp runs after the prospective drop": {
			peerARC: &osmv1.AlertRelabelConfig{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-a-peer-rule"},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{peerStamp, peerOverride}}},
			foreignARC: "arc-z-orphan-legacy",
			cachedTeam: "network",
		},
		"transform only visible in the cached post-relabel labels": {
			foreignARC: "arc-b-orphan-legacy",
			cachedTeam: "routing",
		},
		"peer stays distinct": {
			foreignARC: "arc-b-orphan-legacy",
			peerARC:    nil,
			cachedTeam: "network",
		},
	} {
		t.Run(name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			rules := map[string]*monitoringv1.PrometheusRule{
				targetPR.Namespace + "/" + targetPR.Name: targetPR,
				peerPR.Namespace + "/" + peerPR.Name:     peerPR,
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: rules}
			}
			peerEntry := monitoringv1.Rule{Alert: target.Alert, Labels: map[string]string{
				managementlabels.AlertNameLabel:  target.Alert,
				"team":                           tc.cachedTeam,
				k8s.PrometheusRuleLabelNamespace: peerPR.Namespace,
				k8s.PrometheusRuleLabelName:      peerPR.Name,
				k8s.AlertRuleLabelId:             peerID,
			}}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							return peerEntry, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
				"openshift-monitoring/" + tc.foreignARC: {ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: tc.foreignARC},
					Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{foreignStamp}}},
			}}
			if tc.peerARC != nil {
				arcs.AlertRelabelConfigs["openshift-monitoring/"+tc.peerARC.Name] = tc.peerARC
			}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			if tc.wantConflict {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Contains(t, err.Error(), tc.foreignARC)
				wantARCs := 1
				if tc.peerARC != nil {
					wantARCs++
				}
				require.Len(t, arcs.AlertRelabelConfigs, wantARCs)
				return
			}
			require.NoError(t, err)
			targetARC, ok := arcs.AlertRelabelConfigs["openshift-monitoring/"+k8s.GetAlertRelabelConfigName(targetPR.Name, id)]
			require.True(t, ok)
			require.Len(t, targetARC.Spec.Configs, 2)
			require.Equal(t, "Drop", targetARC.Spec.Configs[1].Action)
		})
	}
}

// TestDropAlertRule_EditKeepsGroupLabelScopedStamp covers a distinguishing
// label that lives on the rule group, not the rule. The initial drop stamps
// with the effective (group-merged) labels; a later label edit must rebuild
// the stamp from the same source, or a same-alertname peer from another CR
// would be stamped with the target's ID and dropped too.
func TestDropAlertRule_EditKeepsGroupLabelScopedStamp(t *testing.T) {
	client, mock := newDropRestoreClient(t)
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	pr := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}
	peer := pr.DeepCopy()
	peer.Name = "other-rule"
	peer.Spec.Groups[0].Labels["team"] = "network"
	peer.Spec.Groups[0].Rules[0].Expr = intstr.FromString("up == 1")
	peerID := alertrule.GetAlertingRuleId(&peer.Spec.Groups[0].Rules[0])
	cachedTarget := monitoringv1.Rule{
		Alert: target.Alert,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  target.Alert,
			"team":                           "storage",
			k8s.PrometheusRuleLabelNamespace: pr.Namespace,
			k8s.PrometheusRuleLabelName:      pr.Name,
			k8s.AlertRuleLabelId:             id,
		},
	}
	peerCached := monitoringv1.Rule{
		Alert: target.Alert,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  target.Alert,
			"team":                           "network",
			k8s.PrometheusRuleLabelNamespace: peer.Namespace,
			k8s.PrometheusRuleLabelName:      peer.Name,
			k8s.AlertRuleLabelId:             peerID,
		},
	}
	mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
		return &testutils.MockRelabeledRulesInterface{
			GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
				switch got {
				case id:
					return cachedTarget, true
				case peerID:
					return peerCached, true
				}
				return monitoringv1.Rule{}, false
			},
		}
	}
	mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
			pr.Namespace + "/" + pr.Name: pr, peer.Namespace + "/" + peer.Name: peer,
		}}
	}
	arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
	mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

	require.NoError(t, client.DropAlertRule(t.Context(), id))

	updated := drOriginalPlatformRule.DeepCopy()
	updated.Labels = map[string]string{"severity": "info"}
	require.NoError(t, client.UpdatePlatformAlertRule(t.Context(), id, *updated))

	var configs []*relabel.Config
	for _, arc := range arcs.AlertRelabelConfigs {
		for _, rc := range arc.Spec.Configs {
			cfg := relabel.DefaultRelabelConfig
			cfg.NameValidationScheme = model.UTF8Validation
			cfg.Action = relabel.Action(strings.ToLower(string(rc.Action)))
			cfg.Regex = relabel.MustNewRegexp(rc.Regex)
			cfg.Replacement, cfg.TargetLabel = rc.Replacement, string(rc.TargetLabel)
			for _, source := range rc.SourceLabels {
				cfg.SourceLabels = append(cfg.SourceLabels, model.LabelName(source))
			}
			configs = append(configs, &cfg)
		}
	}
	var stamp, severity *relabel.Config
	for _, cfg := range configs {
		switch {
		case cfg.Action == relabel.Replace && cfg.TargetLabel == k8s.AlertRuleLabelId:
			stamp = cfg
		case cfg.Action == relabel.Replace && cfg.TargetLabel == "severity":
			severity = cfg
		}
	}
	require.NotNil(t, stamp, "expected id stamp after edit")
	require.Equal(t, model.LabelNames{"alertname", "team"}, stamp.SourceLabels)
	require.Equal(t, `^`+target.Alert+`;storage$`, stamp.Regex.String(), "stamp must stay scoped to the group label")
	require.NotNil(t, severity, "expected severity override")
	require.Equal(t, "info", severity.Replacement)

	// The peer keeps firing: the rebuilt stamp must not have widened to it.
	rule := func(team string) *k8s.AlertingRule {
		lbl := map[string]string{"alertname": target.Alert, "team": team}
		return &k8s.AlertingRule{Name: target.Alert, Labels: lbl, Alerts: []k8s.PrometheusRuleAlert{{State: "firing", Labels: lbl}}}
	}
	f := grFixture{relabelConfig: configs, groups: []k8s.PrometheusRuleGroup{{Rules: []k8s.Rule{rule("storage"), rule("network")}}}}
	groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	dropped, retained := groups[0].Rules[0].(*k8s.AlertingRule), groups[0].Rules[1].(*k8s.AlertingRule)
	require.False(t, dropped.AlertingRuleEnabled)
	require.Empty(t, dropped.Alerts)
	require.True(t, retained.AlertingRuleEnabled)
	require.Len(t, retained.Alerts, 1)
}

// TestDropAlertRule_PeerEqualizedByOwnOverride covers a peer whose earlier
// AlertRelabelConfig override rewrote its distinguishing label to the target's
// value in the merged secret. The stamp must refuse to drop in that case,
// while an override that keeps the label distinct stays safe.
func TestDropAlertRule_PeerEqualizedByOwnOverride(t *testing.T) {
	for _, tc := range []struct {
		name        string
		cachedTeam  string
		peerMissing bool
		wantErr     bool
	}{
		{name: "peer override equalizes team", cachedTeam: "storage", wantErr: true},
		{name: "peer override keeps team distinct", cachedTeam: "network"},
		{name: "peer missing from relabeled cache", peerMissing: true, wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			target := drOriginalPlatformRule.DeepCopy()
			target.Labels = nil
			id := alertrule.GetAlertingRuleId(target)
			pr := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
				Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}
			peer := pr.DeepCopy()
			peer.Name = "other-rule"
			peer.Spec.Groups[0].Labels["team"] = "network"
			peer.Spec.Groups[0].Rules[0].Expr = intstr.FromString("up == 1")
			peerID := alertrule.GetAlertingRuleId(&peer.Spec.Groups[0].Rules[0])
			peerCached := monitoringv1.Rule{
				Alert: target.Alert,
				Labels: map[string]string{
					managementlabels.AlertNameLabel:  target.Alert,
					"team":                           tc.cachedTeam,
					k8s.PrometheusRuleLabelNamespace: peer.Namespace,
					k8s.PrometheusRuleLabelName:      peer.Name,
					k8s.AlertRuleLabelId:             peerID,
				},
			}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							if tc.peerMissing {
								return monitoringv1.Rule{}, false
							}
							return peerCached, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
					pr.Namespace + "/" + pr.Name: pr, peer.Namespace + "/" + peer.Name: peer,
				}}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			if tc.wantErr {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Empty(t, arcs.AlertRelabelConfigs)
				return
			}
			require.NoError(t, err)
			require.Len(t, arcs.AlertRelabelConfigs, 1)
		})
	}
}

// TestDropAlertRule_PeerEqualizedByForeignEarlyConfig covers a peer whose
// labels are equalized with the target's by an AlertRelabelConfig that sorts
// before the target's own, while the peer's final cached labels stay
// distinct. The stamp runs after the early configs in the merged pipeline,
// so the drop must be refused based on the labels at the stamp's position.
func TestDropAlertRule_PeerEqualizedByForeignEarlyConfig(t *testing.T) {
	for _, tc := range []struct {
		name        string
		replacement string
		wantErr     bool
	}{
		{name: "early config equalizes team", replacement: "storage", wantErr: true},
		{name: "early config keeps team distinct", replacement: "compute"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			target := drOriginalPlatformRule.DeepCopy()
			target.Labels = nil
			id := alertrule.GetAlertingRuleId(target)
			pr := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
				Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}
			peer := pr.DeepCopy()
			peer.Name = "other-rule"
			peer.Spec.Groups[0].Labels["team"] = "network"
			peer.Spec.Groups[0].Rules[0].Expr = intstr.FromString("up == 1")
			peerID := alertrule.GetAlertingRuleId(&peer.Spec.Groups[0].Rules[0])
			// The cached post-relabel labels stay distinct from the target's,
			// so only the walk to the stamp's position can catch the
			// equalizing early config.
			peerCached := monitoringv1.Rule{
				Alert: target.Alert,
				Labels: map[string]string{
					managementlabels.AlertNameLabel:  target.Alert,
					"team":                           "database",
					k8s.PrometheusRuleLabelNamespace: peer.Namespace,
					k8s.PrometheusRuleLabelName:      peer.Name,
					k8s.AlertRuleLabelId:             peerID,
				},
			}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							return peerCached, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
					pr.Namespace + "/" + pr.Name: pr, peer.Namespace + "/" + peer.Name: peer,
				}}
			}
			// arc-aaa-early sorts before the target's arc-platform-rule-drop-*,
			// so its config runs before the stamp in the merged pipeline.
			earlyARC := &osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-aaa-early"},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
					SourceLabels: []osmv1.LabelName{"team"},
					Regex:        "network",
					TargetLabel:  "team",
					Replacement:  tc.replacement,
					Action:       "Replace",
				}}},
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
				earlyARC.Namespace + "/" + earlyARC.Name: earlyARC,
			}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			if tc.wantErr {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Len(t, arcs.AlertRelabelConfigs, 1)
				return
			}
			require.NoError(t, err)
			require.Len(t, arcs.AlertRelabelConfigs, 2)
		})
	}
}

func TestDropAlertRule_Idempotent(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)

	var stored *osmv1.AlertRelabelConfig
	var last *osmv1.AlertRelabelConfig
	updates := 0

	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
				if stored == nil {
					return nil, false, nil
				}
				return stored, true, nil
			},
			CreateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error) {
				stored = &arc
				last = &arc
				return &arc, nil
			},
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error {
				updates++
				stored = &arc
				last = &arc
				return nil
			},
		}
	}

	if err := client.DropAlertRule(context.Background(), drPlatformRuleId); err != nil {
		t.Fatalf("first drop: %v", err)
	}
	cfgCount := len(last.Spec.Configs)
	stored.Annotations[managementlabels.ARCAnnotationDropRemovedReasonKey] = "previous safety check"
	before := stored

	if err := client.DropAlertRule(context.Background(), drPlatformRuleId); err != nil {
		t.Fatalf("second drop: %v", err)
	}
	if len(last.Spec.Configs) != cfgCount {
		t.Errorf("expected same config count after second drop: got %d, want %d", len(last.Spec.Configs), cfgCount)
	}
	require.NotContains(t, stored.Annotations, managementlabels.ARCAnnotationDropRemovedReasonKey)
	require.Contains(t, before.Annotations, managementlabels.ARCAnnotationDropRemovedReasonKey)
	require.Equal(t, 1, updates)
	require.NoError(t, client.DropAlertRule(context.Background(), drPlatformRuleId))
	require.Equal(t, 1, updates, "an unchanged drop without a reason must not write again")
}

func TestRestoreAlertRule_DeletesARCWhenOnlyDropRemains(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)
	deleted := false

	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		onlyDrop := &osmv1.AlertRelabelConfig{
			ObjectMeta: metav1.ObjectMeta{Name: "arc-to-delete", Namespace: "openshift-monitoring", UID: "observed-uid", ResourceVersion: "42"},
			Spec: osmv1.AlertRelabelConfigSpec{
				Configs: []osmv1.RelabelConfig{
					{SourceLabels: []osmv1.LabelName{"openshift_io_alert_rule_id"}, Regex: drPlatformRuleId, Action: "Drop"},
				},
			},
		}
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
				return onlyDrop, true, nil
			},
			DeleteWithOptionsFunc: func(_ context.Context, _, _ string, opts metav1.DeleteOptions) error {
				require.NotNil(t, opts.Preconditions)
				require.NotNil(t, opts.Preconditions.UID)
				require.NotNil(t, opts.Preconditions.ResourceVersion)
				require.EqualValues(t, "observed-uid", *opts.Preconditions.UID)
				require.Equal(t, "42", *opts.Preconditions.ResourceVersion)
				deleted = true
				return nil
			},
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { return errors.New("should not update") },
		}
	}

	if err := client.RestoreAlertRule(context.Background(), drPlatformRuleId); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !deleted {
		t.Error("expected ARC to be deleted")
	}
}

func TestRestoreAlertRule_KeepsOtherConfigsRemovesDropOnly(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)
	deleted := false
	var updated *osmv1.AlertRelabelConfig

	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		withOthers := &osmv1.AlertRelabelConfig{
			ObjectMeta: metav1.ObjectMeta{Name: "arc-keep", Namespace: "openshift-monitoring"},
			Spec: osmv1.AlertRelabelConfigSpec{
				Configs: []osmv1.RelabelConfig{
					{TargetLabel: "component", Replacement: "kube-apiserver", Action: "Replace"},
					{SourceLabels: []osmv1.LabelName{"openshift_io_alert_rule_id"}, Regex: drPlatformRuleId, Action: "Drop"},
				},
			},
		}
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
				return withOthers, true, nil
			},
			DeleteFunc: func(_ context.Context, _, _ string) error { deleted = true; return nil },
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { updated = &arc; return nil },
		}
	}

	if err := client.RestoreAlertRule(context.Background(), drPlatformRuleId); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if deleted {
		t.Error("expected ARC to be updated, not deleted")
	}
	if updated == nil {
		t.Fatal("expected ARC to be updated")
	}
	for _, rc := range updated.Spec.Configs {
		if string(rc.Action) == "Drop" {
			t.Error("Drop config should have been removed")
		}
	}
	found := false
	for _, rc := range updated.Spec.Configs {
		if string(rc.Action) == "Replace" && string(rc.TargetLabel) == "component" && rc.Replacement == "kube-apiserver" {
			found = true
		}
	}
	if !found {
		t.Error("expected Replace config for component to be preserved")
	}
}

func TestRestoreAlertRule_DeletesARCWhenOnlyStampAndDropRemain(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)
	deleted := false
	var updated *osmv1.AlertRelabelConfig

	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		stampAndDrop := &osmv1.AlertRelabelConfig{
			ObjectMeta: metav1.ObjectMeta{Name: "arc-stamp-drop", Namespace: "openshift-monitoring"},
			Spec: osmv1.AlertRelabelConfigSpec{
				Configs: []osmv1.RelabelConfig{
					{
						SourceLabels: []osmv1.LabelName{"alertname", "severity", "team"},
						Regex:        "^PlatformAlertDrop;warning;sre$",
						TargetLabel:  "openshift_io_alert_rule_id",
						Replacement:  drPlatformRuleId,
						Action:       "Replace",
					},
					{SourceLabels: []osmv1.LabelName{"openshift_io_alert_rule_id"}, Regex: drPlatformRuleId, Action: "Drop"},
				},
			},
		}
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, _ string) (*osmv1.AlertRelabelConfig, bool, error) {
				return stampAndDrop, true, nil
			},
			DeleteFunc: func(_ context.Context, _, _ string) error { deleted = true; return nil },
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { updated = &arc; return nil },
		}
	}

	if err := client.RestoreAlertRule(context.Background(), drPlatformRuleId); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !deleted {
		t.Error("expected ARC to be deleted when only stamp remains after removing Drop")
	}
	if updated != nil {
		t.Error("ARC should not be updated when deleted")
	}
}

// The ARC's canonical name embeds the current PrometheusRule name; when the
// rule moved PrometheusRules after the ARC was written, the canonical Get
// misses and restore must fall back to the annotation scan instead of
// reporting success without doing anything.
func TestRestoreAlertRule_FindsSuppressingARC(t *testing.T) {
	for _, tc := range []struct {
		name          string
		canonical     bool
		canonicalDrop bool
		orphanStale   bool
	}{
		{name: "canonical ARC absent"},
		{name: "canonical ARC contains only overrides", canonical: true},
		{name: "two suppressing ARCs conflict", canonical: true, canonicalDrop: true},
		{name: "stale informer entry does not hide live canonical ARC", canonical: true, canonicalDrop: true, orphanStale: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client, mockK8s := newDropRestoreClient(t)
			var deleted string

			orphan := &osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{
					Name:      "arc-old-pr-name-abcde",
					Namespace: "openshift-monitoring",
					Annotations: map[string]string{
						managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId,
					},
				},
				Spec: osmv1.AlertRelabelConfigSpec{
					Configs: []osmv1.RelabelConfig{
						{SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: regexp.QuoteMeta(drPlatformRuleId), Action: "Drop"},
					},
				},
			}
			canonical := orphan.DeepCopy()
			canonical.Name = k8s.GetAlertRelabelConfigName(drPlatformRule.Labels[k8s.PrometheusRuleLabelName], drPlatformRuleId)
			if !tc.canonicalDrop {
				canonical.Spec.Configs = []osmv1.RelabelConfig{{
					SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId},
					Regex:        regexp.QuoteMeta(drPlatformRuleId), TargetLabel: "severity", Replacement: "warning", Action: "Replace",
				}}
			}

			mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
				return &testutils.MockAlertRelabelConfigInterface{
					GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
						if name == orphan.Name && !tc.orphanStale {
							return orphan, true, nil
						}
						if name == canonical.Name && tc.canonical {
							return canonical, true, nil
						}
						return nil, false, nil
					},
					ListFunc: func(_ context.Context, _ string) ([]osmv1.AlertRelabelConfig, error) {
						if tc.canonical {
							return []osmv1.AlertRelabelConfig{*canonical, *orphan}, nil
						}
						return []osmv1.AlertRelabelConfig{*orphan}, nil
					},
					DeleteFunc: func(_ context.Context, _, name string) error { deleted = name; return nil },
					UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error {
						return errors.New("should not update")
					},
				}
			}

			err := client.RestoreAlertRule(context.Background(), drPlatformRuleId)
			if tc.orphanStale {
				require.NoError(t, err)
				require.Equal(t, canonical.Name, deleted)
			} else if tc.canonicalDrop {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Empty(t, deleted)
			} else {
				require.NoError(t, err)
				require.Equal(t, orphan.Name, deleted)
			}
		})
	}
}

func TestDropAlertRule_DroppedPeerWithOverrides(t *testing.T) {
	for _, tc := range []struct {
		name             string
		peerOverrideARC  *osmv1.AlertRelabelConfig
		wantErr          bool
		wantARCSubstring string
		peerTeam         string
	}{
		{
			name: "dropped peer equalized by ID-scoped override refuses drop",
			peerOverrideARC: &osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{Name: "arc-peer", Namespace: "openshift-monitoring"},
				Spec: osmv1.AlertRelabelConfigSpec{
					Configs: []osmv1.RelabelConfig{{
						SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId},
						Regex:        regexp.QuoteMeta("peer-id"),
						TargetLabel:  "team",
						Replacement:  "storage",
						Action:       "Replace",
					}},
				},
			},
			wantErr:          true,
			wantARCSubstring: "cannot be distinguished",
			peerTeam:         "storage",
		},
		{
			name: "dropped peer with distinct ID-scoped override allows drop",
			peerOverrideARC: &osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{Name: "arc-peer", Namespace: "openshift-monitoring"},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
					SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId},
					TargetLabel:  "team", Replacement: "infra", Action: "Replace",
				}}},
			},
			peerTeam: "infra",
		},
		{name: "dropped peer without overrides allows drop"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			target := drOriginalPlatformRule.DeepCopy()
			// Rule-level labels would override the group label on both the
			// target and the peer; keep the distinguishing label at group
			// level like TestDropAlertRule_PeerEqualizedByOwnOverride.
			target.Labels = nil
			id := alertrule.GetAlertingRuleId(target)
			pr := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
				Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}
			peer := pr.DeepCopy()
			peer.Name = "other-rule"
			peer.Spec.Groups[0].Labels["team"] = "network"
			peer.Spec.Groups[0].Rules[0].Expr = intstr.FromString("up == 1")
			peerID := alertrule.GetAlertingRuleId(&peer.Spec.Groups[0].Rules[0])
			require.NotEqual(t, "peer-id", peerID)
			if tc.peerOverrideARC != nil {
				// Point the override at the real computed peer ID.
				tc.peerOverrideARC.Spec.Configs[0].Regex = regexp.QuoteMeta(peerID)
				peerStamp := k8s.BuildRuleStamp(peer.Spec.Groups[0].Rules[0].Alert, map[string]string{"team": "network"}, peerID)
				tc.peerOverrideARC.Spec.Configs = append([]osmv1.RelabelConfig{peerStamp}, tc.peerOverrideARC.Spec.Configs...)
			}
			peerTeam := tc.peerTeam
			if peerTeam == "" {
				peerTeam = "network"
			}
			peerCached := monitoringv1.Rule{
				Alert: target.Alert,
				Labels: map[string]string{
					managementlabels.AlertNameLabel:  target.Alert,
					"team":                           peerTeam,
					k8s.AlertRuleDroppedLabel:        k8s.AlertRuleDroppedValue,
					k8s.PrometheusRuleLabelNamespace: peer.Namespace,
					k8s.PrometheusRuleLabelName:      peer.Name,
					k8s.AlertRuleLabelId:             peerID,
				},
			}
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
						switch got {
						case id:
							return drPlatformRule, true
						case peerID:
							return peerCached, true
						}
						return monitoringv1.Rule{}, false
					},
				}
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
					pr.Namespace + "/" + pr.Name: pr, peer.Namespace + "/" + peer.Name: peer,
				}}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
			var listed []osmv1.AlertRelabelConfig
			if tc.peerOverrideARC != nil {
				listed = append(listed, *tc.peerOverrideARC)
			}
			arcs.ListFunc = func(_ context.Context, _ string) ([]osmv1.AlertRelabelConfig, error) { return listed, nil }
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			if tc.wantErr {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Contains(t, err.Error(), tc.wantARCSubstring)
				require.Empty(t, arcs.AlertRelabelConfigs)
				return
			}
			require.NoError(t, err)
			require.Len(t, arcs.AlertRelabelConfigs, 1)
		})
	}
}

// stampEligibleLabels skips values containing ";", so a stamp built from a
// target with such a value can widen to a same-alertname peer whose remaining
// labels match. The label-change path must refuse instead of stamping both.
func TestUpdatePlatformAlertRule_RejectsStampMatchingPeer(t *testing.T) {
	for _, tc := range []struct {
		name       string
		targetTeam string
		wantErr    bool
	}{
		{name: "semicolon label widens stamp to peer", targetTeam: "storage;extra", wantErr: true},
		{name: "distinct label keeps stamp scoped", targetTeam: "storage"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client, mockK8s := newUpdatePlatformClient(t)

			targetRule := copyRule(upOriginalPlatformRule)
			targetRule.Labels["team"] = tc.targetTeam
			targetID := alertrule.GetAlertingRuleId(&targetRule)

			targetPR := &monitoringv1.PrometheusRule{
				ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule"},
				Spec: monitoringv1.PrometheusRuleSpec{
					Groups: []monitoringv1.RuleGroup{{Name: "grp", Rules: []monitoringv1.Rule{targetRule}}},
				},
			}
			peerRule := copyRule(upOriginalPlatformRule)
			peerRule.Labels["team"] = "network"
			peerRule.Expr = intstr.FromString("up == 1")
			peerPR := &monitoringv1.PrometheusRule{
				ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
				Spec: monitoringv1.PrometheusRuleSpec{
					Groups: []monitoringv1.RuleGroup{{Name: "grp", Rules: []monitoringv1.Rule{peerRule}}},
				},
			}

			mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(targetID, monitoringv1.Rule{
				Alert: targetRule.Alert, Expr: targetRule.Expr,
				Labels: map[string]string{
					k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
					k8s.PrometheusRuleLabelName:      "platform-rule",
					k8s.AlertRuleLabelId:             targetID,
					"severity":                       "critical",
					"team":                           tc.targetTeam,
				},
			})
			mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{
					GetFunc: func(_ context.Context, ns, name string) (*monitoringv1.PrometheusRule, bool, error) {
						if ns == targetPR.Namespace && name == targetPR.Name {
							return targetPR, true, nil
						}
						return nil, false, nil
					},
					PrometheusRules: map[string]*monitoringv1.PrometheusRule{
						targetPR.Namespace + "/" + targetPR.Name: targetPR,
						peerPR.Namespace + "/" + peerPR.Name:     peerPR,
					},
				}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
			mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			updatedRule := copyRule(upOriginalPlatformRule)
			updatedRule.Labels["severity"] = "info"

			err := client.UpdatePlatformAlertRule(context.Background(), targetID, updatedRule)
			if tc.wantErr {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Empty(t, arcs.AlertRelabelConfigs)
				return
			}
			require.NoError(t, err)
			require.Len(t, arcs.AlertRelabelConfigs, 1)
		})
	}
}

// Removing the last label override writes no ARC content, so it must not be
// blocked by stamp validation. Otherwise a same-alertname peer appearing
// after the override was created would make the override impossible to
// remove and the stale ARC impossible to delete.
func TestUpdatePlatformAlertRule_RemoveOverrideSkipsStampValidation(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	targetRule := copyRule(upOriginalPlatformRule)
	targetRule.Labels["team"] = "storage;extra"
	targetID := alertrule.GetAlertingRuleId(&targetRule)

	targetPR := &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule"},
		Spec: monitoringv1.PrometheusRuleSpec{
			Groups: []monitoringv1.RuleGroup{{Name: "grp", Rules: []monitoringv1.Rule{targetRule}}},
		},
	}
	peerRule := copyRule(upOriginalPlatformRule)
	peerRule.Labels["team"] = "network"
	peerRule.Expr = intstr.FromString("up == 1")
	peerPR := &monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
		Spec: monitoringv1.PrometheusRuleSpec{
			Groups: []monitoringv1.RuleGroup{{Name: "grp", Rules: []monitoringv1.Rule{peerRule}}},
		},
	}

	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(targetID, monitoringv1.Rule{
		Alert: targetRule.Alert, Expr: targetRule.Expr,
		Labels: map[string]string{
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      "platform-rule",
			k8s.AlertRuleLabelId:             targetID,
			"severity":                       "critical",
			"team":                           "storage;extra",
		},
	})
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{
			GetFunc: func(_ context.Context, ns, name string) (*monitoringv1.PrometheusRule, bool, error) {
				if ns == targetPR.Namespace && name == targetPR.Name {
					return targetPR, true, nil
				}
				return nil, false, nil
			},
			PrometheusRules: map[string]*monitoringv1.PrometheusRule{
				targetPR.Namespace + "/" + targetPR.Name: targetPR,
				peerPR.Namespace + "/" + peerPR.Name:     peerPR,
			},
		}
	}
	arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

	// A label override from an earlier update: severity=info on top of the
	// original critical.
	arcName := k8s.GetAlertRelabelConfigName(targetPR.Name, targetID)
	arcs.AlertRelabelConfigs["openshift-monitoring/"+arcName] = &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: arcName},
		Spec: osmv1.AlertRelabelConfigSpec{
			Configs: []osmv1.RelabelConfig{{
				SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId},
				Regex:        regexp.QuoteMeta(targetID),
				TargetLabel:  "severity",
				Replacement:  "info",
				Action:       "Replace",
			}},
		},
	}

	// PATCH the severity back to its original value, removing the override.
	// The peer above would make stamp validation fail; the removal must
	// still delete the ARC.
	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels["severity"] = "critical"

	err := client.UpdatePlatformAlertRule(context.Background(), targetID, updatedRule)
	require.NoError(t, err)
	require.Empty(t, arcs.AlertRelabelConfigs, "the override-only ARC must be deleted")
}

// TestDropAlertRule_TerminatingPeerSkipped covers a peer PrometheusRule that
// is being deleted and has already fallen out of the relabeled-rule cache.
// The relabeled-rule cache skips terminating CRs, so such a peer can never
// be verified; treating it as a live peer made every drop of a rule that
// shared an alert name with a deleting CR fail until the CR was gone.
func TestDropAlertRule_TerminatingPeerSkipped(t *testing.T) {
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	targetPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}

	peerRule := monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")}
	peerPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "network", Labels: map[string]string{"team": "network"}, Rules: []monitoringv1.Rule{peerRule}}}}}
	now := metav1.Now()
	peerPR.DeletionTimestamp = &now

	client, mock := newDropRestoreClient(t)
	mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
			targetPR.Namespace + "/" + targetPR.Name: targetPR,
			peerPR.Namespace + "/" + peerPR.Name:     peerPR,
		}}
	}
	// The terminating peer is not in the cache, like a CR that fell out of
	// the informer before its deletion completed.
	mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
		return &testutils.MockRelabeledRulesInterface{
			GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
				if got == id {
					return drPlatformRule, true
				}
				return monitoringv1.Rule{}, false
			},
		}
	}
	arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
	mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

	err := client.DropAlertRule(t.Context(), id)
	require.NoError(t, err)
	require.Len(t, arcs.AlertRelabelConfigs, 1)
}

// TestDropAlertRule_ForeignStampOutsidePlatformNamespace covers
// AlertRelabelConfigs that stamp the target's ID but live outside the
// cluster-monitoring namespace. Only ARCs there are merged into the platform
// relabel secret, so a stamp elsewhere can never relabel platform alerts and
// must not block the drop.
func TestDropAlertRule_ForeignStampOutsidePlatformNamespace(t *testing.T) {
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	targetPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}

	peerRule := monitoringv1.Rule{Alert: target.Alert, Expr: intstr.FromString("up == 1")}
	peerID := alertrule.GetAlertingRuleId(&peerRule)
	peerPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "peer-rule"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "network", Labels: map[string]string{"team": "network"}, Rules: []monitoringv1.Rule{peerRule}}}}}

	peerEntry := monitoringv1.Rule{Alert: target.Alert, Labels: map[string]string{
		managementlabels.AlertNameLabel:  target.Alert,
		"team":                           "network",
		k8s.PrometheusRuleLabelNamespace: peerPR.Namespace,
		k8s.PrometheusRuleLabelName:      peerPR.Name,
		k8s.AlertRuleLabelId:             peerID,
	}}

	client, mock := newDropRestoreClient(t)
	mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
			targetPR.Namespace + "/" + targetPR.Name: targetPR,
			peerPR.Namespace + "/" + peerPR.Name:     peerPR,
		}}
	}
	mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
		return &testutils.MockRelabeledRulesInterface{
			GetFunc: func(_ context.Context, got string) (monitoringv1.Rule, bool) {
				switch got {
				case id:
					return drPlatformRule, true
				case peerID:
					return peerEntry, true
				}
				return monitoringv1.Rule{}, false
			},
		}
	}
	// A foreign stamp for the target's ID, but in a namespace CMO never
	// merges into the platform relabel secret.
	foreign := osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{Namespace: "user-namespace", Name: "arc-orphan-elsewhere"},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
			SourceLabels: []osmv1.LabelName{managementlabels.AlertNameLabel},
			Regex:        "^" + target.Alert + "$",
			TargetLabel:  k8s.AlertRuleLabelId,
			Replacement:  id,
			Action:       "Replace",
		}}},
	}
	arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
		foreign.Namespace + "/" + foreign.Name: &foreign,
	}}
	mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

	err := client.DropAlertRule(t.Context(), id)
	require.NoError(t, err)
	targetARC, ok := arcs.AlertRelabelConfigs["openshift-monitoring/"+k8s.GetAlertRelabelConfigName(targetPR.Name, id)]
	require.True(t, ok)
	require.Len(t, targetARC.Spec.Configs, 2)
	require.Equal(t, "Drop", targetARC.Spec.Configs[1].Action)
}
