package management

import (
	"context"
	"fmt"
	"maps"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// EnrichRules retrieves Prometheus rule groups and applies relabeling.
// Non-fatal endpoint failures are returned as warnings.
func (c *client) EnrichRules(ctx context.Context, req k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
	groups, warnings, err := c.k8sClient.PrometheusAlerts().FetchRules(ctx, req)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to get prometheus rules: %w", err)
	}

	rules, configs, err := c.k8sClient.RelabeledRules().Snapshot(ctx)
	if err != nil {
		return nil, nil, err
	}
	relabeledByAlert := indexRelabeledRules(rules)
	labelFilters := k8s.LabelsWithoutNamespace(req.Labels)
	applyFilters := req.State != "" || len(labelFilters) > 0

	// Deduplicate rules that carry the same openshift_io_alert_rule_id across
	// groups. This occurs when the same PrometheusRule group name is defined in
	// multiple CRDs — Prometheus returns separate groups with identical rules
	// that hash to the same ID after enrichment.
	seenIDs := make(map[string]struct{})

	filteredGroups := make([]k8s.PrometheusRuleGroup, 0, len(groups))
	for _, group := range groups {
		filteredRules := make([]k8s.Rule, 0, len(group.Rules))

		for _, entry := range group.Rules {
			var rule *k8s.AlertingRule
			var ruleLabels map[string]string
			switch typed := entry.(type) {
			case *k8s.AlertingRule:
				// make a shallow copy to avoid modifying response in place
				copy := *typed
				rule = &copy
				applyRelabeledRuleLabels(rule, relabeledByAlert)
				ruleLabels = rule.Labels
			case *k8s.RecordingRule:
				if applyFilters {
					continue
				}
				ruleLabels = typed.Labels
			default:
				return nil, nil, fmt.Errorf("unsupported rule type %T", entry)
			}

			if ruleID := ruleLabels[k8s.AlertRuleLabelId]; ruleID != "" {
				if _, seen := seenIDs[ruleID]; seen {
					continue
				}
				seenIDs[ruleID] = struct{}{}
			}
			if rule == nil {
				filteredRules = append(filteredRules, entry)
				continue
			}

			if len(rule.Alerts) == 0 {
				if applyFilters {
					continue
				}
				rule.Alerts = []k8s.PrometheusRuleAlert{}
				filteredRules = append(filteredRules, rule)
				continue
			}

			relabeledAlerts := make([]k8s.PrometheusRuleAlert, 0, len(rule.Alerts))
			for _, alert := range rule.Alerts {
				if alert.State == "pending" || alert.State == "firing" {
					if alert.Labels[k8s.AlertSourceLabel] != k8s.AlertSourceUser {
						// Apply relabeling to the "real" alert labels only; preserve plugin meta labels.
						src := alert.Labels[k8s.AlertSourceLabel]
						in := make(map[string]string, len(alert.Labels))
						for k, v := range alert.Labels {
							in[k] = v
						}
						delete(in, k8s.AlertSourceLabel)

						lb := labels.NewBuilder(labels.FromMap(in))
						keep := relabel.ProcessBuilder(lb, configs...)
						if !keep {
							continue
						}
						alert.Labels = lb.Labels().Map()
						if src != "" {
							alert.Labels[k8s.AlertSourceLabel] = src
						}
					}
				}

				if req.State != "" && alert.State != req.State {
					continue
				}
				if !ruleAlertLabelsMatch(labelFilters, &alert) {
					continue
				}
				relabeledAlerts = append(relabeledAlerts, alert)
			}
			rule.Alerts = relabeledAlerts

			if applyFilters && len(rule.Alerts) == 0 {
				continue
			}

			filteredRules = append(filteredRules, rule)
		}

		group.Rules = filteredRules
		if applyFilters && len(group.Rules) == 0 {
			continue
		}
		filteredGroups = append(filteredGroups, group)
	}

	return filteredGroups, warnings, nil
}

func indexRelabeledRules(rules []monitoringv1.Rule) map[string][]monitoringv1.Rule {
	byAlert := make(map[string][]monitoringv1.Rule, len(rules))
	for _, rule := range rules {
		alertName := rule.Alert
		if alertName == "" && rule.Labels != nil {
			alertName = rule.Labels[managementlabels.AlertNameLabel]
		}
		if alertName == "" {
			continue
		}
		byAlert[alertName] = append(byAlert[alertName], rule)
	}
	return byAlert
}

func relabeledAlertName(rule *monitoringv1.Rule) string {
	if rule == nil {
		return ""
	}
	if rule.Alert != "" {
		return rule.Alert
	}
	if rule.Labels != nil {
		return rule.Labels[managementlabels.AlertNameLabel]
	}
	return ""
}

func applyRelabeledRuleLabels(rule *k8s.AlertingRule, relabeledByAlert map[string][]monitoringv1.Rule) {
	if rule == nil || rule.Name == "" {
		return
	}

	// Preserve plugin meta labels added during API fetch.
	source := ""
	if rule.Labels != nil {
		source = rule.Labels[k8s.AlertSourceLabel]
	}

	match := findRelabeledMatch(rule, relabeledByAlert[rule.Name])
	if match == nil || match.Labels == nil {
		return
	}

	// Replace rule labels with the relabeled cache version so that actions which
	// remove/rename labels (e.g. LabelDrop/LabelKeep/LabelMap) are faithfully reflected.
	labelsOut := make(map[string]string, len(match.Labels)+1)
	for k, v := range match.Labels {
		labelsOut[k] = v
	}
	if source != "" {
		labelsOut[k8s.AlertSourceLabel] = source
	}
	rule.Labels = labelsOut
}

