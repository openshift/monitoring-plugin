package management

import (
	"context"
	"fmt"
	"maps"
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
	entry, err := c.writableRelabeledRule(ctx, alertRuleId)
	if err != nil {
		return err
	}
	rule := entry.Rule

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
		// Editing the AlertingRule directly changes the rule's content-derived
		// ID. While the rule is dropped, the persisted stamp and Drop action
		// are keyed to the old ID: the edit would orphan them and let the
		// rule fire again without a restore.
		if k8s.IsDroppedRule(rule.Labels) {
			return &ConflictError{Message: fmt.Sprintf("alert rule %s is dropped by an AlertRelabelConfig; restore it before editing its labels", alertRuleId)}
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
			if err := c.k8sClient.AlertRelabelConfigs().Delete(ctx, *existingArc); err != nil {
				return fmt.Errorf("failed to delete AlertRelabelConfig %s/%s: %w", namespace, arcName, err)
			}
		}
		return nil
	}

	// The stamp must pin the ID to the alerts Prometheus actually fires,
	// which carry group defaults merged into the rule labels. Building it
	// from rule-level labels alone could widen it to same-alertname peers.
	stampLabels := k8s.StampEligibleLabels(k8s.EffectiveRuleLabels(groupLabels, originalRule.Labels))
	stamp, err := k8s.BuildRuleStamp(originalRule.Alert, stampLabels, alertRuleId)
	if err != nil {
		return &ValidationError{Message: err.Error()}
	}
	if err := c.validateStampAgainstPeers(ctx, stamp, originalRule.Alert, alertRuleId, namespace, arcName); err != nil {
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
		if rc.Action == "Drop" && (rc.Regex == target || rc.Regex == alertRuleId) &&
			len(rc.SourceLabels) == 1 && rc.SourceLabels[0] == k8s.AlertRuleLabelId {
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
	entry, err := c.writableRelabeledRule(ctx, alertRuleId)
	if err != nil {
		return err
	}
	relabeled := entry.Rule
	if relabeled.Labels == nil {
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
	original := k8s.StampEligibleLabels(k8s.EffectiveRuleLabels(ruleGroupLabels(pr, target), target.Labels))
	stamp, err := k8s.BuildRuleStamp(target.Alert, original, id)
	if err != nil {
		return osmv1.RelabelConfig{}, &ValidationError{Message: err.Error()}
	}
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, "")
	if err != nil {
		return osmv1.RelabelConfig{}, fmt.Errorf("list AlertRelabelConfigs before drop: %w", err)
	}
	preceding, err := k8s.RelabelConfigsBefore(arcs, arcNamespace, arcName)
	if err != nil {
		return osmv1.RelabelConfig{}, err
	}
	promStamp, err := k8s.ToPromRelabelConfig(stamp)
	if err != nil {
		return osmv1.RelabelConfig{}, fmt.Errorf("invalid drop stamp: %w", err)
	}
	inventory, err := c.k8sClient.PrometheusRules().List()
	if err != nil {
		return osmv1.RelabelConfig{}, fmt.Errorf("list platform rules before drop: %w", err)
	}
	// Use the authorized, freshly fetched target CR, including its siblings.
	inventory = slices.DeleteFunc(inventory, func(other monitoringv1.PrometheusRule) bool {
		return other.Namespace == pr.Namespace && other.Name == pr.Name
	})
	inventory = append(inventory, *pr)
	// Foreign stamps can suppress a peer even if this stamp does not match it.
	if err := c.checkForeignIDStamps(ctx, inventory, target, id, arcNamespace, arcName); err != nil {
		return osmv1.RelabelConfig{}, err
	}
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
				if peerID == id {
					// A copy of the target itself: the drop stamp is meant to
					// cover it too. True clones with identical effective labels
					// drop together; copies that differ in group or rule labels
					// are not interchangeable and must be resolved first.
					targetLabels := k8s.EffectiveRuleLabels(ruleGroupLabels(pr, target), target.Labels)
					if !maps.Equal(peerLabels, targetLabels) {
						return osmv1.RelabelConfig{}, &ConflictError{Message: "cannot drop: the alert-rule ID is shared by copies with different effective labels; remove the ambiguous copies first"}
					}
					continue
				}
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
				if k8s.IsDroppedRule(cachedPeer.Labels) {
					// The cache holds the peer's pre-relabel labels. If the
					// peer carries persisted ID-scoped Replace overrides they
					// reapply once it is restored, so its post-relabel labels
					// cannot be verified here.
					overrides, err := c.peerHasIDScopedOverrides(ctx, peerID)
					if err != nil {
						return osmv1.RelabelConfig{}, err
					}
					if overrides {
						return osmv1.RelabelConfig{}, &ConflictError{Message: "cannot drop: another platform rule is dropped with label overrides; restore it first"}
					}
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
				peerLabels[managementlabels.AlertNameLabel] = peer.Alert
				if k8s.StampMatchesDuringRelabeling(promStamp, peerLabels, preceding) {
					return osmv1.RelabelConfig{}, &ConflictError{Message: "cannot drop: an earlier AlertRelabelConfig makes the ID stamp match another platform rule"}
				}
			}
		}
	}
	if err := verifyStampStillMatchesTarget(pr, target, promStamp, id, preceding); err != nil {
		return osmv1.RelabelConfig{}, err
	}
	return stamp, nil
}

