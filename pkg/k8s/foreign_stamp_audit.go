package k8s

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// ForeignStampPeer describes one live platform alerting rule a foreign-stamp
// audit must protect, together with the labels it inherits from its rule group.
type ForeignStampPeer struct {
	Rule        *monitoringv1.Rule
	GroupLabels map[string]string
	// ID is the rule's computed management ID.
	ID string
}

// ForeignStampConflict reports an AlertRelabelConfig whose ID stamp makes
// suppressing ruleID unsafe for another platform rule.
type ForeignStampConflict struct {
	// Arc is the "namespace/name" of the offending AlertRelabelConfig.
	Arc string
	// Unresolvable is true when the stamp's source labels cannot be
	// resolved from the labels the audit simulates. Rule expressions set
	// labels only on firing alerts, so such a stamp may match a peer even
	// though no simulated state shows it.
	Unresolvable bool
}

// RuleRelabelInputsUnresolved reports inputs missing from rule labels that
// can be supplied by a firing alert.
func RuleRelabelInputsUnresolved(config *relabel.Config, getLabel func(string) string) bool {
	if (config.Action == relabel.KeepEqual || config.Action == relabel.DropEqual) && unresolvedLabel(getLabel(config.TargetLabel)) {
		return true
	}
	return slices.ContainsFunc(config.SourceLabels, func(source model.LabelName) bool {
		return unresolvedLabel(getLabel(string(source)))
	})
}

func unresolvedLabel(value string) bool {
	return strings.Contains(value, "{{")
}

func knownRelabelPrefixDisagrees(config *relabel.Config, getLabel func(string) string) bool {
	unanchored, err := regexp.Compile(strings.TrimPrefix(config.Regex.String(), "^"))
	if err != nil {
		return false
	}
	want, _ := unanchored.LiteralPrefix()
	var known strings.Builder
	for i, source := range config.SourceLabels {
		if i > 0 {
			known.WriteString(config.Separator)
		}
		value := getLabel(string(source))
		if unresolvedLabel(value) {
			break
		}
		known.WriteString(value)
	}
	prefix := known.String()
	return !strings.HasPrefix(prefix, want) && !strings.HasPrefix(want, prefix)
}

// ProspectiveRuleDropConflict checks foreign stamps at the position of the
// proposed Drop, with the exact configs that would replace the existing ARC.
func ProspectiveRuleDropConflict(arcs []osmv1.AlertRelabelConfig, peers []ForeignStampPeer, ruleID, namespace, name string, configs []osmv1.RelabelConfig) (*ForeignStampConflict, error) {
	if len(configs) == 0 || !IsRuleIDDrop(configs[len(configs)-1], ruleID) {
		return nil, fmt.Errorf("prospective AlertRelabelConfig %s/%s must end with the rule ID Drop", namespace, name)
	}
	arcs = slices.DeleteFunc(slices.Clone(arcs), func(arc osmv1.AlertRelabelConfig) bool {
		return arc.Namespace != namespace || arc.DeletionTimestamp != nil || arc.Name == name
	})
	arcs = append(arcs, osmv1.AlertRelabelConfig{})
	prospective := &arcs[len(arcs)-1]
	prospective.Namespace, prospective.Name, prospective.Spec.Configs = namespace, name, configs
	slices.SortFunc(arcs, func(a, b osmv1.AlertRelabelConfig) int { return strings.Compare(a.Name, b.Name) })
	for i := range arcs {
		if arcs[i].Name == name {
			return foreignStampConflictAtDrop(arcs, i, len(configs)-1, peers, ruleID, true)
		}
	}
	return nil, fmt.Errorf("prospective AlertRelabelConfig %s/%s missing from the relabel pipeline", namespace, name)
}

