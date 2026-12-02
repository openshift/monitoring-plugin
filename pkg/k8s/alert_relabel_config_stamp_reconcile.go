package k8s

import (
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// stampRuleSnapshot captures what stamp reconciliation needs to know about
// one live alerting rule: its spec, the labels it inherits from its group,
// and the PrometheusRule it was collected from.
type stampRuleSnapshot struct {
	rule        monitoringv1.Rule
	groupLabels map[string]string
	prNamespace string
	prName      string
}

// reconcileARCStamps rebuilds the ID stamp inside plugin-managed
// AlertRelabelConfigs when a rule's effective labels changed after the stamp
// was written. The management ID hashes only rule-level content, so editing
// the labels a rule inherits from its group keeps the ID while invalidating
// the stored stamp: the stamp keeps requiring the old label values, the rule's
// alerts are no longer stamped, and a persisted drop silently stops
// suppressing them even though the rule still reports as dropped. Without a
// rewrite the only recovery is a manual restore and re-drop.
//
// The rebuilt stamp must stay scoped to the one rule, mirroring the checks
// the management API runs when a drop is first created: when the new labels
// cannot distinguish same-alertname peers, the stored stamp is kept and a
// warning is logged instead of broadening the drop to the peers.
//
// Rules that no longer exist are the orphan GC's business; GitOps-managed
// configs are never rewritten.
func (rrm *relabeledRulesManager) reconcileARCStamps(ctx context.Context) {
	arcs, err := rrm.alertRelabelConfigs.List(ctx, ClusterMonitoringNamespace)
	if err != nil {
		log.Errorf("stamp reconciliation: failed to list AlertRelabelConfigs: %v", err)
		return
	}
	if len(arcs) == 0 {
		return
	}
	inventory := rrm.stampInventory()
	slices.SortFunc(arcs, func(a, b osmv1.AlertRelabelConfig) int { return strings.Compare(a.Name, b.Name) })

	for i := range arcs {
		arc := &arcs[i]
		if arc.Namespace != ClusterMonitoringNamespace || arc.DeletionTimestamp != nil {
			continue
		}
		ruleID, ok := arc.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey]
		if !ok || ruleID == "" || IsManagedByGitOps(arc.Annotations, arc.Labels) {
			continue
		}
		stampIdx := findStampConfigIndex(arc.Spec.Configs, ruleID)
		if stampIdx < 0 {
			continue
		}
		targets := inventory[ruleID]
		if len(targets) == 0 {
			continue
		}
		if len(targets) > 1 {
			log.Warnf("stamp reconciliation: rule ID %s is shared by %d rules; keeping the stored stamp for AlertRelabelConfig %s/%s", ruleID, len(targets), arc.Namespace, arc.Name)
			continue
		}
		target := targets[0]
		stampLabels := StampEligibleLabels(EffectiveRuleLabels(target.groupLabels, target.rule.Labels))
		stamp := BuildRuleStamp(target.rule.Alert, stampLabels, ruleID)
		if reflect.DeepEqual(arc.Spec.Configs[stampIdx], stamp) {
			continue
		}
		prefix, err := RuleStampPrefix(arcs, arc.Name, stampIdx)
		if err != nil {
			log.Warnf("stamp reconciliation: %v; keeping the stored stamp for AlertRelabelConfig %s/%s", err, arc.Namespace, arc.Name)
			continue
		}
		updated := arc.DeepCopy()
		reason := ""
		if err := ValidateRuleStamp(stamp); err != nil {
			reason = err.Error()
		} else {
			reason, _ = rrm.stampStaysScoped(ruleID, target, stamp, inventory, prefix)
		}
		if reason != "" {
			dropIdx := idDropConfigIndex(arc.Spec.Configs, ruleID)
			stored, err := ToPromRelabelConfig(arc.Spec.Configs[stampIdx])
			if dropIdx <= stampIdx || err != nil || !stampMayMatchPeer(ruleID, stored, inventory, prefix) {
				log.Warnf("stamp reconciliation: %s; keeping the stored stamp for AlertRelabelConfig %s/%s", reason, arc.Namespace, arc.Name)
				continue
			}
			updated.Spec.Configs = slices.DeleteFunc(updated.Spec.Configs, func(cfg osmv1.RelabelConfig) bool {
				return IsRuleIDDrop(cfg, ruleID)
			})
			updated.Annotations[managementlabels.ARCAnnotationDropRemovedReasonKey] =
				"The stored ID stamp may match another rule and cannot be safely rebuilt; removed the Drop: " + reason
		} else {
			updated.Spec.Configs[stampIdx] = stamp
		}
		if err := rrm.alertRelabelConfigs.Update(ctx, *updated); err != nil {
			log.Errorf("stamp reconciliation: failed to update AlertRelabelConfig %s/%s: %v", arc.Namespace, arc.Name, err)
			continue
		}
		*arc = *updated
		if reason != "" {
			log.Warnf("stamp reconciliation: removed the Drop from AlertRelabelConfig %s/%s because its stored stamp may match a peer and cannot be rebuilt: %s", arc.Namespace, arc.Name, reason)
		} else {
			log.Infof("stamp reconciliation: rebuilt the ID stamp in AlertRelabelConfig %s/%s for rule ID %s", arc.Namespace, arc.Name, ruleID)
		}
	}
}

