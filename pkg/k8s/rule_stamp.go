package k8s

import (
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	osmv1 "github.com/openshift/api/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"

	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// ValidateRuleStamp checks the escaped selector against the ARC API limit.
func ValidateRuleStamp(stamp osmv1.RelabelConfig) error {
	if utf8.RuneCountInString(stamp.Regex) > 2048 {
		return fmt.Errorf("escaped ID stamp regex exceeds the AlertRelabelConfig limit of 2048 characters")
	}
	return nil
}

// RuleStampPrefix returns live platform configs before a stamp in CMO order.
func RuleStampPrefix(arcs []osmv1.AlertRelabelConfig, arcName string, stampIndex int) ([]*relabel.Config, error) {
	arcs = slices.Clone(arcs)
	slices.SortFunc(arcs, func(a, b osmv1.AlertRelabelConfig) int { return strings.Compare(a.Name, b.Name) })
	var prefix []*relabel.Config
	for _, arc := range arcs {
		if arc.Namespace != ClusterMonitoringNamespace || arc.DeletionTimestamp != nil || arc.Name > arcName {
			continue
		}
		configs := arc.Spec.Configs
		if arc.Name == arcName {
			configs = configs[:stampIndex]
		}
		for _, raw := range configs {
			cfg, err := ToPromRelabelConfig(raw)
			if err != nil {
				return nil, fmt.Errorf("invalid relabel config in AlertRelabelConfig %s/%s: %w", arc.Namespace, arc.Name, err)
			}
			prefix = append(prefix, cfg)
		}
	}
	return prefix, nil
}

// RuleStampMatchesAtPosition tests each stamp using the rule labels at its
// position. For peers, an unresolved filter cannot prove an earlier halt.
func RuleStampMatchesAtPosition(prefix []*relabel.Config, stamp *relabel.Config, ruleLabels map[string]string, peer bool) bool {
	builder := labels.NewBuilder(labels.FromMap(ruleLabels))
	for _, cfg := range prefix {
		if peer && (cfg.Action == relabel.Keep || cfg.Action == relabel.Drop) && RuleRelabelInputsUnresolved(cfg, builder.Get) {
			continue
		}
		if !relabel.ProcessBuilder(builder, cfg) {
			return false
		}
	}
	if RuleRelabelInputsUnresolved(stamp, builder.Get) {
		return peer && !knownRelabelPrefixDisagrees(stamp, builder.Get)
	}
	// Inspect the stamp itself rather than a value already set by an earlier config.
	builder.Del(AlertRuleLabelId)
	relabel.ProcessBuilder(builder, stamp)
	return builder.Get(AlertRuleLabelId) == stamp.Replacement
}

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

// BuildRuleStamp builds the relabel config that pins the management ID to the
// alerts of one rule. stampLabels must be the rule's effective (group-merged)
// labels filtered by StampEligibleLabels: Prometheus fires group defaults on
// the alert, so a stamp built from rule-level labels alone can be wider than
// the rule and hit same-alertname peers.
func BuildRuleStamp(alertName string, stampLabels map[string]string, alertRuleId string) osmv1.RelabelConfig {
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
	return osmv1.RelabelConfig{
		SourceLabels: source,
		Regex:        pat,
		TargetLabel:  AlertRuleLabelId,
		Replacement:  alertRuleId,
		Action:       "Replace",
	}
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
	promAction := relabel.Action(strings.ToLower(action))
	switch promAction {
	case relabel.Replace, relabel.Keep, relabel.Drop, relabel.KeepEqual, relabel.DropEqual,
		relabel.HashMod, relabel.LabelMap, relabel.LabelDrop, relabel.LabelKeep, relabel.Lowercase, relabel.Uppercase:
	default:
		return nil, fmt.Errorf("unknown relabel action %q", cfg.Action)
	}
	regex := relabel.DefaultRelabelConfig.Regex
	if cfg.Regex != regex.String() {
		var err error
		regex, err = relabel.NewRegexp(cfg.Regex)
		if err != nil {
			return nil, err
		}
	}
	var source model.LabelNames
	for _, s := range cfg.SourceLabels {
		source = append(source, model.LabelName(s))
	}
	replacement := cfg.Replacement
	if replacement == "" {
		// CMO marshals relabel.Config, which omits an empty replacement.
		replacement = relabel.DefaultRelabelConfig.Replacement
	}
	config := &relabel.Config{
		SourceLabels:         source,
		Separator:            separator,
		TargetLabel:          string(cfg.TargetLabel),
		Regex:                regex,
		Replacement:          replacement,
		Modulus:              cfg.Modulus,
		Action:               promAction,
		NameValidationScheme: model.UTF8Validation,
	}
	if err := config.Validate(model.UTF8Validation); err != nil {
		return nil, err
	}
	return config, nil
}