func findRelabeledMatch(rule *k8s.AlertingRule, candidates []monitoringv1.Rule) *monitoringv1.Rule {
	// A unique alertname cannot be ambiguous; skip PromQL/label matching.
	if len(candidates) == 1 {
		return &candidates[0]
	}

	// Strict match first (preserves correctness when multiple rules share alertname).
	for i := range candidates {
		candidate := &candidates[i]
		if promRuleMatchesRelabeled(rule, candidate) {
			return candidate
		}
	}

	// If relabeling modified rule labels (e.g. severity), strict label matching may fail.
	// Retry on a best-effort basis using (alertname, expr, for) only. If this is ambiguous,
	// do not guess.
	var relaxed *monitoringv1.Rule
	for i := range candidates {
		candidate := &candidates[i]
		if rule == nil || candidate == nil {
			continue
		}
		candidateName := relabeledAlertName(candidate)
		if rule.Name == "" || candidateName == "" || rule.Name != candidateName {
			continue
		}
		if canonicalizePromQL(rule.Query) != canonicalizePromQL(candidate.Expr.String()) {
			continue
		}
		if !durationMatches(rule.Duration, candidate.For) {
			continue
		}
		if relaxed != nil {
			// ambiguous
			relaxed = nil
			break
		}
		relaxed = candidate
	}
	if relaxed != nil {
		return relaxed
	}
	return nil
}

func promRuleMatchesRelabeled(rule *k8s.AlertingRule, candidate *monitoringv1.Rule) bool {
	if rule == nil || candidate == nil {
		return false
	}
	candidateName := relabeledAlertName(candidate)
	if rule.Name == "" || candidateName == "" || rule.Name != candidateName {
		return false
	}
	if canonicalizePromQL(rule.Query) != canonicalizePromQL(candidate.Expr.String()) {
		return false
	}
	if !durationMatches(rule.Duration, candidate.For) {
		return false
	}
	if !maps.Equal(filterBusinessLabels(rule.Labels), filterBusinessLabels(candidate.Labels)) {
		return false
	}
	return true
}

func canonicalizePromQL(in string) string {
	s := strings.TrimSpace(in)
	if s == "" {
		return ""
	}
	expr, err := parser.NewParser(parser.Options{}).ParseExpr(s)
	if err == nil && expr != nil {
		parser.Inspect(expr, func(node parser.Node, _ []parser.Node) error {
			switch n := node.(type) {
			case *parser.VectorSelector:
				sort.Slice(n.LabelMatchers, func(i, j int) bool {
					mi, mj := n.LabelMatchers[i], n.LabelMatchers[j]
					if mi == nil || mj == nil {
						return mi != nil
					}
					if mi.Name != mj.Name {
						return mi.Name < mj.Name
					}
					if mi.Type != mj.Type {
						return mi.Type < mj.Type
					}
					return mi.Value < mj.Value
				})
			case *parser.AggregateExpr:
				sort.Strings(n.Grouping)
			case *parser.BinaryExpr:
				if n.VectorMatching != nil {
					sort.Strings(n.VectorMatching.MatchingLabels)
					sort.Strings(n.VectorMatching.Include)
				}
			}
			return nil
		})

		return expr.String()
	}
	return normalizeSpaceOutsideQuotes(s)
}

func normalizeSpaceOutsideQuotes(in string) string {
	if in == "" {
		return ""
	}
	in = strings.TrimSpace(in)

	var b strings.Builder
	b.Grow(len(in))

	inQuote := false
	escaped := false
	pendingSpace := false
	lastNoSpaceToken := false

	isNoSpaceToken := func(r rune) bool {
		switch r {
		case '(', ')', '{', '}', ',', '+', '-', '*', '/', '%', '^', '=', '!', '<', '>':
			return true
		default:
			return false
		}
	}

	for _, r := range in {
		if escaped {
			if pendingSpace {
				if !lastNoSpaceToken {
					b.WriteByte(' ')
				}
				pendingSpace = false
			}
			b.WriteRune(r)
			escaped = false
			lastNoSpaceToken = false
			continue
		}

		if inQuote && r == '\\' {
			if pendingSpace {
				if !lastNoSpaceToken {
					b.WriteByte(' ')
				}
				pendingSpace = false
			}
			b.WriteRune(r)
			escaped = true
			lastNoSpaceToken = false
			continue
		}

		if r == '"' {
			if pendingSpace {
				if !lastNoSpaceToken {
					b.WriteByte(' ')
				}
				pendingSpace = false
			}
			inQuote = !inQuote
			b.WriteRune(r)
			lastNoSpaceToken = false
			continue
		}

		if !inQuote && unicode.IsSpace(r) {
			pendingSpace = true
			continue
		}

		if pendingSpace && !lastNoSpaceToken && !isNoSpaceToken(r) {
			b.WriteByte(' ')
		}
		pendingSpace = false

		b.WriteRune(r)
		lastNoSpaceToken = !inQuote && isNoSpaceToken(r)
	}

	return strings.TrimSpace(b.String())
}

func durationMatches(seconds float64, duration *monitoringv1.Duration) bool {
	if duration == nil {
		return seconds == 0
	}
	parsed, err := model.ParseDuration(string(*duration))
	if err != nil {
		return false
	}
	return math.Abs(time.Duration(parsed).Seconds()-seconds) < 0.001
}

func ruleAlertLabelsMatch(labels map[string]string, alert *k8s.PrometheusRuleAlert) bool {
	for key, value := range labels {
		if alertValue, exists := alert.Labels[key]; !exists || alertValue != value {
			return false
		}
	}

	return true
}
