package management_test

import (
	"context"
	"errors"
	"fmt"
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
			DeleteFunc: func(_ context.Context, _ osmv1.AlertRelabelConfig) error { deleted = true; return nil },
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
			DeleteFunc: func(_ context.Context, _ osmv1.AlertRelabelConfig) error { deleted = true; return nil },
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

// TestDropAlertRule_TrueCloneAcrossPlatformCRs covers a rule whose identical
// content is defined by two platform PrometheusRules. The cache keeps one
// shared ID recording both copies, so the drop stamp must cover both instead
// of refusing an otherwise undisableable rule; copies that picked up
// different group labels stay a conflict.
func TestDropAlertRule_TrueCloneAcrossPlatformCRs(t *testing.T) {
	for _, tc := range []struct {
		name        string
		cloneLabels map[string]string
		wantErr     bool
	}{{
		name:    "identical copies drop together",
		wantErr: false,
	}, {
		// The rule keeps its own team label, so the ambiguity must come
		// from a group label the rule does not override.
		name:        "differing group labels are a conflict",
		cloneLabels: map[string]string{"scope": "region"},
		wantErr:     true,
	}} {
		t.Run(tc.name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)

			prTarget := &monitoringv1.PrometheusRule{
				ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
				Spec:       monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "grp", Rules: []monitoringv1.Rule{drOriginalPlatformRule}}}},
			}
			prClone := prTarget.DeepCopy()
			prClone.Name = "platform-rule-drop-clone"
			prClone.Spec.Groups[0].Labels = tc.cloneLabels

			targetEffective := k8s.EffectiveRuleLabels(nil, drOriginalPlatformRule.Labels)
			cloneEffective := k8s.EffectiveRuleLabels(tc.cloneLabels, drOriginalPlatformRule.Labels)
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
						if id == drPlatformRuleId {
							return drPlatformRule, true
						}
						return monitoringv1.Rule{}, false
					},
					GetEntryFunc: func(_ context.Context, id string) (k8s.CachedRule, bool) {
						if id != drPlatformRuleId {
							return k8s.CachedRule{}, false
						}
						return k8s.CachedRule{
							Rule:           drPlatformRule,
							OriginalLabels: targetEffective,
							Origins: []k8s.RuleOrigin{
								{PrometheusRuleNamespace: prTarget.Namespace, PrometheusRuleName: prTarget.Name, GroupName: "grp", EffectiveLabels: targetEffective},
								{PrometheusRuleNamespace: prClone.Namespace, PrometheusRuleName: prClone.Name, GroupName: "grp", EffectiveLabels: cloneEffective},
							},
							PrometheusRuleFiles: []string{
								"openshift-monitoring-platform-rule-drop-uid-a.yaml",
								"openshift-monitoring-platform-rule-drop-clone-uid-b.yaml",
							},
						}, true
					},
				}
			}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
				return &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
					prTarget.Namespace + "/" + prTarget.Name: prTarget,
					prClone.Namespace + "/" + prClone.Name:   prClone,
				}}
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), drPlatformRuleId)
			if tc.wantErr {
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
			rule := func() *k8s.AlertingRule {
				lbl := map[string]string{"alertname": drOriginalPlatformRule.Alert, "severity": "warning", "team": "sre"}
				return &k8s.AlertingRule{Name: drOriginalPlatformRule.Alert, Labels: lbl, Alerts: []k8s.PrometheusRuleAlert{{State: "firing", Labels: lbl}}}
			}
			f := grFixture{relabelConfig: configs, groups: []k8s.PrometheusRuleGroup{
				{Name: "grp", File: "openshift-monitoring-platform-rule-drop-uid-a.yaml", Rules: []k8s.Rule{rule()}},
				{Name: "grp", File: "openshift-monitoring-platform-rule-drop-clone-uid-b.yaml", Rules: []k8s.Rule{rule()}},
			}}
			groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 2)
			for _, group := range groups {
				served := group.Rules[0].(*k8s.AlertingRule)
				require.False(t, served.AlertingRuleEnabled)
				require.Empty(t, served.Alerts)
			}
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

