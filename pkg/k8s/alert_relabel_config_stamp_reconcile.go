package k8s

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
	"k8s.io/apimachinery/pkg/api/errors"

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
	arcs, err := rrm.alertRelabelConfigs.List(ctx, "")
	if err != nil {
		log.Errorf("stamp reconciliation: failed to list AlertRelabelConfigs: %v", err)
		return
	}
	if len(arcs) == 0 {
		return
	}
	inventory := rrm.stampInventory()

	for i := range arcs {
		arc := &arcs[i]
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
		stamp, err := BuildRuleStamp(target.rule.Alert, stampLabels, ruleID)
		if err != nil {
			log.Warnf("stamp reconciliation: %v; keeping the stored stamp for AlertRelabelConfig %s/%s", err, arc.Namespace, arc.Name)
			continue
		}
		if reflect.DeepEqual(arc.Spec.Configs[stampIdx], stamp) {
			continue
		}
		preceding, err := RelabelConfigsBefore(arcs, arc.Namespace, arc.Name)
		if err != nil {
			log.Warnf("stamp reconciliation: %v; keeping the stored stamp for AlertRelabelConfig %s/%s", err, arc.Namespace, arc.Name)
			continue
		}
		valid := true
		for _, cfg := range arc.Spec.Configs[:stampIdx] {
			converted, err := ToPromRelabelConfig(cfg)
			if err != nil {
				log.Warnf("stamp reconciliation: invalid config in AlertRelabelConfig %s/%s: %v", arc.Namespace, arc.Name, err)
				valid = false
				break
			}
			preceding = append(preceding, converted)
		}
		if !valid {
			continue
		}
		if reason, ok := rrm.stampStaysScoped(ctx, ruleID, target, stamp, inventory, preceding); !ok {
			log.Warnf("stamp reconciliation: %s; keeping the stored stamp for AlertRelabelConfig %s/%s", reason, arc.Namespace, arc.Name)
			continue
		}
		updated := arc.DeepCopy()
		updated.Spec.Configs[stampIdx] = stamp
		if err := rrm.alertRelabelConfigs.Update(ctx, *updated); err != nil {
			if errors.IsConflict(err) {
				// Another replica or client updated the AlertRelabelConfig
				// concurrently; the next sync re-reads the live object.
				log.Infof("stamp reconciliation: AlertRelabelConfig %s/%s was modified concurrently; retrying on the next sync", arc.Namespace, arc.Name)
				continue
			}
			log.Errorf("stamp reconciliation: failed to update AlertRelabelConfig %s/%s: %v", arc.Namespace, arc.Name, err)
			continue
		}
		log.Infof("stamp reconciliation: rebuilt the ID stamp in AlertRelabelConfig %s/%s for rule ID %s", arc.Namespace, arc.Name, ruleID)
	}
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

