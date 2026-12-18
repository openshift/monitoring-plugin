package management

import (
	"context"
	"fmt"
	"strings"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"k8s.io/apimachinery/pkg/types"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/alertcomponent"
	"github.com/openshift/monitoring-plugin/pkg/classification"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

var cvoAlertNames = map[string]struct{}{
	"ClusterOperatorDown":     {},
	"ClusterOperatorDegraded": {},
}

func (c *client) EnrichAlerts(ctx context.Context, req k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
	configs := c.k8sClient.RelabeledRules().Config()
	req.DroppedAlertRelabelConfigs = configs
	alerts, warnings, err := c.k8sClient.PrometheusAlerts().FetchAlerts(ctx, req)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to get prometheus alerts: %w", err)
	}

	rules := c.k8sClient.RelabeledRules().List(ctx)
	var originalRules map[string][]monitoringv1.Rule
	if req.IncludeDropped {
		originalRules = make(map[string][]monitoringv1.Rule)
		for _, rule := range c.k8sClient.RelabeledRules().ListBeforeARC() {
			originalRules[rule.Alert] = append(originalRules[rule.Alert], rule)
		}
	}

	result := make([]k8s.PrometheusAlert, 0, len(alerts))
	for _, alert := range alerts {
		if req.IncludeDropped && alert.Labels[k8s.AlertSourceLabel] == k8s.AlertSourceUser &&
			alert.Labels[k8s.AlertBackendLabel] == k8s.AlertBackendThanos &&
			c.isPlatformTenancyCopy(alert.UpstreamLabels(), originalRules[alert.Labels[managementlabels.AlertNameLabel]]) {
			continue
		}
		// Only apply relabel configs for platform alerts. User workload alerts
		// already come from their own stack and should not be relabeled here.
		if alert.Labels[k8s.AlertSourceLabel] != k8s.AlertSourceUser {
			enriched, keep := alert.ApplyRelabelConfigs(configs...)
			if !keep {
				if !req.IncludeDropped {
					continue
				}
				enriched.Dropped = true
			}
			alert = *enriched
		}

		// Add calculated rule ID and source when not present (labels enrichment)
		c.setRuleIDAndSourceIfMissing(ctx, &alert, rules)

		// correlate alert -> base alert rule via subset matching against relabeled rules
		alertRuleId := alert.Labels[k8s.AlertRuleLabelId]
		component := ""
		layer := ""

		bestRule, corrId := correlateAlertToRule(alert.Labels, rules)
		if corrId != "" {
			alertRuleId = corrId
		}
		if bestRule == nil && alertRuleId != "" {
			if rule, ok := c.k8sClient.RelabeledRules().Get(ctx, alertRuleId); ok {
				bestRule = &rule
			}
		}

		if bestRule != nil {
			if src := c.deriveAlertSource(bestRule.Labels); src != "" {
				alert.Labels[k8s.AlertSourceLabel] = src
			}
			component, layer = classifyFromRule(bestRule, alert.Labels, alert.Labels[k8s.AlertSourceLabel])
		} else {
			component, layer = classifyFromAlertLabels(alert.Labels)
		}

		if cvoComponent, cvoLayer, ok := classifyCvoAlert(alert.Labels); ok {
			component = cvoComponent
			layer = cvoLayer
		}

		// Dynamic classification: _from labels on the rule point to alert labels
		// whose runtime values become the classification. Takes precedence over
		// static classification labels.
		if bestRule != nil {
			component, layer = ApplyDynamicClassification(bestRule.Labels, alert.Labels, component, layer)
		}

		// keep label and optional enriched fields consistent
		if alert.Labels[k8s.AlertRuleLabelId] == "" && alertRuleId != "" {
			alert.Labels[k8s.AlertRuleLabelId] = alertRuleId
		}
		alert.AlertRuleId = alertRuleId

		alert.AlertComponent = component
		alert.AlertLayer = layer

		delete(alert.Labels, managementlabels.ClassificationManagedByKey)

		result = append(result, alert)
	}

	return result, warnings, nil
}

// Only suppress tenancy copies when all matching original rules agree on
// platform ownership. Rule labels are subsets, so a more specific match
// does not rule out a workload rule with fewer static labels. A templated
// rule label cannot be verified against the rule snapshot, which stores
// the template text while alert labels carry the evaluated value, so
// templated labels are ignored rather than compared as text: a platform
// rule with templated labels still matches its evaluated alerts, and a
// workload rule with templated labels still vetoes the suppression. The
// alert labels are captured upstream: applyAlertMetadata has already
// replaced the source label on the tenancy copy, which would break the
// subset match against rules that set it explicitly.
func (c *client) isPlatformTenancyCopy(alertLabels map[string]string, rules []monitoringv1.Rule) bool {
	matched := false
	for _, rule := range rules {
		if !isStaticSubset(sanitizeRuleLabels(rule.Labels), alertLabels) {
			continue
		}
		if c.deriveAlertSource(rule.Labels) != k8s.AlertSourcePlatform {
			return false
		}
		matched = true
	}
	return matched
}

