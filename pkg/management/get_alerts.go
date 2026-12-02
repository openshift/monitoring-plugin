package management

import (
	"context"
	"fmt"
	"maps"
	"strings"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"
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
	alerts, warnings, err := c.k8sClient.PrometheusAlerts().FetchAlerts(ctx, req)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to get prometheus alerts: %w", err)
	}

	configs := c.k8sClient.RelabeledRules().Config()
	rules := c.k8sClient.RelabeledRules().List(ctx)

	result := make([]k8s.PrometheusAlert, 0, len(alerts))
	for _, alert := range alerts {
		// Only apply relabel configs for platform alerts. User workload alerts
		// already come from their own stack and should not be relabeled here.
		if alert.Labels[k8s.AlertSourceLabel] != k8s.AlertSourceUser {
			lb := labels.NewBuilder(labels.FromMap(alert.Labels))
			keep := relabel.ProcessBuilder(lb, configs...)
			if !keep {
				continue
			}
			alert.Labels = lb.Labels().Map()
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
			src := c.deriveAlertSource(bestRule.Labels)
			if src != "" {
				alert.Labels[k8s.AlertSourceLabel] = src
			}
			component, layer = classifyRuleLabels(withAlertSource(bestRule.Labels, src), bestRule.Alert)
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

// classifyRuleLabels derives the component and layer for an alerting rule
// from its labels and alert name using the shared matcher tables, the
// source-based layer fallback, and the rule-scoped static overrides. It does
// not resolve dynamic _from labels, which need runtime alert label values.
func classifyRuleLabels(ruleLabels map[string]string, alertName string) (string, string) {
	lbls := model.LabelSet{}
	for k, v := range ruleLabels {
		lbls[model.LabelName(k)] = model.LabelValue(v)
	}
	if _, ok := lbls["namespace"]; !ok {
		if ns := ruleLabels[k8s.PrometheusRuleLabelNamespace]; ns != "" {
			lbls["namespace"] = model.LabelValue(ns)
		}
	}
	if alertName != "" {
		lbls[model.LabelName(managementlabels.AlertNameLabel)] = model.LabelValue(alertName)
	}

	layer, component := alertcomponent.DetermineComponent(lbls)
	if component == "" || component == "Others" {
		component = "Others"
		layer = deriveLayerFromSource(ruleLabels)
	}

	component, layer = applyRuleScopedDefaults(ruleLabels, component, layer)
	return component, layer
}

// withAlertSource copies rule labels with the alert source set. Relabeled
// rules cache entries do not store the source label; setting it keeps layer
// derivation consistent with the rules endpoint, which classifies served
// rules that carry the source, and with alerts that miss the cache.
func withAlertSource(ruleLabels map[string]string, src string) map[string]string {
	if src == "" {
		return ruleLabels
	}
	labels := maps.Clone(ruleLabels)
	if labels == nil {
		labels = map[string]string{}
	}
	labels[k8s.AlertSourceLabel] = src
	return labels
}

func classifyFromAlertLabels(alertLabels map[string]string) (string, string) {
	lbls := model.LabelSet{}
	for k, v := range alertLabels {
		lbls[model.LabelName(k)] = model.LabelValue(v)
	}
	layer, component := alertcomponent.DetermineComponent(lbls)
	if component == "" || component == "Others" {
		component = "Others"
		layer = deriveLayerFromSource(alertLabels)
	}
	component, layer = applyRuleScopedDefaults(alertLabels, component, layer)
	return component, layer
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

// applyRuleScopedDefaults applies static classification labels from the rule.
func applyRuleScopedDefaults(ruleLabels map[string]string, component, layer string) (string, string) {
	if ruleLabels == nil {
		return component, layer
	}
	if v := strings.TrimSpace(ruleLabels[k8s.AlertRuleClassificationComponentKey]); v != "" {
		if classification.ValidateComponent(v) {
			component = v
		}
	}
	if v := strings.TrimSpace(ruleLabels[k8s.AlertRuleClassificationLayerKey]); v != "" {
		if classification.ValidateLayer(v) {
			layer = strings.ToLower(strings.TrimSpace(v))
		}
	}
	return component, layer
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