// verifyStampStillMatchesTarget replays the relabel configs ordered before the
// target's AlertRelabelConfig against the target's own labels. CMO merges all
// AlertRelabelConfigs into one ordered secret, so an earlier config can change
// the very labels the stamp matches on: the peer checks above do not prove the
// stamp still reaches this target. The drop must fail when it does not, or the
// PATCH would succeed without suppressing any alert.
func verifyStampStillMatchesTarget(pr *monitoringv1.PrometheusRule, target *monitoringv1.Rule, stamp *relabel.Config, id string, preceding []*relabel.Config) error {
	replay := k8s.EffectiveRuleLabels(ruleGroupLabels(pr, target), target.Labels)
	replay[managementlabels.AlertNameLabel] = target.Alert
	lb := labels.NewBuilder(labels.FromMap(replay))
	for _, cfg := range preceding {
		if !relabel.ProcessBuilder(lb, cfg) {
			return &ConflictError{Message: "cannot drop: an earlier AlertRelabelConfig stops this rule's alerts before the drop can apply"}
		}
	}
	keep := relabel.ProcessBuilder(lb, stamp)
	if !keep || lb.Labels().Get(string(k8s.AlertRuleLabelId)) != id {
		return &ConflictError{Message: "cannot drop: an earlier AlertRelabelConfig changes this rule's labels so the drop stamp would not match it"}
	}
	return nil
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
//
// A foreign stamp is evaluated against every state the peer's labels pass
// through in the merged pipeline, not only the peer's pre-relabel labels:
// an earlier config (for example the peer's own ID-scoped override) can
// transform the peer's labels so a later foreign stamp starts matching it.
// When a config halts the peer (Drop/Keep), the walk stops: the peer's
// alerts no longer reach the later configs. As a final state, the stamps
// are also tested against the peer's cached post-relabel labels when the
// cache entry is verifiably the peer's own, which also covers transforms
// from configs the walk cannot see. Peers verifiably dropped by the
// pipeline are skipped entirely: their alerts never reach any config.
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
	// The merged secret applies the configs of all AlertRelabelConfigs in
	// one ordered pipeline. Its exact order is not observable here, so the
	// walk uses a deterministic namespace/name order and checks intermediate
	// states too. This does not prove safety for arbitrary order permutations.
	slices.SortFunc(arcs, func(a, b osmv1.AlertRelabelConfig) int {
		if c := strings.Compare(a.Namespace, b.Namespace); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})
	var walk []*relabel.Config
	for i := range arcs {
		arc := &arcs[i]
		if arc.Namespace == arcNamespace && arc.Name == arcName {
			continue
		}
		for _, cfg := range arc.Spec.Configs {
			promCfg, err := k8s.ToPromRelabelConfig(cfg)
			if err != nil {
				return fmt.Errorf("invalid relabel config in AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
			}
			walk = append(walk, promCfg)
			if cfg.Action != "Replace" || cfg.TargetLabel != k8s.AlertRuleLabelId || cfg.Replacement != id {
				continue
			}
			stamps = append(stamps, foreignStamp{cfg: promCfg, arc: arc.Namespace + "/" + arc.Name})
		}
	}
	if len(stamps) == 0 {
		return nil
	}
	stampHits := func(lbls labels.Labels) *foreignStamp {
		for i := range stamps {
			probe := labels.NewBuilder(lbls)
			_ = relabel.ProcessBuilder(probe, stamps[i].cfg)
			if probe.Labels().Get(string(k8s.AlertRuleLabelId)) == id {
				return &stamps[i]
			}
		}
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
				// The cache entry is only usable when it verifiably
				// describes this peer: entries are keyed by the computed
				// ID, so a content change misses and a clone's entry names
				// a different PrometheusRule.
				cachedPeer, cached := c.k8sClient.RelabeledRules().Get(ctx, alertrule.GetAlertingRuleId(peer))
				cachedMatches := cached &&
					cachedPeer.Labels[k8s.PrometheusRuleLabelNamespace] == other.Namespace &&
					cachedPeer.Labels[k8s.PrometheusRuleLabelName] == other.Name
				// A verifiably dropped peer's alerts never reach the later
				// configs: no transform can make it conflict, and its
				// cached pre-relabel labels describe a state the pipeline
				// no longer produces.
				if cachedMatches && k8s.IsDroppedRule(cachedPeer.Labels) {
					continue
				}
				peerLabels := k8s.EffectiveRuleLabels(group.Labels, peer.Labels)
				peerLabels[managementlabels.AlertNameLabel] = peer.Alert
				lb := labels.NewBuilder(labels.FromMap(peerLabels))
				if hit := stampHits(lb.Labels()); hit != nil {
					return &ConflictError{Message: fmt.Sprintf("cannot drop: AlertRelabelConfig %s stamps this ID onto a different rule", hit.arc)}
				}
				halted := false
				for _, cfg := range walk {
					keep := relabel.ProcessBuilder(lb, cfg)
					if hit := stampHits(lb.Labels()); hit != nil {
						return &ConflictError{Message: fmt.Sprintf("cannot drop: AlertRelabelConfig %s stamps this ID onto a different rule", hit.arc)}
					}
					if !keep {
						halted = true
						break
					}
				}
				if halted {
					continue
				}
				// The walk approximates the pipeline with a namespace/name
				// config order; the cached post-relabel labels cover the
				// state the real order produced (including transforms from
				// configs this walk cannot see).
				if cachedMatches {
					peerPost := filterBusinessLabels(cachedPeer.Labels)
					peerPost[managementlabels.AlertNameLabel] = peer.Alert
					if hit := stampHits(labels.FromMap(peerPost)); hit != nil {
						return &ConflictError{Message: fmt.Sprintf("cannot drop: AlertRelabelConfig %s stamps this ID onto a different rule", hit.arc)}
					}
				}
			}
		}
	}
	return nil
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
func (c *client) validateStampAgainstPeers(ctx context.Context, stamp osmv1.RelabelConfig, alertName, alertRuleId, arcNamespace, arcName string) error {
	inventory, err := c.k8sClient.PrometheusRules().List()
	if err != nil {
		return fmt.Errorf("list platform rules: %w", err)
	}
	promStamp, err := k8s.ToPromRelabelConfig(stamp)
	if err != nil {
		return fmt.Errorf("invalid stamp config: %w", err)
	}
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, "")
	if err != nil {
		return fmt.Errorf("list AlertRelabelConfigs before stamp validation: %w", err)
	}
	preceding, err := k8s.RelabelConfigsBefore(arcs, arcNamespace, arcName)
	if err != nil {
		return err
	}
	for _, other := range inventory {
		if !c.k8sClient.Namespace().IsClusterMonitoringNamespace(other.Namespace) {
			continue
		}
		for _, group := range other.Spec.Groups {
			for i := range group.Rules {
				peer := &group.Rules[i]
				if peer.Alert != alertName {
					continue
				}
				// Clones share the management ID by design; only rules with
				// a different ID must stay distinguishable.
				if alertrule.GetAlertingRuleId(peer) == alertRuleId {
					continue
				}
				peerLabels := k8s.EffectiveRuleLabels(group.Labels, peer.Labels)
				peerLabels[managementlabels.AlertNameLabel] = peer.Alert
				if k8s.StampMatchesDuringRelabeling(promStamp, peerLabels, preceding) {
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
					if k8s.StampMatchesDuringRelabeling(promStamp, peerPost, nil) {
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
		if !arcExists || existingArc == nil {
			// The rule may live in a different PrometheusRule than when the
			// ARC was written (the canonical ARC name embeds the current PR
			// name). Fall back to scanning ARCs by annotation so orphaned
			// configs are still restored instead of silently reporting
			// success.
			var findErr error
			_, existingArc, _, findErr = c.findARCByAlertRuleID(ctx, alertRuleId)
			if findErr != nil {
				return findErr
			}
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
		_, existingArc, _, findErr = c.findARCByAlertRuleID(ctx, alertRuleId)
		if findErr != nil {
			return findErr
		}
		if err := validateDropRestorePreconditions(monitoringv1.Rule{}, nil, nil, existingArc); err != nil {
			return err
		}
	}

	return c.removeDropsFromAllARCs(ctx, existingArc, alertRuleId)
}

// removeDropsFromAllARCs removes the ID-scoped Drop from every plugin-owned
// AlertRelabelConfig that carries it, refusing foreign blockers before any writes.
// The canonical ARC name embeds the rule's current PrometheusRule, so a rule
// that moved PrometheusRules leaves its Drop behind in an orphaned ARC:
// the preferred ARC alone cannot prove the rule is
// enabled again. The scan below is also the only way to see the Drop when the
// preferred ARC carries none, and it handles multiple matches explicitly
// instead of leaving any behind.
func (c *client) removeDropsFromAllARCs(ctx context.Context, primary *osmv1.AlertRelabelConfig, alertRuleId string) error {
	type restoreTarget struct {
		arc      *osmv1.AlertRelabelConfig
		filtered []osmv1.RelabelConfig
	}
	var targets []restoreTarget
	arcs, err := c.k8sClient.AlertRelabelConfigs().List(ctx, k8s.ClusterMonitoringNamespace)
	if err != nil {
		return fmt.Errorf("failed to list AlertRelabelConfigs in %s: %w", k8s.ClusterMonitoringNamespace, err)
	}
	if primary != nil {
		if _, removed := filterOutDrop(primary.Spec.Configs, alertRuleId); removed {
			arcs = slices.DeleteFunc(arcs, func(arc osmv1.AlertRelabelConfig) bool {
				return primary.Namespace == arc.Namespace && primary.Name == arc.Name
			})
			arcs = append(arcs, *primary)
		}
	}
	for _, snapshot := range arcs {
		if _, removed := filterOutDrop(snapshot.Spec.Configs, alertRuleId); !removed {
			continue
		}
		arc, found, err := c.k8sClient.AlertRelabelConfigs().Get(ctx, snapshot.Namespace, snapshot.Name)
		if err != nil {
			return fmt.Errorf("failed to get AlertRelabelConfig %s/%s before restore: %w", snapshot.Namespace, snapshot.Name, err)
		}
		if !found {
			continue
		}
		filtered, removed := filterOutDrop(arc.Spec.Configs, alertRuleId)
		if !removed {
			continue
		}
		targets = append(targets, restoreTarget{arc: arc, filtered: filtered})
	}
	for _, target := range targets {
		arc := target.arc
		if gitOpsManaged, _ := k8s.IsExternallyManagedObject(arc); gitOpsManaged {
			return &NotAllowedError{Message: fmt.Sprintf("AlertRelabelConfig %s/%s is managed by GitOps and still drops alert rule %s; remove the drop in Git", arc.Namespace, arc.Name, alertRuleId)}
		}
		if arc.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey] != alertRuleId {
			return &ConflictError{Message: fmt.Sprintf("AlertRelabelConfig %s/%s is not managed by the plugin and still drops alert rule %s; remove the drop manually", arc.Namespace, arc.Name, alertRuleId)}
		}
	}
	for _, target := range targets {
		if len(target.filtered) == 0 || isStampOnly(target.filtered) {
			if err := c.k8sClient.AlertRelabelConfigs().Delete(ctx, *target.arc); err != nil {
				return fmt.Errorf("failed to delete AlertRelabelConfig %s/%s: %w", target.arc.Namespace, target.arc.Name, err)
			}
			continue
		}
		arc := target.arc.DeepCopy()
		arc.Spec = osmv1.AlertRelabelConfigSpec{Configs: target.filtered}
		if err := c.k8sClient.AlertRelabelConfigs().Update(ctx, *arc); err != nil {
			return fmt.Errorf("failed to update AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
		}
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