// TestDropAlertRule_ForeignHashModKeepsModulus pins a drop-path crash: the
// conversion of another AlertRelabelConfig's HashMod config used to lose the
// modulus, and the pipeline walk then divided the hash by zero instead of
// evaluating the config. A valid HashMod config must be walked as-is and
// leave the drop untouched.
func TestDropAlertRule_ForeignHashModKeepsModulus(t *testing.T) {
	target := drOriginalPlatformRule.DeepCopy()
	target.Labels = nil
	id := alertrule.GetAlertingRuleId(target)
	targetPR := &monitoringv1.PrometheusRule{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "platform-rule-drop"},
		Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{Name: "storage", Labels: map[string]string{"team": "storage"}, Rules: []monitoringv1.Rule{*target}}}}}

	client, mock := newDropRestoreClient(t)
	rules := map[string]*monitoringv1.PrometheusRule{
		targetPR.Namespace + "/" + targetPR.Name: targetPR,
	}
	mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return &testutils.MockPrometheusRuleInterface{PrometheusRules: rules}
	}
	mock.RelabeledRulesFunc = mockPlatformRelabeledGet(id, drPlatformRule)
	arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
		"openshift-monitoring/arc-sharing": {ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-sharing"},
			Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
				SourceLabels: []osmv1.LabelName{"cluster"},
				TargetLabel:  "shard",
				Modulus:      100,
				Action:       "HashMod",
			}}}},
	}}
	mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

	err := client.DropAlertRule(t.Context(), id)

	require.NoError(t, err)
	targetARC, ok := arcs.AlertRelabelConfigs["openshift-monitoring/"+k8s.GetAlertRelabelConfigName(targetPR.Name, id)]
	require.True(t, ok)
	require.Len(t, targetARC.Spec.Configs, 2)
	require.Equal(t, "Drop", targetARC.Spec.Configs[1].Action)
	// The foreign HashMod config is untouched.
	foreign := arcs.AlertRelabelConfigs["openshift-monitoring/arc-sharing"]
	require.Len(t, foreign.Spec.Configs, 1)
	require.Equal(t, uint64(100), foreign.Spec.Configs[0].Modulus)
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
		peerARC *osmv1.AlertRelabelConfig
		// Cached team label of the peer: network is the pre-relabel state,
		// routing simulates a transform from a config outside the ARCs.
		cachedTeam   string
		wantConflict bool
	}{
		"peer override transforms labels before the foreign stamp": {
			// The walk order is namespace/name, so the peer's configs run
			// before the foreign stamp (arc-a-* sorts before arc-z-*).
			peerARC: &osmv1.AlertRelabelConfig{ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-a-peer-rule"},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{peerStamp, peerOverride}}},
			cachedTeam:   "network",
			wantConflict: true,
		},
		"transform only visible in the cached post-relabel labels": {
			peerARC:      nil,
			cachedTeam:   "routing",
			wantConflict: true,
		},
		"peer stays distinct": {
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
				"openshift-monitoring/arc-z-orphan-legacy": {ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: "arc-z-orphan-legacy"},
					Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{foreignStamp}}},
			}}
			if tc.peerARC != nil {
				arcs.AlertRelabelConfigs["openshift-monitoring/"+tc.peerARC.Name] = tc.peerARC
			}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)
			if tc.wantConflict {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Contains(t, err.Error(), "arc-z-orphan-legacy")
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

func TestDropAlertRule_Idempotent(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)

	var stored *osmv1.AlertRelabelConfig
	var last *osmv1.AlertRelabelConfig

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

	if err := client.DropAlertRule(context.Background(), drPlatformRuleId); err != nil {
		t.Fatalf("second drop: %v", err)
	}
	if len(last.Spec.Configs) != cfgCount {
		t.Errorf("expected same config count after second drop: got %d, want %d", len(last.Spec.Configs), cfgCount)
	}
}

