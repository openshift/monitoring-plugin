package management

import (
	"context"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"
	"k8s.io/apimachinery/pkg/types"

	"github.com/openshift/monitoring-plugin/pkg/alert_rule"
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

	arName := rule.Labels[managementlabels.AlertingRuleLabelName]
	if arName == "" {
		arName = defaultAlertingRuleName
	}
	ar, arFound, arErr := c.getAlertingRule(ctx, arName)
	if arErr != nil {
		return arErr
	}
	if arFound && ar != nil {
		if gitOpsManaged, operatorManaged := k8s.IsExternallyManagedObject(ar); gitOpsManaged {
			return notAllowedGitOpsEdit()
		} else if operatorManaged {
			return c.applyLabelChangesViaAlertRelabelConfig(ctx, arcNamespace, alertRuleId, *originalRule, ruleGroupLabels(prMeta, originalRule), alertRule.Labels)
		}
		return c.updateAlertingRuleLabels(ctx, ar, originalRule.Alert, alertRuleId, alertRule.Labels, arName)
	}

	return c.applyLabelChangesViaAlertRelabelConfig(ctx, arcNamespace, alertRuleId, *originalRule, ruleGroupLabels(prMeta, originalRule), alertRule.Labels)
}

func filterAndValidatePlatformLabelChanges(labels map[string]string) (map[string]string, error) {
	filtered := make(map[string]string)
	for k, v := range labels {
		if !isProtectedLabel(k) {
			filtered[k] = v
		}
	}
	for k, v := range filtered {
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

func (c *client) updateAlertingRuleLabels(
	ctx context.Context,
	ar *osmv1.AlertingRule,
	originalAlertName string,
	alertRuleId string,
	rawLabels map[string]string,
	arName string,
) error {
	filteredLabels, err := filterAndValidatePlatformLabelChanges(rawLabels)
	if err != nil {
		return err
	}
	target, found := findAlertByNameInAlertingRule(ar, originalAlertName)
	if !found || target == nil {
		return &NotFoundError{
			Resource:       "AlertRule",
			Id:             alertRuleId,
			AdditionalInfo: fmt.Sprintf("alert %q not found in AlertingRule %s", originalAlertName, arName),
		}
	}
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

func findAlertByNameInAlertingRule(ar *osmv1.AlertingRule, alertName string) (*osmv1.Rule, bool) {
	for gi := range ar.Spec.Groups {
		for ri := range ar.Spec.Groups[gi].Rules {
			r := &ar.Spec.Groups[gi].Rules[ri]
			if r.Alert == alertName {
				return r, true
			}
		}
	}
	return nil, false
}

func (c *client) applyLabelChangesViaAlertRelabelConfig(ctx context.Context, namespace string, alertRuleId string, originalRule monitoringv1.Rule, groupLabels map[string]string, rawLabels map[string]string) error {
	filtered, err := filterAndValidatePlatformLabelChanges(rawLabels)
	if err != nil {
		return err
	}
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
	if err := validatePlatformUpdatePreconditions(relabeled, nil, relabelConfigIfFound(found, existingArc)); err != nil {
		return err
	}

	original := copyStringMap(originalRule.Labels)
	existingOverrides, existingDrops := collectExistingFromARC(found, existingArc)
	existingRuleDrops := getExistingRuleDrops(existingArc, alertRuleId)
	effective := computeEffectiveLabels(original, existingOverrides, existingDrops)

	if len(filtered) == 0 {
		return nil
	}

	// The stamp must pin the ID to the alerts Prometheus actually fires,
	// which carry group defaults merged into the rule labels. Building it
	// from rule-level labels alone could widen it to same-alertname peers.
	stampLabels := stampEligibleLabels(k8s.EffectiveRuleLabels(groupLabels, originalRule.Labels))
	stamp := buildRuleStamp(originalRule.Alert, stampLabels, alertRuleId)

	desired := buildDesiredLabels(effective, filtered)
	nextChanges := buildNextLabelChanges(original, desired)

	if len(nextChanges) == 0 {
		if !found {
			return nil
		}
		if len(existingRuleDrops) > 0 {
			relabelConfigs := []osmv1.RelabelConfig{stamp}
			relabelConfigs = appendPreservedRuleDrops(relabelConfigs, existingRuleDrops)
			return upsertAlertRelabelConfig(c.k8sClient, ctx, namespace, arcName, prName, originalRule.Alert, alertRuleId, found, existingArc, relabelConfigs)
		}
		if err := c.k8sClient.AlertRelabelConfigs().Delete(ctx, namespace, arcName); err != nil {
			return fmt.Errorf("failed to delete AlertRelabelConfig %s/%s: %w", namespace, arcName, err)
		}
		return nil
	}

	relabelConfigs := append([]osmv1.RelabelConfig{stamp}, buildLabelChangeConfigs(alertRuleId, nextChanges)...)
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
	// Replace prior stamps rather than leaving a broader matcher active.
	configs := []osmv1.RelabelConfig{stamp}
	for _, rc := range *next {
		if rc.Action == "Replace" && rc.TargetLabel == k8s.AlertRuleLabelId && rc.Replacement == alertRuleId {
			continue
		}
		if rc.Action == "Drop" && rc.Regex == dropCfg.Regex &&
			len(rc.SourceLabels) == 1 && rc.SourceLabels[0] == k8s.AlertRuleLabelId {
			continue
		}
		configs = append(configs, rc)
	}
	configs = append(configs, dropCfg)
	changed := !reflect.DeepEqual(configs, *next)
	*next = configs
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

	// Platform-only: arcNamespaceForRule returned successfully above.
	arName := relabeled.Labels[managementlabels.AlertingRuleLabelName]
	if arName == "" {
		arName = defaultAlertingRuleName
	}
	var ar *osmv1.AlertingRule
	if fetched, arFound, arErr := c.getAlertingRule(ctx, arName); arErr != nil {
		return arErr
	} else if arFound {
		ar = fetched
	}

	arcName := k8s.GetAlertRelabelConfigName(name, alertRuleId)

	existingArc, arcExists, err := c.k8sClient.AlertRelabelConfigs().Get(ctx, arcNamespace, arcName)
	if err != nil {
		return fmt.Errorf("failed to get AlertRelabelConfig %s/%s: %w", arcNamespace, arcName, err)
	}
	if err := validateDropRestorePreconditions(relabeled, pr, ar, relabelConfigIfFound(arcExists, existingArc)); err != nil {
		return err
	}

	stamp, err := c.platformDropStamp(ctx, pr, originalRule, alertRuleId, arcNamespace, arcName)
	if err != nil {
		return err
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
	if !ensureStampAndDrop(&next, stamp, dropCfg, alertRuleId) {
		return nil
	}
	return upsertAlertRelabelConfig(c.k8sClient, ctx, arcNamespace, arcName, name, originalRule.Alert, alertRuleId, arcExists, existingArc, next)
}

// platformDropStamp verifies the selector against the full platform inventory,
// not the ID-indexed cache (which deliberately omits duplicate IDs).
func (c *client) platformDropStamp(ctx context.Context, pr *monitoringv1.PrometheusRule, target *monitoringv1.Rule, id, arcNamespace, arcName string) (osmv1.RelabelConfig, error) {
	// Templates are expanded on firing alerts, and ";" separates matcher
	// fields. Use only literal, unambiguous fields in the stamp.
	original := stampEligibleLabels(k8s.EffectiveRuleLabels(ruleGroupLabels(pr, target), target.Labels))
	stamp := buildRuleStamp(target.Alert, original, id)
	inventory, err := c.k8sClient.PrometheusRules().List()
	if err != nil {
		return osmv1.RelabelConfig{}, fmt.Errorf("list platform rules before drop: %w", err)
	}
	// Use the authorized, freshly fetched target CR, including its siblings.
	inventory = slices.DeleteFunc(inventory, func(other monitoringv1.PrometheusRule) bool {
		return other.Namespace == pr.Namespace && other.Name == pr.Name
	})
	inventory = append(inventory, *pr)
	// The relabeled-rule cache keeps one entry per computed ID, and the ID
	// excludes group labels, so several platform rules can share an ID. A
	// shared entry cannot be tied to one peer, which would make the peer's
	// post-relabel labels unverifiable.
	sharedIDs := make(map[string]int)
	for _, other := range inventory {
		if !c.k8sClient.Namespace().IsClusterMonitoringNamespace(other.Namespace) {
			continue
		}
		for _, group := range other.Spec.Groups {
			for i := range group.Rules {
				sharedIDs[alertrule.GetAlertingRuleId(&group.Rules[i])]++
			}
		}
	}
	for _, other := range inventory {
		if !c.k8sClient.Namespace().IsClusterMonitoringNamespace(other.Namespace) {
			continue
		}
		for _, group := range other.Spec.Groups {
			for i := range group.Rules {
				peer := &group.Rules[i]
				if peer == target || peer.Alert != target.Alert {
					continue
				}
				peerLabels := k8s.EffectiveRuleLabels(group.Labels, peer.Labels)
				// The peer's own AlertRelabelConfig may already have run where
				// this stamp lands in the merged secret, so the stamp must stay
				// distinct from the peer's post-relabel labels too, not only
				// its CR labels.
				peerID := alertrule.GetAlertingRuleId(peer)
				if sharedIDs[peerID] > 1 {
					return osmv1.RelabelConfig{}, &ConflictError{Message: "cannot drop: another platform rule shares its alert-rule ID with a different rule"}
				}
				cachedPeer, peerCached := c.k8sClient.RelabeledRules().Get(ctx, peerID)
				if !peerCached {
					return osmv1.RelabelConfig{}, &ConflictError{Message: "cannot drop: another platform rule is not in the relabeled-rule cache"}
				}
				// The entry may also be stale or belong to a same-ID user
				// workload rule; either way it does not describe this peer.
				if cachedPeer.Labels[k8s.PrometheusRuleLabelNamespace] != other.Namespace ||
					cachedPeer.Labels[k8s.PrometheusRuleLabelName] != other.Name {
					return osmv1.RelabelConfig{}, &ConflictError{Message: "cannot drop: relabeled-rule cache entry for another platform rule belongs to a different PrometheusRule"}
				}
				peerPost := filterBusinessLabels(cachedPeer.Labels)
				distinct := slices.ContainsFunc(stamp.SourceLabels[1:], func(label osmv1.LabelName) bool {
					l := string(label)
					v, ok := peerLabels[l]
					// A missing label could come from the peer's expression.
					if !ok || strings.Contains(v, "{{") || v == original[l] {
						return false
					}
					// The label must differ at both ends of the peer's own
					// relabeling: an override that equalizes it in the merged
					// secret would let the stamp hit the peer.
					pv, pok := peerPost[l]
					return pok && !strings.Contains(pv, "{{") && pv != original[l]
				})
				if !distinct || ruleMatchesAlertRuleID(*peer, id) {
					return osmv1.RelabelConfig{}, &ConflictError{Message: "cannot drop: another platform rule cannot be distinguished by its ID or alert labels"}
				}
			}
		}
	}
	// Foreign configs can stamp this ID onto a peer even when the peer is
	// label-distinct; the checks above cannot see that.
	if err := c.checkForeignIDStamps(ctx, inventory, target, id, arcNamespace, arcName); err != nil {
		return osmv1.RelabelConfig{}, err
	}
	return stamp, nil
}

// checkForeignIDStamps rejects the drop when an AlertRelabelConfig other than
// the target's own would stamp the target's ID onto a different platform
// rule's alerts. Such configs survive rule edits: an orphan left by a rule
// that moved PrometheusRules is never garbage-collected while the rule ID
// stays live, and GitOps-managed configs are never touched. The drop's Drop
// action would suppress every alert they stamp. The target's own
// AlertRelabelConfig is excluded because this drop rewrites its stamps.
// The relabeled-rule cache cannot reveal the overlap: collectAlerts
// overwrites each cached rule's ID label with its computed ID.
func (c *client) checkForeignIDStamps(ctx context.Context, inventory []monitoringv1.PrometheusRule, target *monitoringv1.Rule, id, arcNamespace, arcName string) error {
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, "")
	if err != nil {
		return fmt.Errorf("list AlertRelabelConfigs before drop: %w", err)
	}
	type foreignStamp struct {
		cfg *relabel.Config
		arc string
	}
	var stamps []foreignStamp
	for i := range arcs {
		arc := &arcs[i]
		if arc.Namespace == arcNamespace && arc.Name == arcName {
			continue
		}
		for _, cfg := range arc.Spec.Configs {
			if cfg.Action != "Replace" || cfg.TargetLabel != k8s.AlertRuleLabelId || cfg.Replacement != id {
				continue
			}
			promCfg, err := toPromRelabelConfig(cfg)
			if err != nil {
				return fmt.Errorf("invalid relabel config in AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
			}
			stamps = append(stamps, foreignStamp{cfg: promCfg, arc: arc.Namespace + "/" + arc.Name})
		}
	}
	if len(stamps) == 0 {
		return nil
	}
	for _, other := range inventory {
		if !c.k8sClient.Namespace().IsClusterMonitoringNamespace(other.Namespace) {
			continue
		}
		for _, group := range other.Spec.Groups {
			for i := range group.Rules {
				peer := &group.Rules[i]
				if peer == target || peer.Alert == "" {
					continue
				}
				peerLabels := k8s.EffectiveRuleLabels(group.Labels, peer.Labels)
				peerLabels[managementlabels.AlertNameLabel] = peer.Alert
				for _, stamp := range stamps {
					lb := labels.NewBuilder(labels.FromMap(peerLabels))
					_ = relabel.ProcessBuilder(lb, stamp.cfg)
					if lb.Labels().Get(string(k8s.AlertRuleLabelId)) == id {
						return &ConflictError{Message: fmt.Sprintf("cannot drop: AlertRelabelConfig %s stamps this ID onto a different rule", stamp.arc)}
					}
				}
			}
		}
	}
	return nil
}

// toPromRelabelConfig converts an API relabel config to the Prometheus library
// type, applying the same defaults the live pipeline uses for unset fields.
func toPromRelabelConfig(cfg osmv1.RelabelConfig) (*relabel.Config, error) {
	separator := cfg.Separator
	if separator == "" {
		separator = relabel.DefaultRelabelConfig.Separator
	}
	action := cfg.Action
	if action == "" {
		action = "Replace"
	}
	regex, err := relabel.NewRegexp(cfg.Regex)
	if err != nil {
		return nil, err
	}
	source := make(model.LabelNames, 0, len(cfg.SourceLabels))
	for _, s := range cfg.SourceLabels {
		source = append(source, model.LabelName(s))
	}
	return &relabel.Config{
		SourceLabels:         source,
		Separator:            separator,
		TargetLabel:          string(cfg.TargetLabel),
		Regex:                regex,
		Replacement:          cfg.Replacement,
		Action:               relabel.Action(strings.ToLower(action)),
		NameValidationScheme: model.UTF8Validation,
	}, nil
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

		// Platform-only: arcNamespaceForRule returned successfully above.
		arName := relabeled.Labels[managementlabels.AlertingRuleLabelName]
		if arName == "" {
			arName = defaultAlertingRuleName
		}
		var ar *osmv1.AlertingRule
		if fetched, arFound, arErr := c.getAlertingRule(ctx, arName); arErr != nil {
			return arErr
		} else if arFound {
			ar = fetched
		}
		if err := validateDropRestorePreconditions(relabeled, pr, ar, existingArc); err != nil {
			return err
		}
	} else {
		// Dropped rules are retained in the relabeled rules cache, but the
		// cache syncs periodically, so a recently dropped rule may not be in
		// it yet. Fall back to scanning ARCs by annotation to locate the one
		// to restore.
		var findErr error
		arcNamespace, existingArc, arcName, findErr = c.findARCByAlertRuleID(ctx, alertRuleId)
		if findErr != nil {
			return findErr
		}
		if existingArc == nil {
			return nil
		}
		if err := validateDropRestorePreconditions(monitoringv1.Rule{}, nil, nil, existingArc); err != nil {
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
func (c *client) findARCByAlertRuleID(ctx context.Context, alertRuleId string) (string, *osmv1.AlertRelabelConfig, string, error) {
	namespaces := []string{k8s.ClusterMonitoringNamespace}
	for _, ns := range namespaces {
		arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, ns)
		if err != nil {
			return "", nil, "", fmt.Errorf("failed to list AlertRelabelConfigs in %s: %w", ns, err)
		}
		for i := range arcs {
			arc := arcs[i]
			if arc.Annotations != nil && arc.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey] == alertRuleId {
				arcCopy := arc
				return ns, &arcCopy, arc.Name, nil
			}
		}
	}
	return "", nil, "", nil
}
