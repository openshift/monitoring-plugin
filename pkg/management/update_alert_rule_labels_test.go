package management_test

import (
	"context"
	"reflect"
	"testing"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/management"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

func TestUpdateAlertRuleLabels_PreservesStoredProtectedLabels(t *testing.T) {
	stored := copyRule(originalUserRule)
	protectedLabels := map[string]string{
		k8s.PrometheusRuleLabelNamespace:             "user-namespace",
		k8s.PrometheusRuleLabelName:                  "user-rule",
		managementlabels.AlertNameLabel:              "StoredAlertName",
		managementlabels.RuleManagedByLabel:          "operator",
		managementlabels.RelabelConfigManagedByLabel: "operator",
	}
	for key, value := range protectedLabels {
		stored.Labels[key] = value
	}
	ruleID := alertrule.GetAlertingRuleId(&stored)
	stored.Labels[k8s.AlertRuleLabelId] = ruleID

	client, mockK8s := newUpdateUserDefinedClient(t)
	mockK8s.RelabeledRulesFunc = mockUDRelabeledGet(ruleID, stored)
	var savedPR *monitoringv1.PrometheusRule
	pr := makePRWithRule("user-namespace", "user-rule", stored)
	pr.UpdateFunc = func(_ context.Context, p monitoringv1.PrometheusRule) error {
		savedPR = &p
		return nil
	}
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface { return pr }

	critical := "critical"
	labels := map[string]*string{"severity": &critical}
	plan, err := client.PreviewAlertRuleUpdate(context.Background(), management.PreviewUpdateRequest{
		RuleID: ruleID,
		Labels: labels,
	})
	if err != nil {
		t.Fatalf("preview: %v", err)
	}
	if savedPR != nil {
		t.Fatal("preview must not update PrometheusRule")
	}
	for key := range protectedLabels {
		if _, ok := plan.DesiredRule.Labels[key]; ok {
			t.Errorf("desiredRule must omit provenance label %q", key)
		}
	}
	desiredPR := desiredPrometheusRule(t, firstPreviewResource(t, plan).DesiredObject)

	updatedID, err := client.UpdateAlertRuleLabels(context.Background(), ruleID, labels)
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if savedPR == nil {
		t.Fatal("expected PR to be updated")
	}
	savedLabels := savedPR.Spec.Groups[0].Rules[0].Labels
	for key, value := range protectedLabels {
		if savedLabels[key] != value {
			t.Errorf("stored label %q: got %q, want %q", key, savedLabels[key], value)
		}
	}
	if savedLabels["severity"] != critical || savedLabels[k8s.AlertRuleLabelId] != updatedID {
		t.Errorf("unexpected updated labels: %+v", savedLabels)
	}
	if !reflect.DeepEqual(desiredPR.Spec, savedPR.Spec) {
		t.Errorf("persisted spec differs from preview:\ngot:  %+v\nwant: %+v", savedPR.Spec, desiredPR.Spec)
	}
}

func TestUpdateAlertRuleLabels_IgnoresProtectedLabelsOnUserRule(t *testing.T) {
	client, mockK8s := newUpdateUserDefinedClient(t)
	mockK8s.RelabeledRulesFunc = mockUDRelabeledGet(originalUserRuleId, udUserRule)

	var savedPR *monitoringv1.PrometheusRule
	pr := makePRWithRule("user-namespace", "user-rule", originalUserRule)
	pr.UpdateFunc = func(_ context.Context, p monitoringv1.PrometheusRule) error {
		savedPR = &p
		return nil
	}
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface { return pr }

	fakeID := "fake-id"
	critical := "critical"
	labels := map[string]*string{
		k8s.AlertRuleLabelId: &fakeID,
		"severity":           &critical,
	}

	_, err := client.UpdateAlertRuleLabels(context.Background(), originalUserRuleId, labels)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if savedPR == nil {
		t.Fatal("expected PR to be updated")
	}

	savedLabels := savedPR.Spec.Groups[0].Rules[0].Labels
	if savedLabels[k8s.AlertRuleLabelId] == fakeID {
		t.Errorf("protected label %q must not be overridden by the request", k8s.AlertRuleLabelId)
	}
	if savedLabels["severity"] != "critical" {
		t.Errorf("expected severity=critical, got %q", savedLabels["severity"])
	}
}

// TestUpdateAlertRuleLabels_UserRuleReadsPrometheusRuleTwice guards the
// pass-through from plan to UpdateUserDefinedAlertRule: the plan reads the
// PrometheusRule once and the update reads it once more, without re-deriving
// the desired rule from a third read.
func TestUpdateAlertRuleLabels_UserRuleReadsPrometheusRuleTwice(t *testing.T) {
	client, mockK8s := newUpdateUserDefinedClient(t)
	mockK8s.RelabeledRulesFunc = mockUDRelabeledGet(originalUserRuleId, udUserRule)

	var savedPR *monitoringv1.PrometheusRule
	pr := makePRWithRule("user-namespace", "user-rule", originalUserRule)
	innerGet := pr.GetFunc
	getCalls := 0
	pr.GetFunc = func(ctx context.Context, namespace, name string) (*monitoringv1.PrometheusRule, bool, error) {
		getCalls++
		return innerGet(ctx, namespace, name)
	}
	pr.UpdateFunc = func(_ context.Context, p monitoringv1.PrometheusRule) error {
		savedPR = &p
		return nil
	}
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface { return pr }

	team := "sre"
	if _, err := client.UpdateAlertRuleLabels(context.Background(), originalUserRuleId, map[string]*string{
		"team": &team,
	}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if getCalls != 2 {
		t.Fatalf("expected exactly 2 PrometheusRule reads (plan + update), got %d", getCalls)
	}
	if savedPR == nil {
		t.Fatal("expected PR to be updated")
	}
	savedLabels := savedPR.Spec.Groups[0].Rules[0].Labels
	if savedLabels["team"] != "sre" {
		t.Errorf("expected team=sre, got %q", savedLabels["team"])
	}
}

// TestUpdateAlertRuleLabels_IgnoresProvenanceLabelsOnUserRule guards against
// regressions where a labels update request could overwrite the internal
// provenance labels (PrometheusRule namespace/name, managed-by markers) that
// isPreviewProvenanceLabel hides from preview diffs but isProtectedLabel does
// not cover on its own.
func TestUpdateAlertRuleLabels_IgnoresProvenanceLabelsOnUserRule(t *testing.T) {
	client, mockK8s := newUpdateUserDefinedClient(t)
	mockK8s.RelabeledRulesFunc = mockUDRelabeledGet(originalUserRuleId, udUserRule)

	var savedPR *monitoringv1.PrometheusRule
	pr := makePRWithRule("user-namespace", "user-rule", originalUserRule)
	pr.UpdateFunc = func(_ context.Context, p monitoringv1.PrometheusRule) error {
		savedPR = &p
		return nil
	}
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface { return pr }

	bogusManagedBy := "operator"
	critical := "critical"
	labels := map[string]*string{
		managementlabels.RuleManagedByLabel: &bogusManagedBy,
		"severity":                          &critical,
	}

	_, err := client.UpdateAlertRuleLabels(context.Background(), originalUserRuleId, labels)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if savedPR == nil {
		t.Fatal("expected PR to be updated")
	}

	savedLabels := savedPR.Spec.Groups[0].Rules[0].Labels
	if savedLabels[managementlabels.RuleManagedByLabel] == bogusManagedBy {
		t.Errorf("provenance label %q must not be overridden by the request", managementlabels.RuleManagedByLabel)
	}
	if savedLabels["severity"] != "critical" {
		t.Errorf("expected severity=critical, got %q", savedLabels["severity"])
	}
}

// TestUpdateAlertRuleLabels_DeletesLegacyLabelName covers removing a stored
// label whose name no longer passes Prometheus label validation (a legacy
// name such as app.kubernetes.io/team): the deletion must succeed instead
// of being rejected by the label name check.
func TestUpdateAlertRuleLabels_DeletesLegacyLabelName(t *testing.T) {
	legacyKey := "app.kubernetes.io/team"
	stored := copyRule(originalUserRule)
	stored.Labels[legacyKey] = "my-team"
	storedRuleId := alertrule.GetAlertingRuleId(&stored)

	client, mockK8s := newUpdateUserDefinedClient(t)
	relabeled := copyRule(stored)
	relabeled.Labels[k8s.PrometheusRuleLabelNamespace] = "user-namespace"
	relabeled.Labels[k8s.PrometheusRuleLabelName] = "user-rule"
	mockK8s.RelabeledRulesFunc = mockUDRelabeledGet(storedRuleId, relabeled)

	var savedPR *monitoringv1.PrometheusRule
	pr := makePRWithRule("user-namespace", "user-rule", stored)
	pr.UpdateFunc = func(_ context.Context, p monitoringv1.PrometheusRule) error {
		savedPR = &p
		return nil
	}
	mockK8s.PrometheusRulesFunc = func() k8s.PrometheusRuleInterface { return pr }

	empty := ""
	if _, err := client.UpdateAlertRuleLabels(context.Background(), storedRuleId, map[string]*string{legacyKey: &empty}); err != nil {
		t.Fatalf("unexpected error deleting legacy label: %v", err)
	}
	if savedPR == nil {
		t.Fatal("expected PR to be updated")
	}
	if _, ok := savedPR.Spec.Groups[0].Rules[0].Labels[legacyKey]; ok {
		t.Errorf("expected label %q to be removed", legacyKey)
	}
}
