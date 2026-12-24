package management

import (
	"context"
	"fmt"
	"maps"
	"math"
	"path"
	"slices"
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

	cachedRules, configs := c.k8sClient.RelabeledRules().Snapshot(ctx)
	relabeledByAlert := indexRelabeledRules(cachedRules)
	// Namespace enforcement can make different user rules look identical.
	// A unique cached candidate isn't enough if two served rules claim it.
	userMatches := make(map[*k8s.AlertingRule]*monitoringv1.Rule)
	userClaims := make(map[*monitoringv1.Rule]int)
	for _, group := range groups {
		for _, entry := range group.Rules {
			if rule, ok := entry.(*k8s.AlertingRule); ok && rule.Labels[k8s.AlertSourceLabel] == k8s.AlertSourceUser {
				match := findRelabeledMatch(rule, group.File, group.Name, relabeledByAlert[rule.Name])
				userMatches[rule] = match
				userClaims[match]++
			}
		}
	}
	labelFilters := k8s.LabelsWithoutNamespace(req.Labels)
	applyFilters := req.State != "" || len(labelFilters) > 0

	// Deduplicate rules that carry the same openshift_io_alert_rule_id across
	// groups. This occurs when the same PrometheusRule group name is defined in
	// multiple CRDs — Prometheus returns separate groups with identical rules
	// that hash to the same ID after enrichment.
	seenIDs := make(map[string]struct{})
	seenRecordingIDs := make(map[string]struct{})

	filteredGroups := make([]k8s.PrometheusRuleGroup, 0, len(groups))
	for _, group := range groups {
		filteredRules := make([]k8s.Rule, 0, len(group.Rules))

		for _, entry := range group.Rules {
			var rule *k8s.AlertingRule
			switch typed := entry.(type) {
			case *k8s.AlertingRule:
				// make a shallow copy to avoid modifying response in place
				copy := *typed
				rule = &copy
				if _, exists := rule.Labels[k8s.AlertRuleDroppedLabel]; exists {
					rule.Labels = maps.Clone(rule.Labels)
					delete(rule.Labels, k8s.AlertRuleDroppedLabel)
				}
				rule.AlertingRuleEnabled = alertingRuleEnabled(rule, configs)
				match, user := userMatches[typed]
				if !user {
					match = findRelabeledMatch(rule, group.File, group.Name, relabeledByAlert[rule.Name])
				} else if userClaims[match] != 1 {
					match = nil
				}
				applyRelabeledRuleLabels(rule, match)
				// Classify after relabeling so cache-served override labels
				// (openshift_io_alert_rule_component/layer) are honored.
				// Dynamic _from labels are not resolved here: they need
				// live alert label values and are resolved on the alerts
				// endpoint only.
				rule.AlertComponent, rule.AlertLayer = classifyRuleLabels(rule.Labels, rule.Name)
			case *k8s.RecordingRule:
				if applyFilters {
					continue
				}
				if ruleID := typed.Labels[k8s.AlertRuleLabelId]; ruleID != "" {
					if _, seen := seenRecordingIDs[ruleID]; seen {
						continue
					}
					seenRecordingIDs[ruleID] = struct{}{}
				}
				filteredRules = append(filteredRules, entry)
				continue
			default:
				return nil, nil, fmt.Errorf("unsupported rule type %T", entry)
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

			if ruleID := rule.Labels[k8s.AlertRuleLabelId]; ruleID != "" {
				if _, seen := seenIDs[ruleID]; seen {
					continue
				}
				seenIDs[ruleID] = struct{}{}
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

// alertingRuleEnabled reports whether platform relabeling retains the rule.
// A false result means alert suppression, not disabled Prometheus evaluation.
// User-workload rules are unaffected by platform relabeling.
func alertingRuleEnabled(rule *k8s.AlertingRule, configs []*relabel.Config) bool {
	if rule.Labels[k8s.AlertSourceLabel] == k8s.AlertSourceUser {
		return true
	}
	lb := labels.NewBuilder(labels.FromMap(rule.Labels))
	lb.Del(k8s.AlertSourceLabel)
	lb.Set(managementlabels.AlertNameLabel, rule.Name)
	return relabel.ProcessBuilder(lb, configs...)
}

func indexRelabeledRules(rules []k8s.CachedRule) map[string][]k8s.CachedRule {
	byAlert := make(map[string][]k8s.CachedRule, len(rules))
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

func applyRelabeledRuleLabels(rule *k8s.AlertingRule, match *monitoringv1.Rule) {
	// Preserve plugin meta labels added during API fetch.
	source := ""
	if rule.Labels != nil {
		source = rule.Labels[k8s.AlertSourceLabel]
	}

	if match == nil || match.Labels == nil {
		if _, exists := rule.Labels[k8s.AlertRuleLabelId]; exists {
			rule.Labels = maps.Clone(rule.Labels)
			delete(rule.Labels, k8s.AlertRuleLabelId)
		}
		return
	}

	// Replace rule labels with the relabeled cache version so that actions which
	// remove/rename labels (e.g. LabelDrop/LabelKeep/LabelMap) are faithfully reflected.
	labelsOut := make(map[string]string, len(match.Labels)+1)
	for k, v := range match.Labels {
		if k != k8s.AlertRuleDroppedLabel {
			labelsOut[k] = v
		}
	}
	if source != "" {
		labelsOut[k8s.AlertSourceLabel] = source
	}
	if source == k8s.AlertSourceUser {
		if ns, ok := rule.Labels[userNamespaceLabel]; ok {
			labelsOut[userNamespaceLabel] = ns
		} else {
			delete(labelsOut, userNamespaceLabel)
		}
	}
	rule.Labels = labelsOut
}

// findRelabeledMatch returns the cached rule that corresponds to the served
// rule, or nil when no original spec uniquely matches. file and group are
// the served group's rule-file path and group name; candidates collected
// from other PrometheusRules — or other groups of the same PrometheusRule —
// are rejected so a stale served copy cannot borrow a replacement's ID.
func findRelabeledMatch(rule *k8s.AlertingRule, file, group string, candidates []k8s.CachedRule) *monitoringv1.Rule {
	var match *monitoringv1.Rule
	served := filterBusinessLabels(rule.Labels)
	user := rule.Labels[k8s.AlertSourceLabel] == k8s.AlertSourceUser
	servedNamespace, hasServedNamespace := served[userNamespaceLabel]
	if user {
		delete(served, userNamespaceLabel)
	}
	for i := range candidates {
		candidate := &candidates[i]
		if candidate.AmbiguousClone {
			// Same-ID copies with different effective labels are not
			// interchangeable. Leave the row unmanaged instead of lending
			// it an ID that cannot identify one copy.
			continue
		}
		if user != candidate.UserWorkload || !promRuleMatchesSpec(rule, &candidate.Rule) {
			continue
		}
		if user && len(candidate.PrometheusRuleFiles) > 1 {
			// A user-rule update edits a single PrometheusRule, so it cannot
			// cover a rule whose content lives in several CRs. The cache
			// entry records the owner CR's identity only; serving any one
			// copy with it would send rule edits to the wrong CR.
			continue
		}
		if !ruleFileMatches(file, candidate.PrometheusRuleFiles) {
			continue
		}
		origin, ok := originForServedGroup(candidate, group)
		if !ok {
			// Group provenance is part of the rule's identity: the same
			// content replaced in-place in another group is a different
			// rule, and a candidate without recorded origins cannot be
			// verified at all. Either way the row stays unmanaged.
			continue
		}
		original := filterBusinessLabels(origin.EffectiveLabels)
		if user {
			// promRuleMatchesSpec matches an enforcing serve through the
			// injected matcher, so the served expression differs from the
			// candidate as stored; the enforced namespace is verified
			// against the CR there and is the only label serve time may add
			// on top of the CR's own labels. Any other serve matches the
			// candidate exactly as stored, so its namespace label is
			// authored and must equal the original spec's, or the served
			// rule is a different spec: leave the row unmanaged.
			authoredNamespace, hasAuthoredNamespace := original[userNamespaceLabel]
			if canonicalizeExpr(rule.Query, "") == canonicalizeExpr(candidate.Expr.String(), "") &&
				(hasServedNamespace != hasAuthoredNamespace || servedNamespace != authoredNamespace) {
				continue
			}
			delete(original, userNamespaceLabel)
		}
		if !maps.Equal(served, original) {
			continue
		}
		if match != nil {
			return nil
		}
		match = &candidate.Rule
	}
	return match
}

// originForServedGroup returns the candidate origin recorded for the served
// group. An empty served group name cannot be verified, matching
// ruleFileMatches' leniency for unknown files, and accepts any origin;
// otherwise exactly the origin collected from that group matches. Candidates
// without recorded origins never match.
func originForServedGroup(candidate *k8s.CachedRule, group string) (k8s.RuleOrigin, bool) {
	if len(candidate.Origins) == 0 {
		return k8s.RuleOrigin{}, false
	}
	if group == "" {
		return candidate.Origins[0], true
	}
	for _, o := range candidate.Origins {
		if o.GroupName == group {
			return o, true
		}
	}
	return k8s.RuleOrigin{}, false
}

// userNamespaceLabel is the label the user workload Prometheus enforces on
// non-exempt rule, set to the rule's namespace.
const userNamespaceLabel = "namespace"

// ruleFileMatches reports whether a served rule group's file belongs to one
// of the PrometheusRules the cached candidate was collected from. The
// prometheus-operator names rule files "<namespace>-<name>-<uid>.yaml", and
// the same rule content defined in several CRs computes to one candidate
// recording every file. A file matching none of them means the served rule
// comes from a stale or replaced CR and must not borrow the candidate's
// management ID. An empty served file cannot be verified and is allowed;
// a candidate without recorded provenance never matches.
func ruleFileMatches(servedFile string, candidateFiles []string) bool {
	if servedFile == "" {
		return true
	}
	return slices.Contains(candidateFiles, path.Base(servedFile))
}

// promRuleMatchesSpec compares alertname, expression and duration.
func promRuleMatchesSpec(rule *k8s.AlertingRule, candidate *monitoringv1.Rule) bool {
	if rule == nil || candidate == nil {
		return false
	}
	candidateName := relabeledAlertName(candidate)
	if rule.Name == "" || candidateName == "" || rule.Name != candidateName {
		return false
	}
	candidateExpr := canonicalizeExpr(candidate.Expr.String(), "")
	if rule.Labels[k8s.AlertSourceLabel] == k8s.AlertSourceUser {
		// Namespaces listed in the user workload Prometheus
		// namespacesWithoutLabelEnforcement are served without the enforced
		// namespace label and without the injected matcher, while enforcing
		// namespaces serve the query with the matcher injected. A rule moved
		// between the two carries either form, so first compare the candidate
		// exactly as stored and only then the enforced form.
		servedExpr := canonicalizeExpr(rule.Query, "")
		if servedExpr != "" && servedExpr == candidateExpr &&
			durationMatches(rule.Duration, candidate.For) {
			return true
		}
		enforcedNamespace := rule.Labels[userNamespaceLabel]
		// The served rule file still ties the rule to its PrometheusRule, so
		// the namespace is only checked when present.
		if enforcedNamespace != "" && enforcedNamespace != candidate.Labels[k8s.PrometheusRuleLabelNamespace] {
			return false
		}
		return servedExpr == canonicalizeExpr(candidate.Expr.String(), enforcedNamespace) &&
			durationMatches(rule.Duration, candidate.For)
	}
	if canonicalizeExpr(rule.Query, "") != candidateExpr {
		return false
	}
	return durationMatches(rule.Duration, candidate.For)
}

func canonicalizeExpr(in, enforcedNamespace string) string {
	s := strings.TrimSpace(in)
	if s == "" {
		return ""
	}
	expr, err := parser.NewParser(parser.Options{}).ParseExpr(s)
	if err == nil && expr != nil {
		canonicalizeNode(expr, enforcedNamespace)
		return expr.String()
	}
	return normalizeSpaceOutsideQuotes(s)
}

// canonicalizeNode normalizes a parsed expression the same way the operator's
// namespace enforcer rewrites stored rules. The traversal mirrors
// prom-label-proxy's PromQLEnforcer, which deliberately never descends into
// aggregate parameters (topk/bottomk/quantile/limitk/...): the operator leaves
// selectors there untouched, so injecting the namespace matcher into them would
// stop the canonical form from matching the stored expression.
func canonicalizeNode(node parser.Node, enforcedNamespace string) {
	switch n := node.(type) {
	case parser.Expressions:
		for _, e := range n {
			canonicalizeNode(e, enforcedNamespace)
		}
	case *parser.AggregateExpr:
		sort.Strings(n.Grouping)
		// n.Param is skipped on purpose, mirroring the enforcer.
		canonicalizeNode(n.Expr, enforcedNamespace)
	case *parser.BinaryExpr:
		if n.VectorMatching != nil {
			sort.Strings(n.VectorMatching.MatchingLabels)
			sort.Strings(n.VectorMatching.Include)
		}
		canonicalizeNode(n.LHS, enforcedNamespace)
		canonicalizeNode(n.RHS, enforcedNamespace)
	case *parser.Call:
		for _, arg := range n.Args {
			canonicalizeNode(arg, enforcedNamespace)
		}
	case *parser.SubqueryExpr:
		canonicalizeNode(n.Expr, enforcedNamespace)
	case *parser.ParenExpr:
		canonicalizeNode(n.Expr, enforcedNamespace)
	case *parser.UnaryExpr:
		canonicalizeNode(n.Expr, enforcedNamespace)
	case *parser.MatrixSelector:
		canonicalizeNode(n.VectorSelector, enforcedNamespace)
	case *parser.VectorSelector:
		if enforcedNamespace != "" {
			// The operator replaces every authored namespace matcher with equality.
			n.LabelMatchers = slices.DeleteFunc(n.LabelMatchers, func(m *labels.Matcher) bool { return m.Name == userNamespaceLabel })
			n.LabelMatchers = append(n.LabelMatchers, labels.MustNewMatcher(labels.MatchEqual, userNamespaceLabel, enforcedNamespace))
		}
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
	}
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