// isStaticSubset reports whether every static label in sub is present with
// the same value in sup. Templated values are skipped: the rule snapshot
// stores the template text, which never equals the evaluated value the
// alert carries.
func isStaticSubset(sub map[string]string, sup map[string]string) bool {
	for k, v := range sub {
		if strings.Contains(v, "{{") {
			continue
		}
		if sv, ok := sup[k]; !ok || sv != v {
			return false
		}
	}
	return true
}

func (c *client) setRuleIDAndSourceIfMissing(ctx context.Context, alert *k8s.PrometheusAlert, rules []monitoringv1.Rule) {
	if alert.Labels[k8s.AlertRuleLabelId] == "" {
		for _, existing := range rules {
			if existing.Alert != alert.Labels[managementlabels.AlertNameLabel] {
				continue
			}
			if !ruleMatchesAlert(existing.Labels, alert.Labels) {
				continue
			}
			rid := alertrule.GetAlertingRuleId(&existing)
			alert.Labels[k8s.AlertRuleLabelId] = rid
			if alert.Labels[k8s.AlertSourceLabel] == "" {
				if src := c.deriveAlertSource(existing.Labels); src != "" {
					alert.Labels[k8s.AlertSourceLabel] = src
				}
			}
			break
		}
	}
	if alert.Labels[k8s.AlertSourceLabel] != "" {
		return
	}
	if rid := alert.Labels[k8s.AlertRuleLabelId]; rid != "" {
		if existing, ok := c.k8sClient.RelabeledRules().Get(ctx, rid); ok {
			if src := c.deriveAlertSource(existing.Labels); src != "" {
				alert.Labels[k8s.AlertSourceLabel] = src
			}
		}
	}
}

func ruleMatchesAlert(existingRuleLabels, alertLabels map[string]string) bool {
	existingBusiness := filterBusinessLabels(existingRuleLabels)
	for k, v := range existingBusiness {
		lv, ok := alertLabels[k]
		if !ok || lv != v {
			return false
		}
	}
	return true
}

// correlateAlertToRule tries to find the base alert rule for the given alert labels
// by subset-matching against relabeled rules. Only rules with a matching alert
// name are considered.
func correlateAlertToRule(alertLabels map[string]string, rules []monitoringv1.Rule) (*monitoringv1.Rule, string) {
	alertName := alertLabels[managementlabels.AlertNameLabel]

	var (
		bestId         string
		bestRule       *monitoringv1.Rule
		bestLabelCount int
	)
	for i := range rules {
		rule := &rules[i]
		if rule.Alert != alertName {
			continue
		}
		ruleLabels := sanitizeRuleLabels(rule.Labels)
		if isSubset(ruleLabels, alertLabels) {
			if len(ruleLabels) > bestLabelCount {
				bestLabelCount = len(ruleLabels)
				bestRule = rule
				bestId = rule.Labels[k8s.AlertRuleLabelId]
			}
		}
	}
	if bestRule == nil {
		return nil, ""
	}
	return bestRule, bestId
}

// sanitizeRuleLabels removes meta labels that will not be present on alerts
func sanitizeRuleLabels(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for k, v := range in {
		if k == k8s.PrometheusRuleLabelNamespace || k == k8s.PrometheusRuleLabelName || k == k8s.AlertRuleLabelId {
			continue
		}
		out[k] = v
	}
	return out
}

// isSubset returns true if all key/value pairs in sub are present in sup
func isSubset(sub map[string]string, sup map[string]string) bool {
	for k, v := range sub {
		if sv, ok := sup[k]; !ok || sv != v {
			return false
		}
	}
	return true
}

func (c *client) deriveAlertSource(ruleLabels map[string]string) string {
	ns := ruleLabels[k8s.PrometheusRuleLabelNamespace]
	name := ruleLabels[k8s.PrometheusRuleLabelName]
	if ns == "" || name == "" {
		return ""
	}
	if c.isPlatformManagedPrometheusRule(types.NamespacedName{Namespace: ns, Name: name}) {
		return k8s.AlertSourcePlatform
	}
	return k8s.AlertSourceUser
}

