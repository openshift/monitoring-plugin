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

	desired := buildDesiredLabels(effective, filtered)
	nextChanges := buildNextLabelChanges(original, desired)

	if len(nextChanges) == 0 && len(existingRuleDrops) == 0 {
		// No-op or pure override removal: no ARC content would be written,
		// so stamp validation must not block it. Otherwise a same-alertname
		// peer appearing after the override was created would make the
		// override impossible to remove and the stale ARC impossible to
		// delete.
		if found {
			if err := c.k8sClient.AlertRelabelConfigs().Delete(ctx, namespace, arcName); err != nil {
				return fmt.Errorf("failed to delete AlertRelabelConfig %s/%s: %w", namespace, arcName, err)
			}
		}
		return nil
	}

	// The stamp must pin the ID to the alerts Prometheus actually fires,
	// which carry group defaults merged into the rule labels. Building it
	// from rule-level labels alone could widen it to same-alertname peers.
	stampLabels := k8s.StampEligibleLabels(k8s.EffectiveRuleLabels(groupLabels, originalRule.Labels))
	stamp := k8s.BuildRuleStamp(originalRule.Alert, stampLabels, alertRuleId)
	if err := c.validateStampAgainstPeers(ctx, stamp, groupLabels, &originalRule, alertRuleId, arcName); err != nil {
		return err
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
		if k8s.IsRuleIDDrop(rc, alertRuleId) {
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
	var out []osmv1.RelabelConfig
	removed := false
	for _, rc := range configs {
		if k8s.IsRuleIDDrop(rc, alertRuleId) {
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

	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, arcNamespace)
	if err != nil {
		return fmt.Errorf("list AlertRelabelConfigs before drop: %w", err)
	}
	stamp, inventory, prefix, err := c.platformDropStamp(ctx, pr, originalRule, alertRuleId, arcNamespace, arcName, arcs)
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
	if err := validateDropTarget(pr, originalRule, alertRuleId, prefix, next[:len(next)-1]); err != nil {
		return err
	}
	if err := c.checkForeignIDStamps(arcs, inventory, alertRuleId, arcNamespace, arcName, next); err != nil {
		return err
	}
	return upsertAlertRelabelConfig(c.k8sClient, ctx, arcNamespace, arcName, name, originalRule.Alert, alertRuleId, arcExists, existingArc, next)
}

func validateDropTarget(pr *monitoringv1.PrometheusRule, rule *monitoringv1.Rule, id string, prefix []arcRelabelConfig, beforeDrop []osmv1.RelabelConfig) error {
	initial := k8s.EffectiveRuleLabels(ruleGroupLabels(pr, rule), rule.Labels)
	initial[managementlabels.AlertNameLabel] = rule.Alert
	lb := labels.NewBuilder(labels.FromMap(initial))
	for _, step := range prefix {
		if !relabel.ProcessBuilder(lb, step.cfg) {
			return &ConflictError{Message: "cannot drop: target rule does not reach the ID stamp"}
		}
	}
	for i, raw := range beforeDrop {
		cfg, err := k8s.ToPromRelabelConfig(raw)
		if err != nil {
			return fmt.Errorf("invalid relabel config before Drop: %w", err)
		}
		if i == 0 {
			lb.Del(k8s.AlertRuleLabelId)
		}
		if !relabel.ProcessBuilder(lb, cfg) {
			return &ConflictError{Message: "cannot drop: target rule does not reach the ID Drop"}
		}
		if i == 0 && lb.Get(k8s.AlertRuleLabelId) != id {
			return &ConflictError{Message: "cannot drop: target rule does not acquire its ID at the stamp"}
		}
	}
	if lb.Get(k8s.AlertRuleLabelId) != id {
		return &ConflictError{Message: "cannot drop: target rule does not carry its ID at the Drop"}
	}
	return nil
}

// platformDropStamp verifies the selector against the full platform inventory,
// not the ID-indexed cache (which deliberately omits duplicate IDs).
func (c *client) platformDropStamp(ctx context.Context, pr *monitoringv1.PrometheusRule, target *monitoringv1.Rule, id, arcNamespace, arcName string, arcs []osmv1.AlertRelabelConfig) (osmv1.RelabelConfig, []monitoringv1.PrometheusRule, []arcRelabelConfig, error) {
	// Templates are expanded on firing alerts, and ";" separates matcher
	// fields. Use only literal, unambiguous fields in the stamp.
	original := k8s.StampEligibleLabels(k8s.EffectiveRuleLabels(ruleGroupLabels(pr, target), target.Labels))
	stamp := k8s.BuildRuleStamp(target.Alert, original, id)
	if err := k8s.ValidateRuleStamp(stamp); err != nil {
		return osmv1.RelabelConfig{}, nil, nil, &ConflictError{Message: err.Error()}
	}
	inventory, err := c.k8sClient.PrometheusRules().List()
	if err != nil {
		return osmv1.RelabelConfig{}, nil, nil, fmt.Errorf("list platform rules before drop: %w", err)
	}
	// Use the authorized, freshly fetched target CR, including its siblings.
	// Terminating PrometheusRules are excluded: the relabeled-rule cache
	// skips them, so their rules could never be verified as peers.
	inventory = slices.DeleteFunc(inventory, func(other monitoringv1.PrometheusRule) bool {
		return other.DeletionTimestamp != nil ||
			other.Namespace == pr.Namespace && other.Name == pr.Name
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
	// CMO merges the AlertRelabelConfigs of the operator namespace in name
	// order, and ensureStampAndDrop places the new stamp first in the
	// target's own AlertRelabelConfig. The stamp therefore runs after
	// exactly the configs of the name-earlier AlertRelabelConfigs, so the
	// peer checks below compare against the peer labels at that position,
	// not only their CR and cached values.
	prefix, err := stampPrefixConfigs(arcs, arcNamespace, arcName)
	if err != nil {
		return osmv1.RelabelConfig{}, nil, nil, err
	}
	promStamp, err := k8s.ToPromRelabelConfig(stamp)
	if err != nil {
		return osmv1.RelabelConfig{}, nil, nil, fmt.Errorf("invalid stamp config: %w", err)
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
				// The peer's own AlertRelabelConfig may already have run where
				// this stamp lands in the merged secret, so the stamp must stay
				// distinct from the peer's post-relabel labels too, not only
				// its CR labels.
				peerLabels[managementlabels.AlertNameLabel] = peer.Alert
				peerID := alertrule.GetAlertingRuleId(peer)
				if peer.Alert != target.Alert {
					atStamp, halted := peerLabelsAtStamp(peerLabels, prefix, k8s.GetAlertRelabelConfigName(other.Name, peerID), peerID)
					if !halted && k8s.RuleStampMatchesAtPosition(nil, promStamp, atStamp, true) {
						return osmv1.RelabelConfig{}, nil, nil, &ConflictError{Message: "cannot drop: the ID stamp would also match another platform rule"}
					}
					continue
				}
				if sharedIDs[peerID] > 1 {
					return osmv1.RelabelConfig{}, nil, nil, &ConflictError{Message: "cannot drop: another platform rule shares its alert-rule ID with a different rule"}
				}
				cachedPeer, peerCached := c.k8sClient.RelabeledRules().Get(ctx, peerID)
				if !peerCached {
					return osmv1.RelabelConfig{}, nil, nil, &ConflictError{Message: "cannot drop: another platform rule is not in the relabeled-rule cache (it may not have synced yet; retry shortly)"}
				}
				// The entry may also be stale or belong to a same-ID user
				// workload rule; either way it does not describe this peer.
				if cachedPeer.Labels[k8s.PrometheusRuleLabelNamespace] != other.Namespace ||
					cachedPeer.Labels[k8s.PrometheusRuleLabelName] != other.Name {
					return osmv1.RelabelConfig{}, nil, nil, &ConflictError{Message: "cannot drop: relabeled-rule cache entry for another platform rule belongs to a different PrometheusRule"}
				}
				if k8s.IsDroppedRule(cachedPeer.Labels) {
					// The cache holds the peer's pre-relabel labels. If the
					// peer carries persisted ID-scoped Replace overrides they
					// reapply once it is restored, so its post-relabel labels
					// cannot be verified here.
					overrides, err := c.peerHasIDScopedOverrides(ctx, peerID)
					if err != nil {
						return osmv1.RelabelConfig{}, nil, nil, err
					}
					if overrides {
						return osmv1.RelabelConfig{}, nil, nil, &ConflictError{Message: "cannot drop: another platform rule is dropped with label overrides; restore it first"}
					}
				}
				peerPost := filterBusinessLabels(cachedPeer.Labels)
				// The stamp must stay distinct from the peer's labels at
				// every state they can be in when the stamp runs: at the
				// stamp's position in the merged pipeline and in the peer's
				// final cached post-relabel labels. A missing label could
				// come from the peer's expression, and templated values
				// expand only on firing alerts, so neither establishes
				// distinctness.
				distinctFrom := func(state map[string]string) bool {
					return slices.ContainsFunc(stamp.SourceLabels[1:], func(label osmv1.LabelName) bool {
						l := string(label)
						v, ok := state[l]
						return ok && v != "" && !strings.Contains(v, "{{") && v != original[l]
					})
				}
				// The peer's own ID-scoped Drop is skipped while walking to
				// the stamp: restoring the peer removes it (see
				// filterOutDrop), and the restored peer's alerts must stay
				// distinguishable from the stamp.
				atStamp, halted := peerLabelsAtStamp(peerLabels, prefix, k8s.GetAlertRelabelConfigName(other.Name, peerID), peerID)
				if halted {
					// A config other than the peer's restorable ID-drop
					// halts the peer before the stamp runs, so its alerts
					// never reach the stamp.
					continue
				}
				if !distinctFrom(atStamp) || !distinctFrom(peerPost) || ruleMatchesAlertRuleID(*peer, id) {
					return osmv1.RelabelConfig{}, nil, nil, &ConflictError{Message: "cannot drop: another platform rule cannot be distinguished by its ID or alert labels"}
				}
			}
		}
	}
	return stamp, inventory, prefix, nil
}

// arcRelabelConfig pairs a converted relabel config with the name of the
// AlertRelabelConfig it comes from, so walks can recognize configs that
// belong to a specific peer.
type arcRelabelConfig struct {
	arcName string
	raw     osmv1.RelabelConfig
	cfg     *relabel.Config
}

// stampPrefixConfigs returns the merged-pipeline configs that run before the
// target's stamp. CMO merges the AlertRelabelConfigs of the operator
// namespace in name order and the stamp is placed first in the target's own
// AlertRelabelConfig, so exactly the configs of the name-earlier
// AlertRelabelConfigs precede it.
func stampPrefixConfigs(arcs []osmv1.AlertRelabelConfig, arcNamespace, arcName string) ([]arcRelabelConfig, error) {
	arcs = slices.Clone(arcs)
	slices.SortFunc(arcs, func(a, b osmv1.AlertRelabelConfig) int {
		return strings.Compare(a.Name, b.Name)
	})
	var prefix []arcRelabelConfig
	for i := range arcs {
		if arcs[i].Name >= arcName {
			break
		}
		if arcs[i].DeletionTimestamp != nil || arcs[i].Namespace != arcNamespace {
			continue
		}
		for _, raw := range arcs[i].Spec.Configs {
			cfg, err := k8s.ToPromRelabelConfig(raw)
			if err != nil {
				return nil, fmt.Errorf("invalid relabel config in AlertRelabelConfig %s/%s: %w", arcNamespace, arcs[i].Name, err)
			}
			prefix = append(prefix, arcRelabelConfig{arcName: arcs[i].Name, raw: raw, cfg: cfg})
		}
	}
	return prefix, nil
}

// peerLabelsAtStamp walks the peer's labels through the configs that run
// before the target's stamp and returns them as they are when the stamp
// runs, plus whether the peer is halted before reaching it. The peer's own
// ID-scoped Drop is skipped: restoring the peer removes it (see
// filterOutDrop), so the state the stamp would see is the one without it.
func peerLabelsAtStamp(peerLabels map[string]string, prefix []arcRelabelConfig, peerArcName, peerID string) (map[string]string, bool) {
	lb := labels.NewBuilder(labels.FromMap(peerLabels))
	for _, rc := range prefix {
		if rc.arcName == peerArcName && k8s.IsRuleIDDrop(rc.raw, peerID) {
			continue
		}
		switch rc.cfg.Action {
		case relabel.Keep, relabel.Drop, relabel.KeepEqual, relabel.DropEqual:
			if k8s.RuleRelabelInputsUnresolved(rc.cfg, lb.Get) {
				continue
			}
		}
		if !relabel.ProcessBuilder(lb, rc.cfg) {
			return nil, true
		}
	}
	return lb.Labels().Map(), false
}

// checkForeignIDStamps rejects the drop when an AlertRelabelConfig other than
// the target's own would stamp the target's ID onto a different platform
// rule's alerts, or conditions its stamp on labels the rule's labels cannot
// resolve (labels set by the rule expression only appear on firing alerts,
// so the stamp may match a peer the simulation cannot show). The target's
// own AlertRelabelConfig is excluded because this drop rewrites its stamps.
func (c *client) checkForeignIDStamps(arcs []osmv1.AlertRelabelConfig, inventory []monitoringv1.PrometheusRule, id, arcNamespace, arcName string, configs []osmv1.RelabelConfig) error {
	var peers []k8s.ForeignStampPeer
	for i := range inventory {
		other := &inventory[i]
		if !c.k8sClient.Namespace().IsClusterMonitoringNamespace(other.Namespace) {
			continue
		}
		for gi := range other.Spec.Groups {
			group := &other.Spec.Groups[gi]
			for ri := range group.Rules {
				peer := &group.Rules[ri]
				peers = append(peers, k8s.ForeignStampPeer{
					Rule:        peer,
					GroupLabels: group.Labels,
					ID:          alertrule.GetAlertingRuleId(peer),
				})
			}
		}
	}
	conflict, err := k8s.ProspectiveRuleDropConflict(arcs, peers, id, arcNamespace, arcName, configs)
	if err != nil {
		return err
	}
	if conflict == nil {
		return nil
	}
	if conflict.Unresolvable {
		return &ConflictError{Message: fmt.Sprintf("cannot drop: AlertRelabelConfig %s conditions its ID stamp on labels that rule labels cannot resolve, so it may stamp this ID onto a different rule", conflict.Arc)}
	}
	return &ConflictError{Message: fmt.Sprintf("cannot drop: AlertRelabelConfig %s stamps this ID onto a different rule", conflict.Arc)}
}

// peerHasIDScopedOverrides reports whether any AlertRelabelConfig holds an
// ID-scoped Replace override for the given alert-rule ID. Such overrides
// persist across drop/restore (restore only removes the Drop action), so a
// dropped peer's post-relabel labels cannot be derived from its cache entry.
func (c *client) peerHasIDScopedOverrides(ctx context.Context, alertRuleId string) (bool, error) {
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, "")
	if err != nil {
		return false, fmt.Errorf("list AlertRelabelConfigs before drop: %w", err)
	}
	quoted := regexp.QuoteMeta(alertRuleId)
	for i := range arcs {
		for _, cfg := range arcs[i].Spec.Configs {
			if cfg.Action != "Replace" {
				continue
			}
			if !slices.ContainsFunc(cfg.SourceLabels, func(l osmv1.LabelName) bool { return string(l) == k8s.AlertRuleLabelId }) {
				continue
			}
			if cfg.Regex == alertRuleId || cfg.Regex == quoted {
				return true, nil
			}
		}
	}
	return false, nil
}

// validateStampAgainstPeers rejects a stamp that would also match another
// platform rule with the same alertname but a different ID. StampEligibleLabels
// skips values containing ";" or templates, so a stamp can silently widen to a
// peer whose remaining labels line up; the ARC configs it guards (ID overrides,
// classification changes) would then apply to the peer's alerts too.
func (c *client) validateStampAgainstPeers(ctx context.Context, stamp osmv1.RelabelConfig, groupLabels map[string]string, target *monitoringv1.Rule, alertRuleId, arcName string) error {
	if err := k8s.ValidateRuleStamp(stamp); err != nil {
		return &ConflictError{Message: err.Error()}
	}
	inventory, err := c.k8sClient.PrometheusRules().List()
	if err != nil {
		return fmt.Errorf("list platform rules: %w", err)
	}
	promStamp, err := k8s.ToPromRelabelConfig(stamp)
	if err != nil {
		return fmt.Errorf("invalid stamp config: %w", err)
	}
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, k8s.ClusterMonitoringNamespace)
	if err != nil {
		return fmt.Errorf("list AlertRelabelConfigs before applying stamp: %w", err)
	}
	prefix, err := k8s.RuleStampPrefix(arcs, arcName, 0)
	if err != nil {
		return err
	}
	targetLabels := k8s.EffectiveRuleLabels(groupLabels, target.Labels)
	targetLabels[managementlabels.AlertNameLabel] = target.Alert
	if !k8s.RuleStampMatchesAtPosition(prefix, promStamp, targetLabels, false) {
		return &ConflictError{Message: "cannot apply: target rule does not acquire its ID at the stamp"}
	}
	stampMatches := func(ruleLabels map[string]string) bool {
		lb := labels.NewBuilder(labels.FromMap(ruleLabels))
		_ = relabel.ProcessBuilder(lb, promStamp)
		return lb.Labels().Get(string(k8s.AlertRuleLabelId)) == alertRuleId
	}
	for _, other := range inventory {
		if other.DeletionTimestamp != nil || !c.k8sClient.Namespace().IsClusterMonitoringNamespace(other.Namespace) {
			continue
		}
		for _, group := range other.Spec.Groups {
			for i := range group.Rules {
				peer := &group.Rules[i]
				if peer.Alert == "" {
					continue
				}
				// Clones share the management ID by design; only rules with
				// a different ID must stay distinguishable.
				if alertrule.GetAlertingRuleId(peer) == alertRuleId {
					continue
				}
				peerLabels := k8s.EffectiveRuleLabels(group.Labels, peer.Labels)
				peerLabels[managementlabels.AlertNameLabel] = peer.Alert
				if k8s.RuleStampMatchesAtPosition(prefix, promStamp, peerLabels, true) || stampMatches(peerLabels) {
					return &ConflictError{Message: "cannot apply: the ID stamp would also match another platform rule"}
				}
				// The peer's own overrides may already have equalized a
				// distinguishing label on its firing alerts; its cached
				// post-relabel labels show that when they are identifiable.
				cachedPeer, cached := c.k8sClient.RelabeledRules().Get(ctx, alertrule.GetAlertingRuleId(peer))
				if cached &&
					cachedPeer.Labels[k8s.PrometheusRuleLabelNamespace] == other.Namespace &&
					cachedPeer.Labels[k8s.PrometheusRuleLabelName] == other.Name {
					peerPost := filterBusinessLabels(cachedPeer.Labels)
					peerPost[managementlabels.AlertNameLabel] = peer.Alert
					if stampMatches(peerPost) {
						return &ConflictError{Message: "cannot apply: the ID stamp would also match another platform rule"}
					}
				}
			}
		}
	}
	return nil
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
		if !arcExists || !hasRuleIDDrop(existingArc, alertRuleId) {
			existingArc = nil
		}
		arcNamespace, existingArc, arcName, err = c.findSuppressingARC(ctx, alertRuleId, existingArc)
		if err != nil || existingArc == nil {
			return err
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
		arcNamespace, existingArc, arcName, findErr = c.findSuppressingARC(ctx, alertRuleId, nil)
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

func hasRuleIDDrop(arc *osmv1.AlertRelabelConfig, ruleID string) bool {
	return arc != nil && arc.DeletionTimestamp == nil && slices.ContainsFunc(arc.Spec.Configs, func(cfg osmv1.RelabelConfig) bool {
		return k8s.IsRuleIDDrop(cfg, ruleID)
	})
}

// findSuppressingARC locates the managed Drop, not merely an ARC carrying the rule's annotation.
func (c *client) findSuppressingARC(ctx context.Context, alertRuleId string, canonical *osmv1.AlertRelabelConfig) (string, *osmv1.AlertRelabelConfig, string, error) {
	ns := k8s.ClusterMonitoringNamespace
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, ns)
	if err != nil {
		return "", nil, "", fmt.Errorf("failed to list AlertRelabelConfigs in %s: %w", ns, err)
	}
	match := canonical
	for i := range arcs {
		arc := &arcs[i]
		if arc.Namespace != ns || arc.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey] != alertRuleId || !hasRuleIDDrop(arc, alertRuleId) {
			continue
		}
		if match != nil && match.Name != arc.Name {
			return "", nil, "", &ConflictError{Message: "cannot restore: multiple AlertRelabelConfigs suppress this alert rule"}
		}
		match = arc
	}
	if match == nil {
		return "", nil, "", nil
	}
	return ns, match, match.Name, nil
}