func TestRestoreAlertRule_DeletesARCWhenOnlyDropRemains(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)
	deleted := false

	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		onlyDrop := &osmv1.AlertRelabelConfig{
			ObjectMeta: metav1.ObjectMeta{
				Name: "arc-to-delete", Namespace: "openshift-monitoring",
				Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
			},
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
			DeleteFunc: func(_ context.Context, _ osmv1.AlertRelabelConfig) error { deleted = true; return nil },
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
			ObjectMeta: metav1.ObjectMeta{
				Name: "arc-keep", Namespace: "openshift-monitoring",
				Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
			},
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
			DeleteFunc: func(_ context.Context, _ osmv1.AlertRelabelConfig) error { deleted = true; return nil },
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
			ObjectMeta: metav1.ObjectMeta{
				Name: "arc-stamp-drop", Namespace: "openshift-monitoring",
				Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
			},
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
			DeleteFunc: func(_ context.Context, _ osmv1.AlertRelabelConfig) error { deleted = true; return nil },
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
func TestRestoreAlertRule_FindsARCByAnnotationWhenCanonicalNameMisses(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)
	deleted := false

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

	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				if name == orphan.Name {
					return orphan, true, nil
				}
				return nil, false, nil
			},
			ListFunc: func(_ context.Context, _ string) ([]osmv1.AlertRelabelConfig, error) {
				return []osmv1.AlertRelabelConfig{*orphan}, nil
			},
			DeleteFunc: func(_ context.Context, _ osmv1.AlertRelabelConfig) error { deleted = true; return nil },
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error {
				return errors.New("should not update")
			},
		}
	}

	if err := client.RestoreAlertRule(context.Background(), drPlatformRuleId); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !deleted {
		t.Error("expected orphaned ARC to be found via annotation and deleted")
	}
}

// A dropped peer is cached with its pre-relabel labels; if it carries
// persisted ID-scoped Replace overrides, its post-restore labels cannot be
// verified, so dropping a same-alertname peer next to it must be refused.
func TestDropAlertRule_DroppedPeerWithOverrides(t *testing.T) {
	for _, tc := range []struct {
		name             string
		peerOverrideARC  *osmv1.AlertRelabelConfig
		wantErr          bool
		wantARCSubstring string
	}{
		{
			name: "dropped peer with ID-scoped override refuses drop",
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
			wantARCSubstring: "label overrides",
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
			}
			peerCached := monitoringv1.Rule{
				Alert: target.Alert,
				Labels: map[string]string{
					managementlabels.AlertNameLabel:  target.Alert,
					"team":                           "network",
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

func TestUpdatePlatformAlertRule_RejectsDirectEditWhileDropped(t *testing.T) {
	client, mockK8s := newUpdatePlatformClient(t)

	// The rule is dropped: its cache entry carries the drop marker.
	droppedRule := copyRule(upPlatformRule)
	droppedRule.Labels[k8s.AlertRuleDroppedLabel] = k8s.AlertRuleDroppedValue
	mockK8s.RelabeledRulesFunc = mockPlatformRelabeledGet(upPlatformRuleId, droppedRule)
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface {
		return makePlatformPR("openshift-monitoring", "platform-rule", upOriginalPlatformRule)
	}
	// The rule's AlertingRule exists and is not externally managed, which
	// opens the direct edit path.
	var arUpdated bool
	mockK8s.AlertingRulesFunc = func() k8s.AlertingRuleInterface {
		return &testutils.MockAlertingRuleInterface{
			GetFunc: func(_ context.Context, _ string) (*osmv1.AlertingRule, bool, error) {
				return &osmv1.AlertingRule{ObjectMeta: metav1.ObjectMeta{Name: "platform-alerts"}}, true, nil
			},
			UpdateFunc: func(_ context.Context, _ osmv1.AlertingRule) error {
				arUpdated = true
				return nil
			},
		}
	}

	updatedRule := copyRule(upOriginalPlatformRule)
	updatedRule.Labels["team"] = "storage"

	err := client.UpdatePlatformAlertRule(context.Background(), upPlatformRuleId, updatedRule)
	var conflict *management.ConflictError
	require.ErrorAs(t, err, &conflict)
	require.Contains(t, err.Error(), "dropped")
	require.False(t, arUpdated, "the AlertingRule must not be updated while dropped")
}

func TestDropAlertRule_StampMustSurviveEarlierConfigs(t *testing.T) {
	targetArcName := k8s.GetAlertRelabelConfigName("platform-rule-drop", drOriginalPlatformRuleId)

	for name, tc := range map[string]struct {
		arcName string
		cfg     osmv1.RelabelConfig
	}{
		"earlier config rewrites a stamp label": {
			arcName: "a-rewrite-team",
			cfg: osmv1.RelabelConfig{
				SourceLabels: []osmv1.LabelName{"team"},
				Regex:        "sre",
				TargetLabel:  "team",
				Replacement:  "storage",
				Action:       "Replace",
			},
		},
		"earlier config drops the target": {
			arcName: "a-drop-it",
			cfg: osmv1.RelabelConfig{
				SourceLabels: []osmv1.LabelName{"team"},
				Regex:        "sre",
				Action:       "Drop",
			},
		},
		"later config rewrites a stamp label": {
			arcName: "z-rewrite-team",
			cfg: osmv1.RelabelConfig{
				SourceLabels: []osmv1.LabelName{"team"},
				Regex:        "sre",
				TargetLabel:  "team",
				Replacement:  "storage",
				Action:       "Replace",
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			interfering := &osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{Namespace: "openshift-monitoring", Name: tc.arcName},
				Spec:       osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{tc.cfg}},
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
				"openshift-monitoring/" + tc.arcName: interfering,
			}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), drOriginalPlatformRuleId)

			if tc.arcName < targetArcName {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.Len(t, arcs.AlertRelabelConfigs, 1, "no AlertRelabelConfig may be written when the stamp cannot reach the target")
				targetArc, exists := arcs.AlertRelabelConfigs["openshift-monitoring/"+targetArcName]
				require.False(t, exists || targetArc != nil)
				return
			}
			require.NoError(t, err)
			targetArc := arcs.AlertRelabelConfigs["openshift-monitoring/"+targetArcName]
			require.NotNil(t, targetArc, "the drop ARC must still be written when the interfering config orders after it")
			require.Len(t, targetArc.Spec.Configs, 2)
			require.Equal(t, "Drop", string(targetArc.Spec.Configs[1].Action))
		})
	}
}

