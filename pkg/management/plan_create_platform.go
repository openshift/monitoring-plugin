package management

import (
	"context"
	"fmt"
	"strings"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/util/retry"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/classification"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

const (
	defaultAlertingRuleName  = "platform-alert-rules"
	defaultPlatformGroupName = "platform-alert-rules"
)

type createPlatformPlan struct {
	computedRuleID string
	osmRule        osmv1.Rule
	groupName      string
	groupIdx       int
	existingAR     *osmv1.AlertingRule
	arExists       bool
	writable       bool
	managedBy      *ManagementSource
}

func (c *client) planCreatePlatformAlertRule(ctx context.Context, alertRule monitoringv1.Rule) (*createPlatformPlan, error) {
	if err := validateAlertRuleInputs(alertRule); err != nil {
		return nil, err
	}
	// The platform AlertingRule API has no keepFiringFor field, so a set
	// value would be silently dropped by toOSMRule; reject it instead.
	if alertRule.KeepFiringFor != nil {
		return nil, &ValidationError{
			Message: "keepFiringFor is not supported for platform alert rules",
		}
	}

	computedRuleID := alertrule.GetAlertingRuleId(&alertRule)
	osmRule := toOSMRule(ruleWithStampedID(alertRule, computedRuleID))

	existing, found, err := c.k8sClient.AlertingRules().Get(ctx, defaultAlertingRuleName)
	if err != nil {
		return nil, fmt.Errorf("failed to get AlertingRule %s: %w", defaultAlertingRuleName, err)
	}

	managedBy := (*ManagementSource)(nil)
	writable := true
	groupIdx := 0
	duplicateName := false
	if found && existing != nil {
		managedBy = managedByFromObject(existing)
		writable = managedBy == nil
		groupFound := false
		for i, g := range existing.Spec.Groups {
			if g.Name != defaultPlatformGroupName {
				continue
			}
			groupIdx = i
			groupFound = true
			for _, r := range g.Rules {
				if r.Alert == osmRule.Alert {
					duplicateName = true
				}
			}
			break
		}
		if !groupFound {
			groupIdx = len(existing.Spec.Groups)
		}
	}

	// Duplicate conflicts are only meaningful when the create can proceed:
	// for a managed AlertingRule, previews report writable=false with
	// managedBy and execute rejects with NotAllowed, matching the behavior
	// the ownership model promises. addRuleToGroup still enforces the
	// in-group name conflict at execution time.
	if writable {
		if _, found := c.k8sClient.RelabeledRules().Get(ctx, computedRuleID); found {
			return nil, &ConflictError{Message: "alert rule with exact config already exists"}
		}
		if duplicateName {
			return nil, &ConflictError{
				Message: fmt.Sprintf("alert rule %q already exists in group %q", osmRule.Alert, defaultPlatformGroupName),
			}
		}
	}

	return &createPlatformPlan{
		computedRuleID: computedRuleID,
		osmRule:        osmRule,
		groupName:      defaultPlatformGroupName,
		groupIdx:       groupIdx,
		existingAR:     existing,
		arExists:       found,
		writable:       writable,
		managedBy:      managedBy,
	}, nil
}

func (p *createPlatformPlan) toRuleChangePlan() (*RuleChangePlan, error) {
	rule := osmRuleToMonitoringV1(p.osmRule)
	desiredAR := buildDesiredAlertingRuleWithAddedRule(p.existingAR, p.groupName, p.groupIdx, p.osmRule)
	desiredAR.Namespace = k8s.ClusterMonitoringNamespace
	desiredAR.Name = defaultAlertingRuleName
	desiredObject, err := alertingRuleToObject(desiredAR)
	if err != nil {
		return nil, err
	}
	return buildCreateRuleChangePlan(
		p.writable,
		p.managedBy,
		alertingRuleRef(k8s.ClusterMonitoringNamespace, defaultAlertingRuleName),
		rule,
		desiredObject,
	), nil
}

func osmRuleToMonitoringV1(r osmv1.Rule) monitoringv1.Rule {
	rule := monitoringv1.Rule{
		Alert:       r.Alert,
		Expr:        r.Expr,
		Labels:      r.Labels,
		Annotations: r.Annotations,
	}
	if r.For != "" {
		d := monitoringv1.Duration(r.For)
		rule.For = &d
	}
	return rule
}

func enforceCreatePlatformWritable(plan *createPlatformPlan) error {
	if plan.writable {
		return nil
	}
	if plan.managedBy == nil {
		return &NotAllowedError{Message: "cannot create alert rule in the target AlertingRule"}
	}
	switch *plan.managedBy {
	case ManagedByGitOps:
		return &NotAllowedError{Message: "The AlertingRule is managed by GitOps; create the alert in Git."}
	case ManagedByOperator:
		return &NotAllowedError{Message: "This AlertingRule is managed by an operator; you cannot add alerts to it."}
	default:
		return &NotAllowedError{Message: "cannot create alert rule in the target AlertingRule"}
	}
}

func (c *client) executeCreatePlatformPlan(ctx context.Context, plan *createPlatformPlan) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		existing, found, getErr := c.k8sClient.AlertingRules().Get(ctx, defaultAlertingRuleName)
		if getErr != nil {
			return fmt.Errorf("failed to get AlertingRule %s: %w", defaultAlertingRuleName, getErr)
		}
		if found {
			// Re-check ownership on every attempt: the AlertingRule may have
			// become externally managed after the plan was computed, e.g.
			// between a conflict and this retry.
			if gitOpsManaged, operatorManaged := k8s.IsExternallyManagedObject(existing); gitOpsManaged {
				return &NotAllowedError{Message: "The AlertingRule is managed by GitOps; create the alert in Git."}
			} else if operatorManaged {
				return &NotAllowedError{Message: "This AlertingRule is managed by an operator; you cannot add alerts to it."}
			}
			updated := existing.DeepCopy()
			if addErr := addRuleToGroup(&updated.Spec, plan.groupName, plan.osmRule); addErr != nil {
				return addErr
			}
			if updateErr := c.k8sClient.AlertingRules().Update(ctx, *updated); updateErr != nil {
				return fmt.Errorf("failed to update AlertingRule %s: %w", defaultAlertingRuleName, updateErr)
			}
			return nil
		}

		ar := osmv1.AlertingRule{
			ObjectMeta: metav1.ObjectMeta{
				Name:      defaultAlertingRuleName,
				Namespace: k8s.ClusterMonitoringNamespace,
			},
			Spec: osmv1.AlertingRuleSpec{
				Groups: []osmv1.RuleGroup{{
					Name:  plan.groupName,
					Rules: []osmv1.Rule{plan.osmRule},
				}},
			},
		}
		if _, createErr := c.k8sClient.AlertingRules().Create(ctx, ar); createErr != nil {
			return fmt.Errorf("failed to create AlertingRule %s: %w", defaultAlertingRuleName, createErr)
		}
		return nil
	})
}

