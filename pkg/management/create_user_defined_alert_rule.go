package management

import (
	"context"
	"strings"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"k8s.io/apimachinery/pkg/types"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

const (
	DefaultGroupName = "user-defined-rules"
)

func (c *client) CreateUserDefinedAlertRule(ctx context.Context, alertRule monitoringv1.Rule, prOptions PrometheusRuleOptions) (string, error) {
	if prOptions.Name == "" || prOptions.Namespace == "" {
		return "", &ValidationError{Message: "PrometheusRule Name and Namespace must be specified"}
	}

	if err := validateAlertRuleInputs(alertRule); err != nil {
		return "", err
	}

	// compute id from the rule content BEFORE mutating labels
	computedRuleID := alertrule.GetAlertingRuleId(&alertRule)
	// set/stamp the rule id label on user-defined rules
	if alertRule.Labels == nil {
		alertRule.Labels = map[string]string{}
	}
	alertRule.Labels[k8s.AlertRuleLabelId] = computedRuleID

	// Check if rule with the same ID already exists (fast path)
	_, found := c.k8sClient.RelabeledRules().Get(ctx, computedRuleID)
	if found {
		return "", &ConflictError{Message: "alert rule with exact config already exists"}
	}

	nn := types.NamespacedName{
		Name:      prOptions.Name,
		Namespace: prOptions.Namespace,
	}

	pr, prFound, err := c.k8sClient.PrometheusRules().Get(ctx, nn.Namespace, nn.Name)
	if err != nil {
		return "", err
	}

	if prOptions.GroupName == "" {
		prOptions.GroupName = DefaultGroupName
	}

	// Deny creating an equivalent rule (same spec: expr, for, labels including severity) even if alert name differs.
	// Prometheus serves the rule with the target group's labels merged into
	// the rule's labels, and the cache stores those effective labels, so the
	// comparison must use them too: an equivalent rule in a group that sets
	// labels would otherwise slip past this check.
	candidate := alertRule
	candidate.Labels = k8s.EffectiveRuleLabels(groupLabelsForRule(pr, prFound, prOptions.GroupName), alertRule.Labels)
	if c.existsUserDefinedRuleWithSameSpec(ctx, candidate) {
		return "", &ConflictError{Message: "alert rule with equivalent spec already exists"}
	}

	if c.isPlatformManagedPrometheusRule(nn) {
		return "", &NotAllowedError{Message: "cannot add user-defined alert rule to a platform-managed PrometheusRule; create an AlertingRule CR instead"}
	}

	if prFound && pr != nil {
		if gitOpsManaged, operatorManaged := k8s.IsExternallyManagedObject(pr); gitOpsManaged {
			return "", &NotAllowedError{Message: "This PrometheusRule is managed by GitOps; create the alert in Git."}
		} else if operatorManaged {
			return "", &NotAllowedError{Message: "This PrometheusRule is managed by an operator; you cannot add alerts to it."}
		}
		// Enforce uniqueness: "true clones" (identical definitions) compute to the same rule ID.
		for _, g := range pr.Spec.Groups {
			for _, r := range g.Rules {
				if r.Alert != "" && alertrule.GetAlertingRuleId(&r) == computedRuleID {
					return "", &ConflictError{Message: "alert rule with exact config already exists"}
				}
			}
		}
	}

	err = c.k8sClient.PrometheusRules().AddRule(ctx, nn, prOptions.GroupName, alertRule)
	if err != nil {
		return "", err
	}

	return computedRuleID, nil
}

// groupLabelsForRule returns the labels of the PrometheusRule group a new
// rule would join. A missing PrometheusRule or group contributes no labels.
func groupLabelsForRule(pr *monitoringv1.PrometheusRule, found bool, groupName string) map[string]string {
	if !found || pr == nil {
		return nil
	}
	for _, g := range pr.Spec.Groups {
		if g.Name == groupName {
			return g.Labels
		}
	}
	return nil
}

// existsUserDefinedRuleWithSameSpec returns true if a rule with an equivalent
// specification already exists in the relabeled rules cache.
func (c *client) existsUserDefinedRuleWithSameSpec(ctx context.Context, candidate monitoringv1.Rule) bool {
	for _, existing := range c.k8sClient.RelabeledRules().List(ctx) {
		if rulesHaveEquivalentSpec(existing, candidate) {
			return true
		}
	}
	return false
}

// rulesHaveEquivalentSpec compares two alert rules for equivalence based on
// expression, duration (for) and non-system labels (excluding openshift_io_* and alertname).
func rulesHaveEquivalentSpec(a, b monitoringv1.Rule) bool {
	if alertrule.NormalizeExpr(a.Expr.String()) != alertrule.NormalizeExpr(b.Expr.String()) {
		return false
	}
	var af, bf string
	if a.For != nil {
		af = string(*a.For)
	}
	if b.For != nil {
		bf = string(*b.For)
	}
	if af != bf {
		return false
	}
	al := filterBusinessLabels(a.Labels)
	bl := filterBusinessLabels(b.Labels)
	if len(al) != len(bl) {
		return false
	}
	for k, v := range al {
		if bl[k] != v {
			return false
		}
	}
	return true
}

// filterBusinessLabels returns labels excluding system/provenance and identity labels.
func filterBusinessLabels(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		if strings.HasPrefix(k, "openshift_io_") || k == managementlabels.AlertNameLabel {
			continue
		}
		out[k] = v
	}
	return out
}
