package management

import (
	"context"
	"errors"
	"fmt"
	"regexp"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"k8s.io/apimachinery/pkg/types"

	"github.com/openshift/monitoring-plugin/pkg/classification"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// arcNamespaceForRule returns the ARC namespace for the given rule's PrometheusRule.
// Platform rules use openshift-monitoring. User-defined workload rules are not
// supported for ARC-based operations because CMO does not process ARCs in the
// user-workload namespace.
func (c *client) arcNamespaceForRule(nn types.NamespacedName) (string, error) {
	if c.isPlatformManagedPrometheusRule(nn) {
		return k8s.ClusterMonitoringNamespace, nil
	}
	return "", &NotAllowedError{
		Message: fmt.Sprintf("ARC-based management is only supported for platform alert rules (%s/%s)", nn.Namespace, nn.Name),
	}
}

// UpdatePlatformAlertRule applies label overrides to a platform alert rule via
// its AlertingRule CR or an AlertRelabelConfig.
func (c *client) UpdatePlatformAlertRule(ctx context.Context, alertRuleId string, alertRule monitoringv1.Rule) error {
	rule, found := c.k8sClient.RelabeledRules().Get(ctx, alertRuleId)
	if !found {
		return &NotFoundError{Resource: "AlertRule", Id: alertRuleId}
	}

	namespace := rule.Labels[k8s.PrometheusRuleLabelNamespace]
	name := rule.Labels[k8s.PrometheusRuleLabelName]
	nn := types.NamespacedName{Namespace: namespace, Name: name}

	arcNamespace, err := c.arcNamespaceForRule(nn)
	if err != nil {
		return err
	}

	// Filter before any further resource is read or ownership checked: a
	// request whose labels are all protected or provenance keys is a no-op,
	// and the preview reports the same request as a writable no-op.
	filteredLabels, err := filterAndValidatePlatformLabelChanges(alertRule.Labels)
	if err != nil {
		return err
	}
	if len(filteredLabels) == 0 {
		return nil
	}

	var prMeta *monitoringv1.PrometheusRule
	if pr, found, err := c.k8sClient.PrometheusRules().Get(ctx, namespace, name); err != nil {
		return err
	} else if found {
		prMeta = pr
	}
	if err := validateGitOpsPreconditions(rule, prMeta); err != nil {
		return err
	}

	originalRule, err := getOriginalPlatformRuleFromPR(prMeta, namespace, name, alertRuleId)
	if err != nil {
		return err
	}

	// Only rules produced by an AlertingRule carry its name. For rules the
	// default AlertingRule does not contain (e.g. Watchdog) the fallback
	// read would fail for callers without AlertingRule read permissions and
	// could never match a rule to update; such rules always route through
	// the AlertRelabelConfig.
	arName := rule.Labels[managementlabels.AlertingRuleLabelName]
	var ar *osmv1.AlertingRule
	var arFound bool
	if arName != "" {
		if fetched, found, arErr := c.getAlertingRule(ctx, arName); arErr != nil {
			return arErr
		} else if found {
			ar, arFound = fetched, true
		}
		if blocked, ok := arGitOpsAllowance(ar, arFound); ok {
			return blocked.Err
		}
	}
	if resolvePlatformLabelRoute(rule, ar, arFound) == platformLabelRouteAlertingRule {
		if allowance := evaluatePlatformUpdateAllowed(
			rule, prMeta, ar, arFound, nil,
			PlatformUpdateTargetAlertingRule, platformMutationLabel,
		); allowance.Err != nil {
			return allowance.Err
		}
		return c.updateAlertingRuleLabels(ctx, ar, originalRule.Alert, alertRuleId, filteredLabels, arName)
	}

	return c.applyLabelChangesViaAlertRelabelConfig(ctx, arcNamespace, alertRuleId, *originalRule, filteredLabels)
}

func filterAndValidatePlatformLabelChanges(labels map[string]string) (map[string]string, error) {
	filtered := make(map[string]string)
	for k, v := range labels {
		if !isProtectedLabel(k) && !isPreviewProvenanceLabel(k) {
			filtered[k] = v
		}
	}
	for k, v := range filtered {
		if v != "" && !classification.ValidatePromLabelName(k) {
			return nil, &ValidationError{
				Message: fmt.Sprintf("invalid label name %q: must be a valid Prometheus label name", k),
			}
		}
		if k == "severity" {
			if v == "" {
				return nil, &NotAllowedError{Message: fmt.Sprintf("label %q cannot be dropped for platform alerts", k)}
			}
			if !isValidSeverity(v) {
				return nil, &ValidationError{Message: fmt.Sprintf("invalid severity %q: must be one of critical|warning|info|none", v)}
			}
		}
	}
	return filtered, nil
}

func (c *client) getAlertingRule(ctx context.Context, name string) (*osmv1.AlertingRule, bool, error) {
	ar, found, err := c.k8sClient.AlertingRules().Get(ctx, name)
	if err != nil {
		return nil, false, fmt.Errorf("failed to get AlertingRule %s: %w", name, err)
	}
	return ar, found, nil
}

// updateAlertingRuleLabels applies already-filtered label overrides directly
// to the rule inside its AlertingRule.
func (c *client) updateAlertingRuleLabels(
	ctx context.Context,
	ar *osmv1.AlertingRule,
	originalAlertName string,
	alertRuleId string,
	filteredLabels map[string]string,
	arName string,
) error {
	groupIdx, alertIdx, found := findAlertIndicesInAlertingRule(ar, originalAlertName)
	if !found {
		return &NotFoundError{
			Resource:       "AlertRule",
			Id:             alertRuleId,
			AdditionalInfo: fmt.Sprintf("alert %q not found in AlertingRule %s", originalAlertName, arName),
		}
	}
	target := &ar.Spec.Groups[groupIdx].Rules[alertIdx]
	if target.Labels == nil {
		target.Labels = map[string]string{}
	}
	for k, v := range filteredLabels {
		if v == "" {
			delete(target.Labels, k)
		} else {
			target.Labels[k] = v
		}
	}
	if err := c.k8sClient.AlertingRules().Update(ctx, *ar); err != nil {
		return fmt.Errorf("failed to update AlertingRule %s: %w", ar.Name, err)
	}
	return nil
}

func findAlertIndicesInAlertingRule(ar *osmv1.AlertingRule, alertName string) (groupIdx, alertIdx int, found bool) {
	for gi := range ar.Spec.Groups {
		for ri := range ar.Spec.Groups[gi].Rules {
			if ar.Spec.Groups[gi].Rules[ri].Alert == alertName {
				return gi, ri, true
			}
		}
	}
	return 0, 0, false
}

// applyLabelChangesViaAlertRelabelConfig persists already-filtered label
// overrides for a platform rule through its AlertRelabelConfig.
func (c *client) applyLabelChangesViaAlertRelabelConfig(ctx context.Context, namespace string, alertRuleId string, originalRule monitoringv1.Rule, filtered map[string]string) error {
	relabeled, found := c.k8sClient.RelabeledRules().Get(ctx, alertRuleId)
	if !found || relabeled.Labels == nil {
		return &NotFoundError{
			Resource:       "AlertRule",
			Id:             alertRuleId,
			AdditionalInfo: "relabeled rule not found or has no labels",
		}
	}
	prName := relabeled.Labels[k8s.PrometheusRuleLabelName]
	arcName := k8s.GetAlertRelabelConfigName(prName, alertRuleId)

	existingArc, found, err := c.k8sClient.AlertRelabelConfigs().Get(ctx, namespace, arcName)
	if err != nil {
		return fmt.Errorf("failed to get AlertRelabelConfig %s/%s: %w", namespace, arcName, err)
	}
	if allowance := evaluatePlatformUpdateAllowed(
		relabeled, nil, nil, false, relabelConfigIfFound(found, existingArc),
		PlatformUpdateTargetAlertRelabelConfig, platformMutationLabel,
	); allowance.Err != nil {
		return allowance.Err
	}

	original := copyStringMap(originalRule.Labels)
	existingOverrides, existingDrops := collectExistingFromARC(found, existingArc)
	existingRuleDrops := getExistingRuleDrops(existingArc, alertRuleId)
	effective := computeEffectiveLabels(original, existingOverrides, existingDrops)

	desired := buildDesiredLabels(effective, filtered)
	nextChanges := buildNextLabelChanges(original, desired)

	if len(nextChanges) == 0 {
		if !found {
			return nil
		}
		if len(existingRuleDrops) > 0 {
			relabelConfigs := buildRelabelConfigs(originalRule.Alert, original, alertRuleId, nil)
			relabelConfigs = appendPreservedRuleDrops(relabelConfigs, existingRuleDrops)
			return upsertAlertRelabelConfig(c.k8sClient, ctx, namespace, arcName, prName, originalRule.Alert, alertRuleId, found, existingArc, relabelConfigs)
		}
		if err := c.k8sClient.AlertRelabelConfigs().Delete(ctx, namespace, arcName); err != nil {
			return fmt.Errorf("failed to delete AlertRelabelConfig %s/%s: %w", namespace, arcName, err)
		}
		return nil
	}

	relabelConfigs := buildRelabelConfigs(originalRule.Alert, original, alertRuleId, nextChanges)
	relabelConfigs = appendPreservedRuleDrops(relabelConfigs, existingRuleDrops)

	return upsertAlertRelabelConfig(c.k8sClient, ctx, namespace, arcName, prName, originalRule.Alert, alertRuleId, found, existingArc, relabelConfigs)
}

func relabelConfigIfFound(found bool, arc *osmv1.AlertRelabelConfig) *osmv1.AlertRelabelConfig {
	if found {
		return arc
	}
	return nil
}

func ensureStampAndDrop(next *[]osmv1.RelabelConfig, stamp osmv1.RelabelConfig, dropCfg osmv1.RelabelConfig, alertRuleId string) bool {
	stampExists := false
	dropExists := false
	for _, rc := range *next {
		if rc.Action == "Replace" && rc.TargetLabel == k8s.AlertRuleLabelId &&
			rc.Regex == stamp.Regex && rc.Replacement == alertRuleId {
			stampExists = true
		}
		if rc.Action == "Drop" && rc.Regex == dropCfg.Regex &&
			len(rc.SourceLabels) == 1 && rc.SourceLabels[0] == k8s.AlertRuleLabelId {
			dropExists = true
		}
	}
	changed := false
	if !stampExists {
		*next = append(*next, stamp)
		changed = true
	}
	if !dropExists {
		*next = append(*next, dropCfg)
		changed = true
	}
	return changed
}

func filterOutDrop(configs []osmv1.RelabelConfig, alertRuleId string) ([]osmv1.RelabelConfig, bool) {
	target := regexp.QuoteMeta(alertRuleId)
	var out []osmv1.RelabelConfig
	removed := false
	for _, rc := range configs {
		if rc.Action == "Drop" && (rc.Regex == target || rc.Regex == alertRuleId) {
			removed = true
			continue
		}
		out = append(out, rc)
	}
	return out, removed
}

func isStampOnly(configs []osmv1.RelabelConfig) bool {
	if len(configs) == 0 {
		return true
	}
	for _, rc := range configs {
		if rc.Action != "Replace" || rc.TargetLabel != k8s.AlertRuleLabelId {
			return false
		}
	}
	return true
}

// DropAlertRule disables an alert rule by creating an AlertRelabelConfig with a
// Drop action for the given rule ID. Only supported for platform alert rules.
func (c *client) DropAlertRule(ctx context.Context, alertRuleId string) error {
	relabeled, found := c.k8sClient.RelabeledRules().Get(ctx, alertRuleId)
	if !found || relabeled.Labels == nil {
		return &NotFoundError{Resource: "AlertRule", Id: alertRuleId}
	}

	namespace := relabeled.Labels[k8s.PrometheusRuleLabelNamespace]
	name := relabeled.Labels[k8s.PrometheusRuleLabelName]
	nn := types.NamespacedName{Namespace: namespace, Name: name}

	arcNamespace, err := c.arcNamespaceForRule(nn)
	if err != nil {
		return err
	}

	pr, prFound, prErr := c.k8sClient.PrometheusRules().Get(ctx, namespace, name)
	if prErr != nil {
		return fmt.Errorf("failed to get PrometheusRule %s/%s: %w", namespace, name, prErr)
	}
	if !prFound {
		return &NotFoundError{Resource: "PrometheusRule", Id: alertRuleId}
	}

	originalRule, err := getOriginalPlatformRuleFromPR(pr, namespace, name, alertRuleId)
	if err != nil {
		return err
	}

	// Only rules produced by an AlertingRule carry its name; the drop
	// preconditions consult the AlertingRule only for such rules, so skip
	// the read (and the default-name fallback) for built-in rules like
	// Watchdog that the default AlertingRule does not contain.
	var ar *osmv1.AlertingRule
	if arName := relabeled.Labels[managementlabels.AlertingRuleLabelName]; arName != "" {
		if fetched, arFound, arErr := c.getAlertingRule(ctx, arName); arErr != nil {
			return arErr
		} else if arFound {
			ar = fetched
		}
	}

	arcName := k8s.GetAlertRelabelConfigName(name, alertRuleId)

	existingArc, arcExists, err := c.k8sClient.AlertRelabelConfigs().Get(ctx, arcNamespace, arcName)
	if err != nil {
		return fmt.Errorf("failed to get AlertRelabelConfig %s/%s: %w", arcNamespace, arcName, err)
	}
	if err := validateDropRestorePreconditions(relabeled, pr, ar, relabelConfigIfFound(arcExists, existingArc)); err != nil {
		return err
	}

	original := copyStringMap(originalRule.Labels)
	stampOnly := buildRelabelConfigs(originalRule.Alert, original, alertRuleId, nil)
	var stamp osmv1.RelabelConfig
	if len(stampOnly) > 0 {
		stamp = stampOnly[0]
	}

	dropCfg := osmv1.RelabelConfig{
		SourceLabels: []osmv1.LabelName{k8s.AlertRuleLabelId},
		Regex:        regexp.QuoteMeta(alertRuleId),
		Action:       "Drop",
	}

	var next []osmv1.RelabelConfig
	if arcExists && existingArc != nil {
		next = append(next, existingArc.Spec.Configs...)
	}

	changed := ensureStampAndDrop(&next, stamp, dropCfg, alertRuleId)

	if !changed {
		return nil
	}

	return upsertAlertRelabelConfig(c.k8sClient, ctx, arcNamespace, arcName, name, originalRule.Alert, alertRuleId, arcExists, existingArc, next)
}

// RestoreAlertRule re-enables a previously dropped alert rule by removing its
// Drop action from the AlertRelabelConfig. Only supported for platform alert rules.
func (c *client) RestoreAlertRule(ctx context.Context, alertRuleId string) error {
	relabeled, found := c.k8sClient.RelabeledRules().Get(ctx, alertRuleId)
	var existingArc *osmv1.AlertRelabelConfig
	var arcName string
	var arcNamespace string
	var err error
	if found && relabeled.Labels != nil {
		namespace := relabeled.Labels[k8s.PrometheusRuleLabelNamespace]
		name := relabeled.Labels[k8s.PrometheusRuleLabelName]
		nn := types.NamespacedName{Namespace: namespace, Name: name}
		arcNamespace, err = c.arcNamespaceForRule(nn)
		if err != nil {
			return err
		}
		arcName = k8s.GetAlertRelabelConfigName(name, alertRuleId)
		var arcExists bool
		existingArc, arcExists, err = c.k8sClient.AlertRelabelConfigs().Get(ctx, arcNamespace, arcName)
		if err != nil {
			return fmt.Errorf("failed to get AlertRelabelConfig %s/%s: %w", arcNamespace, arcName, err)
		}
		if !arcExists || existingArc == nil {
			return nil
		}

		var pr *monitoringv1.PrometheusRule
		if fetched, prFound, prErr := c.k8sClient.PrometheusRules().Get(ctx, namespace, name); prErr != nil {
			return fmt.Errorf("failed to get PrometheusRule %s/%s: %w", namespace, name, prErr)
		} else if prFound {
			pr = fetched
		}

		// Only rules produced by an AlertingRule carry its name; the restore
		// preconditions consult the AlertingRule only for such rules, so
		// skip the read (and the default-name fallback) for built-in rules
		// like Watchdog that the default AlertingRule does not contain.
		var ar *osmv1.AlertingRule
		if arName := relabeled.Labels[managementlabels.AlertingRuleLabelName]; arName != "" {
			if fetched, arFound, arErr := c.getAlertingRule(ctx, arName); arErr != nil {
				return arErr
			} else if arFound {
				ar = fetched
			}
		}
		if err := validateDropRestorePreconditions(relabeled, pr, ar, existingArc); err != nil {
			return err
		}
	} else {
		// Dropped rules may not appear in the relabeled rules cache because
		// the Drop action suppresses them from Prometheus results. Fall back
		// to scanning ARCs by annotation to locate the one to restore.
		var findErr error
		existingArc, arcName, findErr = c.findARCByAlertRuleID(ctx, alertRuleId)
		if findErr != nil {
			return findErr
		}
		if existingArc == nil {
			return nil
		}
		arcNamespace = k8s.ClusterMonitoringNamespace
		// The dropped rule is absent from the relabeled cache, so resolve
		// the source PrometheusRule from the ARC to apply the same
		// ownership check as the cache-present path. An unresolvable source
		// (deleted PrometheusRule, edited rule ID, or ambiguous match) is
		// not fatal: the ARC below still carries the ownership check, and
		// the restore must be able to remove a Drop config whose source
		// rule has since disappeared.
		var sourcePR *monitoringv1.PrometheusRule
		if prName := existingArc.Labels[managementlabels.ARCLabelPrometheusRuleNameKey]; prName != "" {
			resolved, srcErr := c.resolveDroppedRuleSourcePR(ctx, prName, alertRuleId)
			var sourcePRNotFound *NotFoundError
			var sourcePRConflict *ConflictError
			if srcErr != nil && !errors.As(srcErr, &sourcePRNotFound) && !errors.As(srcErr, &sourcePRConflict) {
				return srcErr
			}
			sourcePR = resolved
		}
		if err := validateDropRestorePreconditions(monitoringv1.Rule{}, sourcePR, nil, existingArc); err != nil {
			return err
		}
	}

	filtered, removed := filterOutDrop(existingArc.Spec.Configs, alertRuleId)

	if !removed {
		return nil
	}

	if len(filtered) == 0 || isStampOnly(filtered) {
		if err := c.k8sClient.AlertRelabelConfigs().Delete(ctx, arcNamespace, arcName); err != nil {
			return fmt.Errorf("failed to delete AlertRelabelConfig %s/%s: %w", arcNamespace, arcName, err)
		}
		return nil
	}

	arc := existingArc.DeepCopy()
	arc.Spec = osmv1.AlertRelabelConfigSpec{Configs: filtered}
	if arc.Annotations == nil {
		arc.Annotations = map[string]string{}
	}
	arc.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey] = alertRuleId

	if err := c.k8sClient.AlertRelabelConfigs().Update(ctx, *arc); err != nil {
		return fmt.Errorf("failed to update AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
	}
	return nil
}

// findARCByAlertRuleID searches for an ARC by its alert-rule-id annotation in
// the platform monitoring namespace.
func (c *client) findARCByAlertRuleID(ctx context.Context, alertRuleId string) (*osmv1.AlertRelabelConfig, string, error) {
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, k8s.ClusterMonitoringNamespace)
	if err != nil {
		return nil, "", fmt.Errorf("failed to list AlertRelabelConfigs in %s: %w", k8s.ClusterMonitoringNamespace, err)
	}
	for i := range arcs {
		arc := arcs[i]
		if arc.Annotations == nil || arc.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey] != alertRuleId {
			continue
		}
		// The informer list runs with the service account. Re-read the ARC
		// through the manager GET so the caller's read permissions are
		// enforced before its contents are used for the preview.
		authorized, found, err := c.k8sClient.AlertRelabelConfigs().Get(ctx, arc.Namespace, arc.Name)
		if err != nil {
			return nil, "", fmt.Errorf("failed to get AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
		}
		if !found {
			// The ARC was removed between the list and the read; treat it as
			// absent rather than failing the request.
			return nil, "", nil
		}
		return authorized, arc.Name, nil
	}
	return nil, "", nil
}
