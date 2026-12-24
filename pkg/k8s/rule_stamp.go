package k8s

import (
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"

	osmv1 "github.com/openshift/api/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"

	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// StampEligibleLabels filters effective rule labels down to those that can
// safely pin the ID stamp to one rule: templated values expand on firing
// alerts, ";" separates matcher fields, and the ID and alertname are handled
// separately by the stamp itself.
func StampEligibleLabels(effective map[string]string) map[string]string {
	eligible := make(map[string]string, len(effective))
	for key, value := range effective {
		if strings.Contains(value, "{{") || strings.Contains(value, ";") || key == AlertRuleLabelId || key == managementlabels.AlertNameLabel {
			continue
		}
		eligible[key] = value
	}
	return eligible
}

// StampRegexLimit is the maxLength the AlertRelabelConfig API enforces on a
// relabel config's regex. A stamp regex beyond this limit is rejected by the
// API server, so stamp construction must stop before anything is written.
const StampRegexLimit = 2048

// BuildRuleStamp builds the relabel config that pins the management ID to the
// alerts of one rule. stampLabels must be the rule's effective (group-merged)
// labels filtered by StampEligibleLabels: Prometheus fires group defaults on
// the alert, so a stamp built from rule-level labels alone can be wider than
// the rule and hit same-alertname peers.
func BuildRuleStamp(alertName string, stampLabels map[string]string, alertRuleId string) (osmv1.RelabelConfig, error) {
	var keys []string
	for k := range stampLabels {
		if k == "namespace" {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	source := []osmv1.LabelName{managementlabels.AlertNameLabel}
	values := []string{alertName}
	for _, k := range keys {
		source = append(source, osmv1.LabelName(k))
		values = append(values, stampLabels[k])
	}
	pat := "^" + regexp.QuoteMeta(strings.Join(values, ";")) + "$"
	if len(pat) > StampRegexLimit {
		return osmv1.RelabelConfig{}, fmt.Errorf("the generated rule stamp regex is %d characters long, above the %d-character limit the AlertRelabelConfig API enforces on a regex: the rule's labels are too long to pin its identity", len(pat), StampRegexLimit)
	}
	return osmv1.RelabelConfig{
		SourceLabels: source,
		Regex:        pat,
		TargetLabel:  AlertRuleLabelId,
		Replacement:  alertRuleId,
		Action:       "Replace",
	}, nil
}

// RelabelConfigsBefore compiles configs preceding an ARC in the same
// namespace/name order used by the rule-label replay. It never sorts the
// caller's informer snapshots in place.
func RelabelConfigsBefore(arcs []osmv1.AlertRelabelConfig, namespace, name string) ([]*relabel.Config, error) {
	arcs = slices.Clone(arcs)
	slices.SortFunc(arcs, func(a, b osmv1.AlertRelabelConfig) int {
		if c := strings.Compare(a.Namespace, b.Namespace); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})
	var configs []*relabel.Config
	for _, arc := range arcs {
		if arc.Namespace > namespace || (arc.Namespace == namespace && arc.Name >= name) {
			break
		}
		for _, cfg := range arc.Spec.Configs {
			converted, err := ToPromRelabelConfig(cfg)
			if err != nil {
				return nil, fmt.Errorf("invalid relabel config in AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
			}
			configs = append(configs, converted)
		}
	}
	return configs, nil
}

// StampMatchesDuringRelabeling conservatively checks every intermediate peer
// state, not just its original and cached final labels. The merged secret's
// exact order is not observable here, so these checks cannot prove safety for
// arbitrary order permutations.
func StampMatchesDuringRelabeling(stamp *relabel.Config, ruleLabels map[string]string, configs []*relabel.Config) bool {
	lb := labels.NewBuilder(labels.FromMap(ruleLabels))
	matches := func() bool {
		probe := labels.NewBuilder(lb.Labels())
		return relabel.ProcessBuilder(probe, stamp) && probe.Labels().Get(AlertRuleLabelId) == stamp.Replacement
	}
	if matches() {
		return true
	}
	for _, cfg := range configs {
		if !relabel.ProcessBuilder(lb, cfg) {
			return false
		}
		if matches() {
			return true
		}
	}
	return false
}

// ToPromRelabelConfig converts an API relabel config to the Prometheus library
// representation used to evaluate the merged pipeline.
func ToPromRelabelConfig(cfg osmv1.RelabelConfig) (*relabel.Config, error) {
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
	out := &relabel.Config{
		SourceLabels:         source,
		Separator:            separator,
		TargetLabel:          string(cfg.TargetLabel),
		Regex:                regex,
		Replacement:          cfg.Replacement,
		Modulus:              cfg.Modulus,
		Action:               relabel.Action(strings.ToLower(action)),
		NameValidationScheme: model.UTF8Validation,
	}
	// A converted config must be safe to run: dropping the modulus of a
	// HashMod action would panic the pipeline walk with a divide by zero
	// instead of surfacing a conflict.
	if err := out.Validate(model.UTF8Validation); err != nil {
		return nil, err
	}
	return out, nil
}