// classifyFromRule derives the component and layer for a matched rule.
// alertLabels are the firing alert's labels: when the rule does not pin an
// explicit namespace label, the alert's namespace (the namespace of the
// affected entity) takes precedence over the PrometheusRule's own namespace,
// so general platform rules classify by what they fired for instead of where
// the rule is stored. alertSource is the alert source resolved for this rule
// (platform or user); it is checked before the rule's own labels so a
// platform rule outside openshift-monitoring still classifies as cluster,
// consistent with the alert-label path in classifyFromAlertLabels.
func classifyFromRule(rule *monitoringv1.Rule, alertLabels map[string]string, alertSource string) (string, string) {
	lbls := model.LabelSet{}
	for k, v := range rule.Labels {
		lbls[model.LabelName(k)] = model.LabelValue(v)
	}
	if _, ok := lbls["namespace"]; !ok {
		if ns := alertLabels["namespace"]; ns != "" {
			lbls["namespace"] = model.LabelValue(ns)
		} else if ns := rule.Labels[k8s.PrometheusRuleLabelNamespace]; ns != "" {
			lbls["namespace"] = model.LabelValue(ns)
		}
	}
	if rule.Alert != "" {
		lbls[model.LabelName(managementlabels.AlertNameLabel)] = model.LabelValue(rule.Alert)
	}

	layer, component := alertcomponent.DetermineComponent(lbls)
	if layer == "" || layer == alertcomponent.Unmatched {
		if isAffectedNamespace(alertLabels["namespace"]) {
			layer = "namespace"
		} else if alertSource == k8s.AlertSourcePlatform {
			layer = "cluster"
		} else {
			layer = deriveLayerFromSource(rule.Labels)
		}
	}

	return component, layer
}

func classifyFromAlertLabels(alertLabels map[string]string) (string, string) {
	lbls := model.LabelSet{}
	for k, v := range alertLabels {
		lbls[model.LabelName(k)] = model.LabelValue(v)
	}
	layer, component := alertcomponent.DetermineComponent(lbls)
	if layer == "" || layer == alertcomponent.Unmatched {
		if isAffectedNamespace(alertLabels["namespace"]) {
			layer = "namespace"
		} else {
			layer = deriveLayerFromSource(alertLabels)
		}
	}
	return component, layer
}

// isAffectedNamespace reports whether ns names a namespace that is not part
// of the platform itself. Alerts about entities in such namespaces belong to
// the namespace layer even when a platform stack evaluated the rule, so a
// general platform rule (for example TargetDown) firing for a user or
// managed-cluster namespace is not surfaced as a cluster-layer alert.
// kube-system hosts platform control-plane components and stays cluster-layered.
func isAffectedNamespace(ns string) bool {
	return ns != "" && ns != "kube-system" && !strings.HasPrefix(ns, "openshift-")
}

func deriveLayerFromSource(labels map[string]string) string {
	if labels[k8s.AlertSourceLabel] == k8s.AlertSourcePlatform {
		return "cluster"
	}
	if labels[k8s.PrometheusRuleLabelNamespace] == k8s.ClusterMonitoringNamespace {
		return "cluster"
	}
	promSrc := labels["prometheus"]
	if strings.HasPrefix(promSrc, "openshift-monitoring/") {
		return "cluster"
	}
	return "namespace"
}

// applyDynamicClassification handles _from labels: the rule label points to an
// alert label whose runtime value becomes the classification. _from takes
// precedence over static classification labels.
func ApplyDynamicClassification(ruleLabels, alertLabels map[string]string, component, layer string) (string, string) {
	if ruleLabels == nil {
		return component, layer
	}
	if from := strings.TrimSpace(ruleLabels[k8s.AlertRuleClassificationComponentFromKey]); from != "" {
		if classification.ValidatePromLabelName(from) {
			if v := strings.TrimSpace(alertLabels[from]); v != "" && classification.ValidateComponent(v) {
				component = v
			}
		}
	}
	if from := strings.TrimSpace(ruleLabels[k8s.AlertRuleClassificationLayerFromKey]); from != "" {
		if classification.ValidatePromLabelName(from) {
			if v := strings.ToLower(strings.TrimSpace(alertLabels[from])); classification.ValidateLayer(v) {
				layer = v
			}
		}
	}
	return component, layer
}

func classifyCvoAlert(alertLabels map[string]string) (string, string, bool) {
	if _, ok := cvoAlertNames[alertLabels[managementlabels.AlertNameLabel]]; !ok {
		return "", "", false
	}
	component := alertLabels["name"]
	if component == "" {
		component = "version"
	}
	return component, "cluster", true
}