func TestDropAlertRule_RejectsPeerEqualizedBetweenRelabelConfigs(t *testing.T) {
	for _, intermediateTeam := range []string{"network", "storage"} {
		t.Run(intermediateTeam, func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			target := monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 1")}
			peer := monitoringv1.Rule{Alert: "Shared", Expr: intstr.FromString("up == 0")}
			id, peerID := alertrule.GetAlertingRuleId(&target), alertrule.GetAlertingRuleId(&peer)
			targetPR := &monitoringv1.PrometheusRule{
				ObjectMeta: metav1.ObjectMeta{Namespace: k8s.ClusterMonitoringNamespace, Name: "middle"},
				Spec: monitoringv1.PrometheusRuleSpec{Groups: []monitoringv1.RuleGroup{{
					Name: "target", Labels: map[string]string{"team": "network"}, Rules: []monitoringv1.Rule{target},
				}}},
			}
			peerPR := targetPR.DeepCopy()
			peerPR.Name = "peer"
			peerPR.Spec.Groups[0].Labels["team"] = "infra"
			peerPR.Spec.Groups[0].Rules = []monitoringv1.Rule{peer}
			prs := &testutils.MockPrometheusRuleInterface{PrometheusRules: map[string]*monitoringv1.PrometheusRule{
				targetPR.Namespace + "/" + targetPR.Name: targetPR,
				peerPR.Namespace + "/" + peerPR.Name:     peerPR,
			}}
			mock.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface { return prs }
			mock.RelabeledRulesFunc = func() k8s.RelabeledRulesInterface {
				return &testutils.MockRelabeledRulesInterface{
					GetFunc: func(_ context.Context, ruleID string) (monitoringv1.Rule, bool) {
						name := targetPR.Name
						if ruleID == peerID {
							name = peerPR.Name
						} else if ruleID != id {
							return monitoringv1.Rule{}, false
						}
						return monitoringv1.Rule{Labels: map[string]string{
							"team":                           "infra",
							k8s.PrometheusRuleLabelNamespace: k8s.ClusterMonitoringNamespace,
							k8s.PrometheusRuleLabelName:      name,
						}}, true
					},
				}
			}
			equalize := &osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{Namespace: k8s.ClusterMonitoringNamespace, Name: "arc-a-equalize"},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
					SourceLabels: []osmv1.LabelName{"alertname", "team"}, Regex: "^Shared;infra$",
					TargetLabel: "team", Replacement: intermediateTeam, Action: "Replace",
				}}},
			}
			reset := equalize.DeepCopy()
			reset.Name = "arc-z-reset"
			reset.Spec.Configs[0].Regex = "^Shared;(network|storage)$"
			reset.Spec.Configs[0].Replacement = "infra"
			arcs := &testutils.MockAlertRelabelConfigInterface{AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
				equalize.Namespace + "/" + equalize.Name: equalize,
				reset.Namespace + "/" + reset.Name:       reset,
			}}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.DropAlertRule(t.Context(), id)

			if intermediateTeam == "network" {
				require.ErrorAs(t, err, new(*management.ConflictError))
				require.EqualError(t, err, "cannot drop: an earlier AlertRelabelConfig makes the ID stamp match another platform rule")
				require.Len(t, arcs.AlertRelabelConfigs, 2, "a conflicting drop must not write an ARC")
			} else {
				require.NoError(t, err)
				require.Contains(t, arcs.AlertRelabelConfigs, targetPR.Namespace+"/"+k8s.GetAlertRelabelConfigName(targetPR.Name, id))
			}
		})
	}
}