// foreignStampConflictAtDrop replays the CMO-ordered prefix, including the
// earlier configs of the managed ARC. The snapshot's dropped marker cannot
// distinguish an independent halt from the Drop under audit.
func foreignStampConflictAtDrop(arcs []osmv1.AlertRelabelConfig, arcIndex, dropIndex int, peers []ForeignStampPeer, ruleID string, prospective bool) (*ForeignStampConflict, error) {
	type step struct {
		config *relabel.Config
		stamp  string
	}
	var prefix []step
	hasForeignStamp := false
	for i := 0; i <= arcIndex; i++ {
		arc := &arcs[i]
		configs := arc.Spec.Configs
		if i == arcIndex {
			configs = configs[:dropIndex]
		}
		for _, raw := range configs {
			var config *relabel.Config
			var err error
			if prospective && i == arcIndex {
				config, err = ToPromRelabelConfig(raw)
			} else {
				config, err = StoredPromRelabelConfig(arc.Namespace, arc.Name, raw)
			}
			if err != nil {
				return nil, fmt.Errorf("invalid relabel config in AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
			}
			if config == nil {
				continue
			}
			next := step{config: config}
			if i != arcIndex && config.Action == relabel.Replace &&
				config.TargetLabel == AlertRuleLabelId && (config.Replacement == ruleID || strings.Contains(config.Replacement, "$")) {
				next.stamp = arc.Namespace + "/" + arc.Name
				hasForeignStamp = true
			}
			prefix = append(prefix, next)
		}
	}
	if !hasForeignStamp {
		return nil, nil
	}

	for _, peer := range peers {
		if peer.ID == ruleID || peer.Rule.Alert == "" {
			continue
		}
		peerLabels := EffectiveRuleLabels(peer.GroupLabels, peer.Rule.Labels)
		peerLabels[managementlabels.AlertNameLabel] = peer.Rule.Alert
		initial := labels.FromMap(peerLabels)

		// Try both the authored labels and a conservative replay in which
		// a foreign stamp with unresolved inputs may match. A Keep or Drop
		// with unresolved inputs is not proof of an independent halt.
		for _, allowUnknown := range []bool{false, true} {
			builder := labels.NewBuilder(initial)
			unknownLabels := make(map[string]bool)
			getLabel := RuleRelabelLookup(builder, peerLabels, unknownLabels)
			var conflict *ForeignStampConflict
			for _, entry := range prefix {
				config := entry.config
				unknown := allowUnknown && RuleRelabelInputsUnresolved(config, getLabel)
				if unknown {
					switch config.Action {
					case relabel.Drop, relabel.Keep, relabel.DropEqual, relabel.KeepEqual:
						continue
					}
					if entry.stamp != "" && knownRelabelPrefixDisagrees(config, getLabel) {
						continue
					}
					// An unresolved conditional overwrite is not proof that
					// the foreign ID will be gone when the peer reaches Drop.
					if conflict != nil && entry.stamp == "" && config.Action == relabel.Replace &&
						config.TargetLabel == AlertRuleLabelId {
						continue
					}
					if entry.stamp == "" && MarkUnknownRelabelOutput(config, getLabel, unknownLabels) {
						continue
					}
				}
				stampsID := entry.stamp != "" && RelabelReplaceMatches(config, builder.Get)
				replaces := config.Action == relabel.Replace && RelabelReplaceMatches(config, builder.Get)
				if !relabel.ProcessBuilder(builder, config) {
					conflict = nil
					break
				}
				if replaces && !strings.Contains(config.TargetLabel, "$") {
					delete(unknownLabels, config.TargetLabel)
				}
				after := builder.Get(AlertRuleLabelId)
				if entry.stamp != "" && unknown {
					builder.Set(AlertRuleLabelId, ruleID)
					conflict = &ForeignStampConflict{Arc: entry.stamp, Unresolvable: true}
				} else if stampsID && after == ruleID {
					conflict = &ForeignStampConflict{Arc: entry.stamp, Unresolvable: allowUnknown}
				} else if after != ruleID {
					conflict = nil
				}
			}
			if conflict != nil {
				return conflict, nil
			}
		}
	}
	return nil, nil
}

// auditForeignIDStamps removes the Drop action from plugin-managed
// AlertRelabelConfigs whose rule ID a foreign AlertRelabelConfig stamps onto
// another platform rule's alerts. The drop-time check in the management API
// is check-then-act: a foreign AlertRelabelConfig created between the
// pre-write listing and the config update would otherwise silently suppress
// the peer's alerts for as long as the drop lives. Removing only the Drop
// action keeps the stamp and every other config in place. GitOps-managed
// configs are never rewritten.
func (rrm *relabeledRulesManager) auditForeignIDStamps(ctx context.Context) {
	arcs, err := rrm.alertRelabelConfigs.List(ctx, ClusterMonitoringNamespace)
	if err != nil {
		log.Errorf("foreign-stamp audit: failed to list AlertRelabelConfigs: %v", err)
		return
	}
	arcs = slices.DeleteFunc(slices.Clone(arcs), func(arc osmv1.AlertRelabelConfig) bool {
		return arc.Namespace != ClusterMonitoringNamespace || arc.DeletionTimestamp != nil
	})
	if len(arcs) == 0 {
		return
	}
	peers, counts := rrm.foreignStampInventory()
	if len(peers) == 0 {
		return
	}
	slices.SortFunc(arcs, func(a, b osmv1.AlertRelabelConfig) int { return strings.Compare(a.Name, b.Name) })
	for i := range arcs {
		arc := &arcs[i]
		ruleID := arc.Annotations[managementlabels.ARCAnnotationAlertRuleIDKey]
		if ruleID == "" || IsManagedByGitOps(arc.Annotations, arc.Labels) {
			continue
		}
		dropIdx := idDropConfigIndex(arc.Spec.Configs, ruleID)
		if dropIdx < 0 {
			continue
		}
		// The drop target must be uniquely identifiable: clones share the
		// computed ID, and with several rules behind it the audit cannot
		// tell which rule's alerts the Drop is allowed to suppress.
		if counts[ruleID] != 1 {
			continue
		}
		conflict, err := foreignStampConflictAtDrop(arcs, i, dropIdx, peers, ruleID, false)
		if err != nil {
			log.Errorf("foreign-stamp audit: failed to audit AlertRelabelConfig %s/%s: %v", arc.Namespace, arc.Name, err)
			continue
		}
		if conflict == nil {
			continue
		}
		updated := arc.DeepCopy()
		updated.Spec.Configs = slices.Delete(updated.Spec.Configs, dropIdx, dropIdx+1)
		updated.Annotations[managementlabels.ARCAnnotationDropRemovedReasonKey] = fmt.Sprintf(
			"AlertRelabelConfig %s may stamp rule ID %s onto another rule before the Drop; removed the Drop to avoid suppressing that rule's alerts",
			conflict.Arc, ruleID)
		if err := rrm.alertRelabelConfigs.Update(ctx, *updated); err != nil {
			log.Errorf("foreign-stamp audit: failed to update AlertRelabelConfig %s/%s: %v", arc.Namespace, arc.Name, err)
			continue
		}
		// Later ARCs must not treat the removed Drop as an independent halt.
		*arc = *updated
		if conflict.Unresolvable {
			log.Warnf("foreign-stamp audit: removed the Drop action from AlertRelabelConfig %s/%s: AlertRelabelConfig %s may stamp rule ID %s onto a different rule before the Drop, depending on labels unavailable to the audit", arc.Namespace, arc.Name, conflict.Arc, ruleID)
		} else {
			log.Warnf("foreign-stamp audit: removed the Drop action from AlertRelabelConfig %s/%s: AlertRelabelConfig %s stamps rule ID %s onto a different rule", arc.Namespace, arc.Name, conflict.Arc, ruleID)
		}
	}
}

// foreignStampInventory flattens the live platform alerting rules from the
// informer store with their computed management IDs, and counts rules per ID
// so the audit can require an unambiguous drop target.
func (rrm *relabeledRulesManager) foreignStampInventory() ([]ForeignStampPeer, map[string]int) {
	var peers []ForeignStampPeer
	counts := map[string]int{}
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
				counts[id]++
				peers = append(peers, ForeignStampPeer{
					Rule:        rule,
					GroupLabels: group.Labels,
					ID:          id,
				})
			}
		}
	}
	return peers, counts
}

// idDropConfigIndex returns the index of the Drop config suppressing ruleID,
// or -1 when there is none. A Drop with the same regex on other labels is
// not an ID-scoped Drop.
func idDropConfigIndex(configs []osmv1.RelabelConfig, ruleID string) int {
	for i := range configs {
		if IsRuleIDDrop(configs[i], ruleID) {
			return i
		}
	}

	return -1
}

// IsRuleIDDrop distinguishes an ID Drop from a Drop on other labels.
func IsRuleIDDrop(config osmv1.RelabelConfig, ruleID string) bool {
	return config.Action == "Drop" &&
		len(config.SourceLabels) == 1 && config.SourceLabels[0] == AlertRuleLabelId &&
		config.Regex == regexp.QuoteMeta(ruleID)
}
