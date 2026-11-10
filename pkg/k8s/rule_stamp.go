package k8s

import (
	"regexp"
	"sort"
	"strings"

	osmv1 "github.com/openshift/api/monitoring/v1"
	"github.com/prometheus/common/model"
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