// The canonical ARC name embeds the rule's current PrometheusRule. A rule
// that moved PrometheusRules can therefore have a canonical ARC without any
// Drop while the live Drop still sits in an orphaned ARC: restore must scan
// by content instead of reporting success and leaving the rule suppressed.
func TestRestoreAlertRule_ScansWhenCanonicalARCLacksTheDrop(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)

	canonical := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name:      k8s.GetAlertRelabelConfigName("platform-rule-drop", drPlatformRuleId),
			Namespace: "openshift-monitoring",
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
			{TargetLabel: "component", Replacement: "kube-apiserver", Action: "Replace"},
		}},
	}
	orphan := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name:        "arc-old-pr-name-abcde",
			Namespace:   "openshift-monitoring",
			Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
			{SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: regexp.QuoteMeta(drPlatformRuleId), Action: "Drop"},
		}},
	}

	deleted := map[string]bool{}
	updated := map[string]bool{}
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				if name == canonical.Name {
					return canonical, true, nil
				}
				if name == orphan.Name {
					return orphan, true, nil
				}
				return nil, false, nil
			},
			ListFunc: func(_ context.Context, _ string) ([]osmv1.AlertRelabelConfig, error) {
				return []osmv1.AlertRelabelConfig{*canonical, *orphan}, nil
			},
			DeleteFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { deleted[arc.Name] = true; return nil },
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error {
				updated[arc.Name] = true
				return nil
			},
		}
	}

	err := client.RestoreAlertRule(context.Background(), drPlatformRuleId)
	require.NoError(t, err)
	require.True(t, deleted[orphan.Name], "the orphan actually carrying the Drop must be deleted")
	require.False(t, deleted[canonical.Name], "the canonical ARC has no Drop and must stay untouched")
	require.NotContains(t, updated, canonical.Name)
}

// Several ARCs may carry the same ID-scoped Drop (an orphan plus a
// re-written canonical ARC). Restore must clean every match and leave
// unrelated ARCs alone.
func TestRestoreAlertRule_RemovesDropFromEveryMatchingARC(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)
	otherID := "some-other-rule-id"

	canonical := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name:        k8s.GetAlertRelabelConfigName("platform-rule-drop", drPlatformRuleId),
			Namespace:   "openshift-monitoring",
			Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
			{TargetLabel: "component", Replacement: "kube-apiserver", Action: "Replace"},
			{SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: regexp.QuoteMeta(drPlatformRuleId), Action: "Drop"},
		}},
	}
	second := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name: "arc-old-pr-name-abcde", Namespace: "openshift-monitoring",
			Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
			{SourceLabels: []osmv1.LabelName{"team"}, Regex: "sre", TargetLabel: "team", Replacement: "storage", Action: "Replace"},
			{SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: regexp.QuoteMeta(drPlatformRuleId), Action: "Drop"},
		}},
	}
	unrelated := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{Name: "arc-unrelated", Namespace: "openshift-monitoring"},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
			{SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: regexp.QuoteMeta(otherID), Action: "Drop"},
		}},
	}

	deleted := map[string]bool{}
	updated := map[string]*osmv1.AlertRelabelConfig{}
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				if name == canonical.Name {
					return canonical, true, nil
				}
				if name == second.Name {
					return second, true, nil
				}
				return nil, false, nil
			},
			ListFunc: func(_ context.Context, _ string) ([]osmv1.AlertRelabelConfig, error) {
				return []osmv1.AlertRelabelConfig{*canonical, *second, *unrelated}, nil
			},
			DeleteFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { deleted[arc.Name] = true; return nil },
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error {
				updated[arc.Name] = &arc
				return nil
			},
		}
	}

	err := client.RestoreAlertRule(context.Background(), drPlatformRuleId)
	require.NoError(t, err)
	for _, name := range []string{canonical.Name, second.Name} {
		arc := updated[name]
		require.NotNil(t, arc, "ARC %s must be updated to drop its Drop config", name)
		for _, rc := range arc.Spec.Configs {
			require.NotEqual(t, "Drop", string(rc.Action), "the Drop must be gone from %s", name)
		}
		require.NotContains(t, deleted, name)
	}
	require.NotContains(t, updated, unrelated.Name, "an ARC dropping a different rule ID must not be touched")
	require.NotContains(t, deleted, unrelated.Name)
}