func validateAlertRuleInputs(alertRule monitoringv1.Rule) error {
	alertName := strings.TrimSpace(alertRule.Alert)
	if alertName == "" {
		return &ValidationError{Message: "alert name is required"}
	}

	if strings.TrimSpace(alertRule.Expr.String()) == "" {
		return &ValidationError{Message: "expr is required"}
	}

	for name := range alertRule.Labels {
		if !classification.ValidatePromLabelName(name) {
			return &ValidationError{
				Message: fmt.Sprintf("invalid label name %q: must be a valid Prometheus label name", name),
			}
		}
	}

	if v, ok := alertRule.Labels["severity"]; ok && !isValidSeverity(v) {
		return &ValidationError{Message: fmt.Sprintf("invalid severity %q: must be one of critical|warning|info|none", v)}
	}

	return nil
}

func addRuleToGroup(spec *osmv1.AlertingRuleSpec, groupName string, rule osmv1.Rule) error {
	for i := range spec.Groups {
		if spec.Groups[i].Name != groupName {
			continue
		}
		for _, existing := range spec.Groups[i].Rules {
			if existing.Alert == rule.Alert {
				return &ConflictError{Message: fmt.Sprintf("alert rule %q already exists in group %q", rule.Alert, groupName)}
			}
		}
		spec.Groups[i].Rules = append(spec.Groups[i].Rules, rule)
		return nil
	}
	spec.Groups = append(spec.Groups, osmv1.RuleGroup{
		Name:  groupName,
		Rules: []osmv1.Rule{rule},
	})
	return nil
}

func toOSMRule(rule monitoringv1.Rule) osmv1.Rule {
	osmRule := osmv1.Rule{
		Alert:       rule.Alert,
		Expr:        rule.Expr,
		Labels:      rule.Labels,
		Annotations: rule.Annotations,
	}

	if rule.For != nil {
		osmRule.For = osmv1.Duration(*rule.For)
	}

	return osmRule
}

func ruleWithStampedID(alertRule monitoringv1.Rule, ruleID string) monitoringv1.Rule {
	prepared := alertRule
	prepared.Labels = copyStringMap(alertRule.Labels)
	prepared.Labels[k8s.AlertRuleLabelId] = ruleID
	return prepared
}
