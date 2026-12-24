package management

import (
	"context"
	"fmt"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

func notAllowedGitOpsEdit() error {
	return &NotAllowedError{Message: "This alert is managed by GitOps; edit it in Git."}
}

// writableRelabeledRule resolves an alert-rule ID for a write, refusing
// entries whose same-ID copies carry different effective labels: the
// content-based ID ignores group defaults, so such copies are not
// interchangeable and an ID-scoped change cannot safely represent their
// different labels. Restore is exempt because it only removes the plugin's
// own ID-scoped drop stamps and writes no PrometheusRule; GET omits the
// writable ID for these entries so they normally never reach a write path.
func (c *client) writableRelabeledRule(ctx context.Context, alertRuleId string) (k8s.CachedRule, error) {
	rule, found := c.k8sClient.RelabeledRules().GetEntry(ctx, alertRuleId)
	if !found {
		return k8s.CachedRule{}, &NotFoundError{Resource: "AlertRule", Id: alertRuleId}
	}
	if rule.AmbiguousClone {
		return k8s.CachedRule{}, &ConflictError{Message: fmt.Sprintf("cannot write alert rule %s: the same rule content is defined by several PrometheusRules with different group labels, so the change cannot be tied to one of them; edit the PrometheusRule that should change", alertRuleId)}
	}
	return rule, nil
}
func notAllowedGitOpsRemove() error {
	return &NotAllowedError{Message: "This alert is managed by GitOps; remove it in Git."}
}
func notAllowedOperatorUpdate() error {
	return &NotAllowedError{Message: "This alert is managed by an operator; it can't be updated and can only be silenced."}
}
func notAllowedOperatorDelete() error {
	return &NotAllowedError{Message: "This alert is managed by an operator; it can't be deleted and can only be silenced."}
}

func isRuleManagedByGitOpsLabel(relabeled monitoringv1.Rule) bool {
	if relabeled.Labels == nil {
		return false
	}
	return relabeled.Labels[managementlabels.RuleManagedByLabel] == managementlabels.ManagedByGitOps
}

func isRuleManagedByOperator(relabeled monitoringv1.Rule) bool {
	return relabeled.Labels != nil && relabeled.Labels[managementlabels.RuleManagedByLabel] == managementlabels.ManagedByOperator
}

func validateUserDeletePreconditions(relabeled monitoringv1.Rule) error {
	if isRuleManagedByGitOpsLabel(relabeled) {
		return notAllowedGitOpsRemove()
	}
	if isRuleManagedByOperator(relabeled) {
		return notAllowedOperatorDelete()
	}
	return nil
}

func validateUserUpdatePreconditions(relabeled monitoringv1.Rule, pr *monitoringv1.PrometheusRule) error {
	if isRuleManagedByGitOpsLabel(relabeled) {
		return notAllowedGitOpsEdit()
	}
	if isRuleManagedByOperator(relabeled) {
		return notAllowedOperatorUpdate()
	}
	if pr != nil {
		if gitOpsManaged, operatorManaged := k8s.IsExternallyManagedObject(pr); gitOpsManaged {
			return notAllowedGitOpsEdit()
		} else if operatorManaged {
			return notAllowedOperatorUpdate()
		}
	}
	return nil
}

func validatePlatformDeletePreconditions(ar *osmv1.AlertingRule) error {
	if ar != nil {
		if gitOpsManaged, operatorManaged := k8s.IsExternallyManagedObject(ar); gitOpsManaged {
			return notAllowedGitOpsRemove()
		} else if operatorManaged {
			return notAllowedOperatorDelete()
		}
	}
	return nil
}

// validateGitOpsPreconditions checks only GitOps-related constraints on the
// rule and its parent PrometheusRule. Used by UpdatePlatformAlertRule before
// the ARC is fetched — operator-managed rules are allowed to proceed because
// the ARC path handles them.
func validateGitOpsPreconditions(relabeled monitoringv1.Rule, pr *monitoringv1.PrometheusRule) error {
	if isRuleManagedByGitOpsLabel(relabeled) {
		return notAllowedGitOpsEdit()
	}
	if pr != nil {
		if gitOpsManaged, _ := k8s.IsExternallyManagedObject(pr); gitOpsManaged {
			return notAllowedGitOpsEdit()
		}
	}
	return nil
}

func validatePlatformUpdatePreconditions(relabeled monitoringv1.Rule, pr *monitoringv1.PrometheusRule, arc *osmv1.AlertRelabelConfig) error {
	if err := validateGitOpsPreconditions(relabeled, pr); err != nil {
		return err
	}
	// Operator-managed rules are intentionally allowed to reach this point.
	// The ARC path modifies a separate AlertRelabelConfig resource, not the
	// operator-managed PrometheusRule/AlertingRule, so the operator won't
	// reconcile away changes. Only the ARC itself is checked.
	if arc != nil {
		if gitOpsManaged, operatorManaged := k8s.IsExternallyManagedObject(arc); gitOpsManaged {
			return notAllowedGitOpsEdit()
		} else if operatorManaged {
			return notAllowedOperatorUpdate()
		}
	}
	return nil
}

// validateDropRestorePreconditions checks whether a drop/restore operation is
// allowed. Unlike label updates, drops ARE permitted for operator-managed rules
// (that's the mechanism to suppress them). Only GitOps management blocks drops.
func validateDropRestorePreconditions(relabeled monitoringv1.Rule, pr *monitoringv1.PrometheusRule, ar *osmv1.AlertingRule, arc *osmv1.AlertRelabelConfig) error {
	if isRuleManagedByGitOpsLabel(relabeled) {
		return notAllowedGitOpsEdit()
	}
	if pr != nil {
		if gitOpsManaged, _ := k8s.IsExternallyManagedObject(pr); gitOpsManaged {
			return notAllowedGitOpsEdit()
		}
	}
	if ar != nil {
		if gitOpsManaged, _ := k8s.IsExternallyManagedObject(ar); gitOpsManaged {
			return notAllowedGitOpsEdit()
		}
	}
	if arc != nil {
		if gitOpsManaged, _ := k8s.IsExternallyManagedObject(arc); gitOpsManaged {
			return notAllowedGitOpsEdit()
		}
	}
	return nil
}