// A GitOps-managed ARC carrying the ID-scoped Drop cannot be edited by the
// plugin. Silent success would leave the rule suppressed, so restore must
// name the ARC and refuse.
func TestRestoreAlertRule_RefusesWhenGitOpsARCCarriesTheDrop(t *testing.T) {
	client, mockK8s := newDropRestoreClient(t)

	canonical := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name:      k8s.GetAlertRelabelConfigName("platform-rule-drop", drPlatformRuleId),
			Namespace: "openshift-monitoring",
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
			{TargetLabel: "component", Replacement: "kube-apiserver", Action: "Replace"},
		}},
	}
	gitopsOrphan := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "arc-gitops-managed",
			Namespace: "openshift-monitoring",
			Annotations: map[string]string{
				"argocd.argoproj.io/tracking-id": "gitops/AlertRelabelConfig/openshift-monitoring/arc-gitops-managed",
			},
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
			{SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: regexp.QuoteMeta(drPlatformRuleId), Action: "Drop"},
		}},
	}

	deleted := map[string]bool{}
	updated := map[string]bool{}
	mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
		return &testutils.MockAlertRelabelConfigInterface{
			GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
				if name == canonical.Name {
					return canonical, true, nil
				}
				if name == gitopsOrphan.Name {
					return gitopsOrphan, true, nil
				}
				return nil, false, nil
			},
			ListFunc: func(_ context.Context, _ string) ([]osmv1.AlertRelabelConfig, error) {
				return []osmv1.AlertRelabelConfig{*canonical, *gitopsOrphan}, nil
			},
			DeleteFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { deleted[arc.Name] = true; return nil },
			UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error {
				updated[arc.Name] = true
				return nil
			},
		}
	}

	err := client.RestoreAlertRule(context.Background(), drPlatformRuleId)
	var notAllowed *management.NotAllowedError
	require.ErrorAs(t, err, &notAllowed)
	require.Contains(t, err.Error(), gitopsOrphan.Name)
	require.NotContains(t, deleted, gitopsOrphan.Name)
	require.NotContains(t, updated, gitopsOrphan.Name)
	require.NotContains(t, updated, canonical.Name)
}

func TestRestoreAlertRule_RefusesForeignARCsBeforeAnyWrites(t *testing.T) {
	for _, annotation := range []string{"", "another-rule-id"} {
		for _, primary := range []bool{false, true} {
			for _, withOverride := range []bool{false, true} {
				name := "scan"
				if primary {
					name = "primary"
				}
				t.Run(fmt.Sprintf("%s/annotation=%q/override=%t", name, annotation, withOverride), func(t *testing.T) {
					client, mockK8s := newDropRestoreClient(t)
					owned := osmv1.AlertRelabelConfig{
						ObjectMeta: metav1.ObjectMeta{
							Name: "owned", Namespace: k8s.ClusterMonitoringNamespace,
							Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
						},
						Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
							SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: drPlatformRuleId, Action: "Drop",
						}}},
					}
					foreign := owned.DeepCopy()
					foreign.Name = "foreign"
					foreign.Annotations = map[string]string{}
					if annotation != "" {
						foreign.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey] = annotation
					}
					if withOverride {
						foreign.Spec.Configs = append(foreign.Spec.Configs, osmv1.RelabelConfig{
							TargetLabel: "team", Replacement: "sre", Action: "Replace",
						})
					}
					before := foreign.DeepCopy()
					writes := 0
					mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface {
						return &testutils.MockAlertRelabelConfigInterface{
							GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
								if name == foreign.Name || (primary && name == k8s.GetAlertRelabelConfigName("platform-rule-drop", drPlatformRuleId)) {
									return foreign, true, nil
								}
								return &owned, true, nil
							},
							ListFunc: func(context.Context, string) ([]osmv1.AlertRelabelConfig, error) {
								return []osmv1.AlertRelabelConfig{owned, *foreign}, nil
							},
							DeleteFunc: func(context.Context, osmv1.AlertRelabelConfig) error { writes++; return nil },
							UpdateFunc: func(context.Context, osmv1.AlertRelabelConfig) error { writes++; return nil },
						}
					}

					err := client.RestoreAlertRule(context.Background(), drPlatformRuleId)
					var conflict *management.ConflictError
					require.ErrorAs(t, err, &conflict)
					require.EqualError(t, err, "AlertRelabelConfig openshift-monitoring/foreign is not managed by the plugin and still drops alert rule "+drPlatformRuleId+"; remove the drop manually")
					require.Zero(t, writes)
					require.Equal(t, before, foreign)
				})
			}
		}
	}
}