// stampStaysScoped reports whether the rebuilt stamp reaches the target and
// remains limited to that rule's alerts. It mirrors the
// distinctness checks the management API runs when a drop is first created:
// the stamp must not match a same-alertname peer at the peer's effective
// (group-merged) labels nor at its cached post-relabel labels, the peer's
// cache entry must be verifiably its own, and every same-alertname peer must
// be provably distinct on at least one stamp source label. A peer label that
// is missing or templated in the PrometheusRule may be supplied by its
// expression on firing alerts, so it cannot prove distinctness; neither can
// a peer dropped with ID-scoped overrides, which reapply once it is
// restored. The first return value is the reason the stamp could not be
// validated as scoped.
func (rrm *relabeledRulesManager) stampStaysScoped(ctx context.Context, ruleID string, target stampRuleSnapshot, stamp osmv1.RelabelConfig, inventory map[string][]stampRuleSnapshot, preceding []*relabel.Config) (string, bool) {
	promStamp, err := ToPromRelabelConfig(stamp)
	if err != nil {
		return fmt.Sprintf("the rebuilt stamp is invalid: %v", err), false
	}
	targetLabels := EffectiveRuleLabels(target.groupLabels, target.rule.Labels)
	targetLabels[managementlabels.AlertNameLabel] = target.rule.Alert
	targetState := labels.NewBuilder(labels.FromMap(targetLabels))
	if !relabel.ProcessBuilder(targetState, preceding...) {
		return "an earlier relabel config stops the target's alerts before the rebuilt stamp can apply", false
	}
	// An existing ID must not make a non-matching rebuilt stamp look valid.
	targetState.Del(AlertRuleLabelId)
	if !relabel.ProcessBuilder(targetState, promStamp) || targetState.Labels().Get(AlertRuleLabelId) != ruleID {
		return "earlier relabel configs change the target's labels so the rebuilt stamp would not match", false
	}
	// The rebuilt stamp's source labels and their values on the target: the
	// peer below must differ on at least one of them, at both ends of the
	// peer's own relabeling, to be provably distinct.
	original := StampEligibleLabels(EffectiveRuleLabels(target.groupLabels, target.rule.Labels))
	peerReason := func(reason, peerNS, peerName string) string {
		return fmt.Sprintf("%s another platform rule (%s/%s) blocks rebuilding", reason, peerNS, peerName)
	}
	for id, snapshots := range inventory {
		if id == ruleID {
			continue
		}
		for _, peer := range snapshots {
			if peer.rule.Alert != target.rule.Alert {
				continue
			}
			if peer.rule.Labels[AlertRuleLabelId] == ruleID {
				return peerReason("a rule carries this ID in its own labels and", peer.prNamespace, peer.prName), false
			}
			// The relabeled-rule cache keeps one entry per computed ID; a
			// peer sharing its ID with another rule cannot be tied to one
			// entry, which makes its post-relabel labels unverifiable.
			if len(snapshots) > 1 {
				return peerReason("its alert-rule ID is shared with a different rule and", peer.prNamespace, peer.prName), false
			}
			peerLabels := EffectiveRuleLabels(peer.groupLabels, peer.rule.Labels)
			peerLabels[managementlabels.AlertNameLabel] = peer.rule.Alert
			if StampMatchesDuringRelabeling(promStamp, peerLabels, preceding) {
				return peerReason("the rebuilt stamp would also match", peer.prNamespace, peer.prName), false
			}
			rrm.mu.RLock()
			cachedPeer, cached := rrm.relabeledRules[id]
			rrm.mu.RUnlock()
			if !cached {
				return peerReason("it is not in the relabeled-rule cache and", peer.prNamespace, peer.prName), false
			}
			// The entry may also be stale or belong to a same-ID clone in
			// another PrometheusRule; either way it does not describe this
			// peer and its post-relabel labels are unverifiable.
			if cachedPeer.Labels[PrometheusRuleLabelNamespace] != peer.prNamespace ||
				cachedPeer.Labels[PrometheusRuleLabelName] != peer.prName {
				return peerReason("its relabeled-rule cache entry belongs to a different PrometheusRule and", peer.prNamespace, peer.prName), false
			}
			if StampMatchesDuringRelabeling(promStamp, cachedPeer.Labels, nil) {
				return peerReason("the rebuilt stamp would also match the relabeled alerts of", peer.prNamespace, peer.prName), false
			}
			if IsDroppedRule(cachedPeer.Labels) {
				// The cache holds the peer's pre-relabel labels. If the peer
				// carries persisted ID-scoped Replace overrides they reapply
				// once it is restored, so its post-relabel labels cannot be
				// verified here.
				overrides, err := rrm.arcHasIDScopedOverrides(ctx, id)
				if err != nil {
					return fmt.Sprintf("verifying whether a dropped platform rule (%s/%s) carries ID-scoped overrides failed: %v", peer.prNamespace, peer.prName, err), false
				}
				if overrides {
					return peerReason("it is dropped with label overrides and", peer.prNamespace, peer.prName), false
				}
			}
			peerPost := FilterBusinessLabels(cachedPeer.Labels)
			distinct := slices.ContainsFunc(stamp.SourceLabels[1:], func(label osmv1.LabelName) bool {
				l := string(label)
				v, ok := peerLabels[l]
				// A missing label could come from the peer's expression.
				if !ok || strings.Contains(v, "{{") || v == original[l] {
					return false
				}
				// The label must differ at both ends of the peer's own
				// relabeling: an override that equalizes it later would let
				// the rebuilt stamp match the peer.
				pv, pok := peerPost[l]
				return pok && !strings.Contains(pv, "{{") && pv != original[l]
			})
			if !distinct {
				return peerReason("its expression may supply a stamp label on firing alerts; it cannot be proven distinct and", peer.prNamespace, peer.prName), false
			}
		}
	}
	return "", true
}

// arcHasIDScopedOverrides reports whether any plugin-visible AlertRelabelConfig
// holds an ID-scoped Replace override keyed to the given rule's alerts. Such
// overrides reapply after a restore, so a dropped peer carrying them has
// unverifiable post-relabel labels.
func (rrm *relabeledRulesManager) arcHasIDScopedOverrides(ctx context.Context, ruleID string) (bool, error) {
	arcs, err := rrm.alertRelabelConfigs.List(ctx, "")
	if err != nil {
		return false, fmt.Errorf("list AlertRelabelConfigs: %w", err)
	}
	quoted := regexp.QuoteMeta(ruleID)
	for i := range arcs {
		for _, cfg := range arcs[i].Spec.Configs {
			if cfg.Action != "Replace" {
				continue
			}
			if !slices.ContainsFunc(cfg.SourceLabels, func(l osmv1.LabelName) bool { return string(l) == AlertRuleLabelId }) {
				continue
			}
			if cfg.Regex == ruleID || cfg.Regex == quoted {
				return true, nil
			}
		}
	}
	return false, nil
}

// FilterBusinessLabels removes the pipeline's bookkeeping labels from a
// relabeled-rule cache entry so the remaining labels describe the labels the
// rule's alerts actually carry.
func FilterBusinessLabels(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		if strings.HasPrefix(k, "openshift_io_") || k == managementlabels.AlertNameLabel {
			continue
		}
		out[k] = v
	}
	return out
}