func stampMayMatchPeer(ruleID string, stamp *relabel.Config, inventory map[string][]stampRuleSnapshot, prefix []*relabel.Config) bool {
	for id, snapshots := range inventory {
		if id == ruleID {
			continue
		}
		for _, peer := range snapshots {
			peerLabels := EffectiveRuleLabels(peer.groupLabels, peer.rule.Labels)
			peerLabels[managementlabels.AlertNameLabel] = peer.rule.Alert
			if RuleStampMatchesAtPosition(prefix, stamp, peerLabels, true) {
				return true
			}
		}
	}
	return false
}

// findStampConfigIndex returns the index of the config that stamps ruleID in
// configs, or -1 when there is none.
func findStampConfigIndex(configs []osmv1.RelabelConfig, ruleID string) int {
	for i := range configs {
		cfg := &configs[i]
		if cfg.Action != "Replace" || string(cfg.TargetLabel) != AlertRuleLabelId || cfg.Replacement != ruleID {
			continue
		}
		return i
	}
	return -1
}

// stampInventory indexes the live platform alerting rules by management ID.
func (rrm *relabeledRulesManager) stampInventory() map[string][]stampRuleSnapshot {
	inventory := make(map[string][]stampRuleSnapshot)
	for _, obj := range rrm.prometheusRulesInformer.GetStore().List() {
		promRule, ok := obj.(*monitoringv1.PrometheusRule)
		if !ok || promRule.DeletionTimestamp != nil {
			continue
		}
		if !rrm.namespaceManager.IsClusterMonitoringNamespace(promRule.Namespace) {
			continue
		}
		for gi := range promRule.Spec.Groups {
			group := &promRule.Spec.Groups[gi]
			for ri := range group.Rules {
				rule := &group.Rules[ri]
				if rule.Alert == "" {
					continue
				}
				id := alertrule.GetAlertingRuleId(rule)
				if id == "" {
					continue
				}
				inventory[id] = append(inventory[id], stampRuleSnapshot{
					rule:        *rule.DeepCopy(),
					groupLabels: group.Labels,
					prNamespace: promRule.Namespace,
					prName:      promRule.Name,
				})
			}
		}
	}
	return inventory
}

// stampStaysScoped reports whether stamping ruleID with the rebuilt stamp
// would still be limited to the target rule's alerts. It mirrors the
// distinctness checks the management API runs when a drop is first created:
// the stamp must not match a same-alertname peer at the peer's effective
// (group-merged) labels nor at its cached post-relabel labels, and the
// peer's cache entry must be verifiably its own. The first return value is
// the reason the stamp could not be validated as scoped.
func (rrm *relabeledRulesManager) stampStaysScoped(ruleID string, target stampRuleSnapshot, stamp osmv1.RelabelConfig, inventory map[string][]stampRuleSnapshot, prefix []*relabel.Config) (string, bool) {
	promStamp, err := ToPromRelabelConfig(stamp)
	if err != nil {
		return fmt.Sprintf("the rebuilt stamp is invalid: %v", err), false
	}
	targetLabels := EffectiveRuleLabels(target.groupLabels, target.rule.Labels)
	targetLabels[managementlabels.AlertNameLabel] = target.rule.Alert
	if !RuleStampMatchesAtPosition(prefix, promStamp, targetLabels, false) {
		return "the target does not acquire its ID at the rebuilt stamp", false
	}
	stampMatches := func(ruleLabels map[string]string) bool {
		lb := labels.NewBuilder(labels.FromMap(ruleLabels))
		_ = relabel.ProcessBuilder(lb, promStamp)
		return lb.Labels().Get(AlertRuleLabelId) == ruleID
	}
	for id, snapshots := range inventory {
		if id == ruleID {
			continue
		}
		for _, peer := range snapshots {
			if peer.rule.Labels[AlertRuleLabelId] == ruleID {
				return fmt.Sprintf("another platform rule (%s/%s) carries this ID in its own labels", peer.prNamespace, peer.prName), false
			}
			peerLabels := EffectiveRuleLabels(peer.groupLabels, peer.rule.Labels)
			peerLabels[managementlabels.AlertNameLabel] = peer.rule.Alert
			if stampMatches(peerLabels) || RuleStampMatchesAtPosition(prefix, promStamp, peerLabels, true) {
				return fmt.Sprintf("the rebuilt stamp would also match another platform rule (%s/%s)", peer.prNamespace, peer.prName), false
			}
			if peer.rule.Alert != target.rule.Alert {
				continue
			}
			rrm.mu.RLock()
			cachedPeer, cached := rrm.relabeledRules[id]
			rrm.mu.RUnlock()
			if !cached {
				return fmt.Sprintf("another platform rule (%s/%s) is not in the relabeled-rule cache", peer.prNamespace, peer.prName), false
			}
			// The entry may also be stale or belong to a same-ID clone in
			// another PrometheusRule; either way it does not describe this
			// peer and its post-relabel labels are unverifiable.
			if cachedPeer.Labels[PrometheusRuleLabelNamespace] != peer.prNamespace ||
				cachedPeer.Labels[PrometheusRuleLabelName] != peer.prName {
				return fmt.Sprintf("the relabeled-rule cache entry for another platform rule (%s/%s) belongs to a different PrometheusRule", peer.prNamespace, peer.prName), false
			}
			if stampMatches(cachedPeer.Labels) {
				return fmt.Sprintf("the rebuilt stamp would also match another platform rule's relabeled alerts (%s/%s)", peer.prNamespace, peer.prName), false
			}
		}
	}
	return "", true
}