func TestRestoreAlertRule_RefreshesOwnershipBeforeAnyWrites(t *testing.T) {
	for _, gitops := range []bool{false, true} {
		t.Run(fmt.Sprintf("gitops=%t", gitops), func(t *testing.T) {
			client, mock := newDropRestoreClient(t)
			canonical := &osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{
					Namespace: k8s.ClusterMonitoringNamespace,
					Name:      k8s.GetAlertRelabelConfigName("platform-rule-drop", drPlatformRuleId),
					Annotations: map[string]string{
						managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId,
					},
				},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
					SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: drPlatformRuleId, Action: "Drop",
				}}},
			}
			stale := canonical.DeepCopy()
			stale.Name, stale.UID, stale.ResourceVersion = "arc-old", "old-uid", "1"
			replacement := stale.DeepCopy()
			replacement.UID, replacement.ResourceVersion = "replacement-uid", "2"
			replacement.Annotations = nil
			if gitops {
				replacement.Annotations = map[string]string{"argocd.argoproj.io/tracking-id": "gitops"}
			}
			writes := 0
			arcs := &testutils.MockAlertRelabelConfigInterface{
				GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
					if name == stale.Name {
						return replacement, true, nil
					}
					return canonical, true, nil
				},
				ListFunc: func(context.Context, string) ([]osmv1.AlertRelabelConfig, error) {
					return []osmv1.AlertRelabelConfig{*canonical, *stale}, nil
				},
				DeleteFunc: func(context.Context, osmv1.AlertRelabelConfig) error { writes++; return nil },
				UpdateFunc: func(context.Context, osmv1.AlertRelabelConfig) error { writes++; return nil },
			}
			mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			err := client.RestoreAlertRule(t.Context(), drPlatformRuleId)

			if gitops {
				require.ErrorAs(t, err, new(*management.NotAllowedError))
			} else {
				require.ErrorAs(t, err, new(*management.ConflictError))
			}
			require.Contains(t, err.Error(), stale.Name)
			require.Zero(t, writes, "fresh ownership checks for every target must precede all writes")
		})
	}
}

func TestRestoreAlertRule_PreservesLiveOverridesMissingFromSnapshot(t *testing.T) {
	client, mock := newDropRestoreClient(t)
	stale := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Namespace: k8s.ClusterMonitoringNamespace, Name: "arc-old", UID: "uid", ResourceVersion: "1",
			Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
			SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: drPlatformRuleId, Action: "Drop",
		}}},
	}
	live := stale.DeepCopy()
	live.ResourceVersion = "2"
	override := osmv1.RelabelConfig{TargetLabel: "team", Replacement: "sre", Action: "Replace"}
	live.Spec.Configs = append(live.Spec.Configs, override)
	var updated *osmv1.AlertRelabelConfig
	arcs := &testutils.MockAlertRelabelConfigInterface{
		GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
			if name == stale.Name {
				return live, true, nil
			}
			return nil, false, nil
		},
		ListFunc: func(context.Context, string) ([]osmv1.AlertRelabelConfig, error) {
			return []osmv1.AlertRelabelConfig{*stale}, nil
		},
		UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { updated = &arc; return nil },
		DeleteFunc: func(context.Context, osmv1.AlertRelabelConfig) error {
			t.Fatal("the live override must prevent deletion")
			return nil
		},
	}
	mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

	require.NoError(t, client.RestoreAlertRule(t.Context(), drPlatformRuleId))
	require.NotNil(t, updated)
	require.Equal(t, live.ResourceVersion, updated.ResourceVersion)
	require.Equal(t, []osmv1.RelabelConfig{override}, updated.Spec.Configs)
}

func TestRestoreAlertRule_RefreshesListedDropMissingFromPrimary(t *testing.T) {
	client, mock := newDropRestoreClient(t)
	primary := &osmv1.AlertRelabelConfig{
		ObjectMeta: metav1.ObjectMeta{
			Namespace: k8s.ClusterMonitoringNamespace,
			Name:      k8s.GetAlertRelabelConfigName("platform-rule-drop", drPlatformRuleId),
			UID:       "uid", ResourceVersion: "1",
			Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
		},
		Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{{
			TargetLabel: "team", Replacement: "sre", Action: "Replace",
		}}},
	}
	live := primary.DeepCopy()
	live.ResourceVersion = "2"
	live.Spec.Configs = append(live.Spec.Configs, osmv1.RelabelConfig{
		SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: drPlatformRuleId, Action: "Drop",
	})
	gets := 0
	var updated *osmv1.AlertRelabelConfig
	arcs := &testutils.MockAlertRelabelConfigInterface{
		GetFunc: func(_ context.Context, _, name string) (*osmv1.AlertRelabelConfig, bool, error) {
			require.Equal(t, primary.Name, name)
			gets++
			if gets == 1 {
				return primary, true, nil
			}
			return live, true, nil
		},
		ListFunc: func(context.Context, string) ([]osmv1.AlertRelabelConfig, error) {
			return []osmv1.AlertRelabelConfig{*live}, nil
		},
		UpdateFunc: func(_ context.Context, arc osmv1.AlertRelabelConfig) error { updated = &arc; return nil },
		DeleteFunc: func(context.Context, osmv1.AlertRelabelConfig) error {
			t.Fatal("restore must preserve the existing override")
			return nil
		},
	}
	mock.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

	require.NoError(t, client.RestoreAlertRule(t.Context(), drPlatformRuleId))
	require.NotNil(t, updated, "the listed drop must not be hidden by the older primary")
	require.Equal(t, live.ResourceVersion, updated.ResourceVersion)
	require.Equal(t, primary.Spec.Configs, updated.Spec.Configs)
}

func TestRestoreAlertRule_PreservesDropsOnOtherSourceLabels(t *testing.T) {
	for _, sourceLabels := range [][]osmv1.LabelName{nil, {"team"}, {k8s.AlertRuleLabelId, "team"}} {
		t.Run(fmt.Sprint(sourceLabels), func(t *testing.T) {
			client, mockK8s := newDropRestoreClient(t)
			unrelatedDrop := osmv1.RelabelConfig{
				SourceLabels: sourceLabels, Regex: drPlatformRuleId, Action: "Drop",
			}
			owned := osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{
					Name: "owned", Namespace: k8s.ClusterMonitoringNamespace,
					Annotations: map[string]string{managementlabels.ARCAnnotationAlertRuleIDKey: drPlatformRuleId},
				},
				Spec: osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{
					unrelatedDrop,
					{SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId}, Regex: drPlatformRuleId, Action: "Drop"},
				}},
			}
			foreign := osmv1.AlertRelabelConfig{
				ObjectMeta: metav1.ObjectMeta{Name: "foreign", Namespace: k8s.ClusterMonitoringNamespace},
				Spec:       osmv1.AlertRelabelConfigSpec{Configs: []osmv1.RelabelConfig{unrelatedDrop}},
			}
			arcs := &testutils.MockAlertRelabelConfigInterface{
				AlertRelabelConfigs: map[string]*osmv1.AlertRelabelConfig{
					"openshift-monitoring/" + owned.Name:   &owned,
					"openshift-monitoring/" + foreign.Name: &foreign,
				},
				GetFunc: func(context.Context, string, string) (*osmv1.AlertRelabelConfig, bool, error) {
					return &owned, true, nil
				},
			}
			mockK8s.AlertRelabelConfigsFunc = func() k8s.AlertRelabelConfigInterface { return arcs }

			require.NoError(t, client.RestoreAlertRule(context.Background(), drPlatformRuleId))
			restored, found := arcs.AlertRelabelConfigs["openshift-monitoring/owned"]
			require.True(t, found, "the unrelated drop must keep the owned ARC alive")
			require.Equal(t, []osmv1.RelabelConfig{unrelatedDrop}, restored.Spec.Configs)
			require.Equal(t, &foreign, arcs.AlertRelabelConfigs["openshift-monitoring/foreign"])
		})
	}
}
