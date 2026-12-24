package management_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/stretchr/testify/require"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/management"
	"github.com/openshift/monitoring-plugin/pkg/management/testutils"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

func TestGetAlerts_ErrorPropagated(t *testing.T) {
	ctx := context.Background()
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return nil, nil, errors.New("failed to get alerts")
				},
			}
		},
	}
	client := management.New(ctx, mockK8s)

	_, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err == nil {
		t.Fatal("expected error, got nil")
	}
	if !strings.Contains(err.Error(), "failed to get prometheus alerts") {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestGetAlerts_ReturnsAllWithoutRelabelConfigs(t *testing.T) {
	ctx := context.Background()
	alert1 := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "Alert1", "severity": "warning", "namespace": "default"},
		State:  "firing",
	}
	alert2 := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "Alert2", "severity": "critical", "namespace": "kube-system"},
		State:  "pending",
	}
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert1, alert2}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 2 {
		t.Fatalf("expected 2 alerts, got %d", len(alerts))
	}
	if alerts[0].Labels[managementlabels.AlertNameLabel] != "Alert1" {
		t.Errorf("alert[0] name mismatch")
	}
	if alerts[1].Labels[managementlabels.AlertNameLabel] != "Alert2" {
		t.Errorf("alert[1] name mismatch")
	}
}

func TestGetAlerts_AppliesStaticClassificationFromRelabeledRule(t *testing.T) {
	ctx := context.Background()
	alert1 := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "Alert1", "severity": "warning", "namespace": "default"},
		State:  "firing",
	}

	rule := monitoringv1.Rule{
		Alert: "Alert1",
		Labels: map[string]string{
			"severity":                              "warning",
			"namespace":                             "default",
			k8s.PrometheusRuleLabelNamespace:        "openshift-monitoring",
			k8s.PrometheusRuleLabelName:             "test-rule",
			k8s.AlertRuleClassificationComponentKey: "networking",
			k8s.AlertRuleClassificationLayerKey:     "cluster",
		},
	}
	rule.Labels[k8s.AlertRuleLabelId] = alertrule.GetAlertingRuleId(&rule)

	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert1}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
		NamespaceFunc: func() k8s.NamespaceInterface {
			ns := &testutils.MockNamespaceInterface{}
			ns.SetMonitoringNamespaces(map[string]bool{"openshift-monitoring": true})
			return ns
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "networking" {
		t.Errorf("expected component=networking, got %q", alerts[0].AlertComponent)
	}
	if alerts[0].AlertLayer != "cluster" {
		t.Errorf("expected layer=cluster, got %q", alerts[0].AlertLayer)
	}
}

func TestGetAlerts_DerivesComponentFromAlertLabel(t *testing.T) {
	ctx := context.Background()
	alertWithName := k8s.PrometheusAlert{
		Labels: map[string]string{
			managementlabels.AlertNameLabel: "Alert1",
			"severity":                      "warning",
			"namespace":                     "default",
			"name":                          "kube_apiserver",
		},
		State: "firing",
	}

	rule := monitoringv1.Rule{
		Alert: "Alert1",
		Labels: map[string]string{
			"severity":                                  "warning",
			"namespace":                                 "default",
			k8s.PrometheusRuleLabelNamespace:            "openshift-monitoring",
			k8s.PrometheusRuleLabelName:                 "test-rule",
			k8s.AlertRuleClassificationComponentFromKey: "name",
			k8s.AlertRuleClassificationLayerKey:         "namespace",
		},
	}
	rule.Labels[k8s.AlertRuleLabelId] = alertrule.GetAlertingRuleId(&rule)

	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alertWithName}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
		NamespaceFunc: func() k8s.NamespaceInterface {
			ns := &testutils.MockNamespaceInterface{}
			ns.SetMonitoringNamespaces(map[string]bool{"openshift-monitoring": true})
			return ns
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "kube_apiserver" {
		t.Errorf("expected component=kube_apiserver, got %q", alerts[0].AlertComponent)
	}
	if alerts[0].AlertLayer != "namespace" {
		t.Errorf("expected layer=namespace, got %q", alerts[0].AlertLayer)
	}
}

func TestGetAlerts_DerivesLayerFromAlertLabel(t *testing.T) {
	ctx := context.Background()
	alertWithLayer := k8s.PrometheusAlert{
		Labels: map[string]string{
			managementlabels.AlertNameLabel: "Alert1",
			"severity":                      "warning",
			"namespace":                     "default",
			"tier":                          "Cluster",
		},
		State: "firing",
	}

	rule := monitoringv1.Rule{
		Alert: "Alert1",
		Labels: map[string]string{
			"severity":                              "warning",
			"namespace":                             "default",
			k8s.PrometheusRuleLabelNamespace:        "openshift-monitoring",
			k8s.PrometheusRuleLabelName:             "test-rule",
			k8s.AlertRuleClassificationComponentKey: "networking",
			k8s.AlertRuleClassificationLayerFromKey: "tier",
		},
	}
	rule.Labels[k8s.AlertRuleLabelId] = alertrule.GetAlertingRuleId(&rule)

	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alertWithLayer}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
		NamespaceFunc: func() k8s.NamespaceInterface {
			ns := &testutils.MockNamespaceInterface{}
			ns.SetMonitoringNamespaces(map[string]bool{"openshift-monitoring": true})
			return ns
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "networking" {
		t.Errorf("expected component=networking, got %q", alerts[0].AlertComponent)
	}
	// "Cluster" from alert label lowercased to "cluster"
	if alerts[0].AlertLayer != "cluster" {
		t.Errorf("expected layer=cluster, got %q", alerts[0].AlertLayer)
	}
}

func TestGetAlerts_UsesRuleLabelsAsDefaults(t *testing.T) {
	ctx := context.Background()
	alert := k8s.PrometheusAlert{
		Labels: map[string]string{
			"alertname":                             "AlertRuleDefaults",
			"severity":                              "warning",
			"namespace":                             "default",
			k8s.AlertRuleClassificationComponentKey: "team_a",
			k8s.AlertRuleClassificationLayerKey:     "namespace",
		},
		State: "firing",
	}

	rule := monitoringv1.Rule{
		Alert: "AlertRuleDefaults",
		Labels: map[string]string{
			"severity":                              "warning",
			"namespace":                             "default",
			k8s.AlertRuleClassificationComponentKey: "team_a",
			k8s.AlertRuleClassificationLayerKey:     "namespace",
			k8s.PrometheusRuleLabelNamespace:        "openshift-monitoring",
			k8s.PrometheusRuleLabelName:             "defaults-rule",
		},
	}
	rule.Labels[k8s.AlertRuleLabelId] = alertrule.GetAlertingRuleId(&rule)

	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "team_a" {
		t.Errorf("expected component=team_a, got %q", alerts[0].AlertComponent)
	}
	if alerts[0].AlertLayer != "namespace" {
		t.Errorf("expected layer=namespace, got %q", alerts[0].AlertLayer)
	}
}

func TestGetAlerts_FallsBackToDefaultWhenNoMatchingRule(t *testing.T) {
	ctx := context.Background()
	alert1 := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "Alert1", "severity": "warning", "namespace": "default"},
		State:  "firing",
	}
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert1}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc:   func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{} },
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "others" {
		t.Errorf("expected component=others, got %q", alerts[0].AlertComponent)
	}
	if alerts[0].AlertLayer != "namespace" {
		t.Errorf("expected layer=namespace, got %q", alerts[0].AlertLayer)
	}
}

func TestGetAlerts_FallsBackToDefaultWithMatchingRuleNoLabels(t *testing.T) {
	ctx := context.Background()
	alert1 := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "Alert1", "severity": "warning", "namespace": "default"},
		State:  "firing",
	}

	rule := monitoringv1.Rule{
		Alert: "Alert1",
		Labels: map[string]string{
			"severity":                       "warning",
			"namespace":                      "default",
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      "default-rule",
		},
	}
	rule.Labels[k8s.AlertRuleLabelId] = alertrule.GetAlertingRuleId(&rule)

	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert1}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "others" {
		t.Errorf("expected component=others, got %q", alerts[0].AlertComponent)
	}
	// The alert is about an entity in the default namespace, which is not a
	// platform namespace, so it belongs to the namespace layer.
	if alerts[0].AlertLayer != "namespace" {
		t.Errorf("expected layer=namespace, got %q", alerts[0].AlertLayer)
	}
}

func TestGetAlerts_ReturnsEmptyList(t *testing.T) {
	ctx := context.Background()
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 0 {
		t.Errorf("expected empty list, got %d", len(alerts))
	}
}

// A platform-managed rule in a cluster-monitoring namespace other than
// openshift-monitoring must classify as cluster via the resolved alert
// source, matching the alert-label classification path.
func TestGetAlerts_PlatformRuleOutsideOpenshiftMonitoringGetsClusterLayer(t *testing.T) {
	ctx := context.Background()
	alert := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "CustomPlatformAlert", "severity": "warning"},
		State:  "firing",
	}

	rule := monitoringv1.Rule{
		Alert: "CustomPlatformAlert",
		Labels: map[string]string{
			"severity":                       "warning",
			k8s.PrometheusRuleLabelNamespace: "custom-platform-rules",
			k8s.PrometheusRuleLabelName:      "my-platform-rule",
		},
	}
	rule.Labels[k8s.AlertRuleLabelId] = alertrule.GetAlertingRuleId(&rule)

	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
		NamespaceFunc: func() k8s.NamespaceInterface {
			ns := &testutils.MockNamespaceInterface{}
			ns.SetMonitoringNamespaces(map[string]bool{
				"openshift-monitoring":  true,
				"custom-platform-rules": true,
			})
			return ns
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if got := alerts[0].Labels[k8s.AlertSourceLabel]; got != k8s.AlertSourcePlatform {
		t.Errorf("expected alert source %q, got %q", k8s.AlertSourcePlatform, got)
	}
	if alerts[0].AlertLayer != "cluster" {
		t.Errorf("expected layer=cluster, got %q", alerts[0].AlertLayer)
	}
	if alerts[0].AlertComponent != "others" {
		t.Errorf("expected component=others, got %q", alerts[0].AlertComponent)
	}
}

// When an alert is correlated with its rule, classification runs on the
// rule's labels: a rule without a static namespace label is classified by
// the namespace the alert fired in (the affected entity's namespace), and
// only falls back to the PrometheusRule's own namespace when the alert
// carries no namespace either.
func TestGetAlerts_LinkedRuleClassificationUsesAlertNamespace(t *testing.T) {
	ctx := context.Background()
	newAlert := func() k8s.PrometheusAlert {
		return k8s.PrometheusAlert{
			Labels: map[string]string{
				managementlabels.AlertNameLabel: "KubePodCrashLooping",
				"severity":                      "warning",
				"namespace":                     "openshift-cnv",
			},
			State: "firing",
		}
	}

	rule := monitoringv1.Rule{
		Alert: "KubePodCrashLooping",
		Labels: map[string]string{
			"severity":                       "warning",
			k8s.PrometheusRuleLabelNamespace: k8s.ClusterMonitoringNamespace,
			k8s.PrometheusRuleLabelName:      "kubernetes.rules",
		},
	}
	rule.Labels[k8s.AlertRuleLabelId] = alertrule.GetAlertingRuleId(&rule)

	// Linked to its rule: the alert's firing namespace (openshift-cnv)
	// classifies it, not the rule's namespace (openshift-monitoring).
	linked := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{newAlert()}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
		NamespaceFunc: func() k8s.NamespaceInterface {
			ns := &testutils.MockNamespaceInterface{}
			ns.SetMonitoringNamespaces(map[string]bool{k8s.ClusterMonitoringNamespace: true})
			return ns
		},
	}

	alerts, _, err := management.New(ctx, linked).EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "openshift-virtualization-operator" || alerts[0].AlertLayer != "cluster" {
		t.Errorf("linked classification = (%q, %q), want (openshift-virtualization-operator, cluster)", alerts[0].AlertComponent, alerts[0].AlertLayer)
	}

	// Not linked: the alert's firing namespace classifies it.
	unlinked := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{newAlert()}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc:   func(_ context.Context) []monitoringv1.Rule { return nil },
				GetFunc:    func(_ context.Context, _ string) (monitoringv1.Rule, bool) { return monitoringv1.Rule{}, false },
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
	}

	alerts, _, err = management.New(ctx, unlinked).EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].AlertComponent != "openshift-virtualization-operator" || alerts[0].AlertLayer != "cluster" {
		t.Errorf("unlinked classification = (%q, %q), want (openshift-virtualization-operator, cluster)", alerts[0].AlertComponent, alerts[0].AlertLayer)
	}
}

// TestGetAlerts_UsesCachedRuleIDForGroupLabeledRules covers cached rules whose
// labels carry group labels merged in. The rule ID hash covers only the rule's
// own labels, so the alert's rule-ID label must be read from the cache instead
// of recomputed; a recomputed ID no longer matches the cache key and leaves
// clients reading the label with a 404 from the rule management endpoints.
func TestGetAlerts_UsesCachedRuleIDForGroupLabeledRules(t *testing.T) {
	ctx := context.Background()
	alert := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "Alert1", "team": "storage"},
		State:  "firing",
	}
	// The cache stores the rule with the group label merged into its labels,
	// stamped with the ID computed from the rule's own labels only.
	rule := monitoringv1.Rule{
		Alert: "Alert1",
		Labels: map[string]string{
			"team":                           "storage",
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      "test-rule",
			k8s.AlertRuleLabelId:             "rid_cached",
		},
	}
	// Sanity: recomputing the ID from the merged labels yields a different
	// value, which is exactly what the recomputation bug produced.
	if recomputed := alertrule.GetAlertingRuleId(&rule); recomputed == "rid_cached" {
		t.Fatal("test setup error: recomputed ID must differ from the cached ID")
	}

	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule { return []monitoringv1.Rule{rule} },
				GetFunc: func(_ context.Context, id string) (monitoringv1.Rule, bool) {
					if id == rule.Labels[k8s.AlertRuleLabelId] {
						return rule, true
					}
					return monitoringv1.Rule{}, false
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
		NamespaceFunc: func() k8s.NamespaceInterface {
			ns := &testutils.MockNamespaceInterface{}
			ns.SetMonitoringNamespaces(map[string]bool{"openshift-monitoring": true})
			return ns
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if got := alerts[0].Labels[k8s.AlertRuleLabelId]; got != "rid_cached" {
		t.Errorf("rule ID label: want cached %q, got %q", "rid_cached", got)
	}
	if got := alerts[0].AlertRuleId; got != "rid_cached" {
		t.Errorf("AlertRuleId field: want cached %q, got %q", "rid_cached", got)
	}
}

// TestGetAlerts_RelabelConfigsAndRulesComeFromOneSnapshot pins the invariant
// behind the relabel/enrichment split: the relabel configs and the cached
// rules must come from one snapshot. Reading them with separate calls could
// pair a stamp of one cache generation with the rules of another and stamp
// alerts with an ID the current rules no longer know.
func TestGetAlerts_RelabelConfigsAndRulesComeFromOneSnapshot(t *testing.T) {
	ctx := context.Background()
	rule := monitoringv1.Rule{
		Alert: "SlowStorage",
		Labels: map[string]string{
			managementlabels.AlertNameLabel: "SlowStorage",
			"team":                          "storage",
			k8s.AlertRuleLabelId:            "rid-current",
		},
	}
	// What a stale, separately-read generation of the cache would serve.
	staleRule := monitoringv1.Rule{
		Alert: "SlowStorage",
		Labels: map[string]string{
			managementlabels.AlertNameLabel: "SlowStorage",
			"team":                          "storage",
			k8s.AlertRuleLabelId:            "rid-stale",
		},
	}
	stampLabels := k8s.StampEligibleLabels(map[string]string{"team": "storage"})
	currentStamp, err := k8s.BuildRuleStamp("SlowStorage", stampLabels, "rid-current")
	if err != nil {
		t.Fatalf("building current stamp: %v", err)
	}
	currentConfig, err := k8s.ToPromRelabelConfig(currentStamp)
	if err != nil {
		t.Fatalf("converting current stamp: %v", err)
	}
	staleStamp, err := k8s.BuildRuleStamp("SlowStorage", stampLabels, "rid-stale")
	if err != nil {
		t.Fatalf("building stale stamp: %v", err)
	}
	staleConfig, err := k8s.ToPromRelabelConfig(staleStamp)
	if err != nil {
		t.Fatalf("converting stale stamp: %v", err)
	}
	alert := k8s.PrometheusAlert{
		Labels: map[string]string{managementlabels.AlertNameLabel: "SlowStorage", "team": "storage"},
		State:  "firing",
	}
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchAlertsFunc: func(_ context.Context, _ k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
					return []k8s.PrometheusAlert{alert}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				SnapshotFunc: func(_ context.Context) ([]k8s.CachedRule, []*relabel.Config) {
					return []k8s.CachedRule{{Rule: rule}}, []*relabel.Config{currentConfig}
				},
				ListFunc: func(_ context.Context) []monitoringv1.Rule {
					return []monitoringv1.Rule{staleRule}
				},
				ConfigFunc: func() []*relabel.Config {
					return []*relabel.Config{staleConfig}
				},
			}
		},
	}
	client := management.New(ctx, mockK8s)

	alerts, _, err := client.EnrichAlerts(ctx, k8s.GetAlertsRequest{})

	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(alerts) != 1 {
		t.Fatalf("want 1 alert, got %d", len(alerts))
	}
	if got := alerts[0].AlertRuleId; got != "rid-current" {
		t.Errorf("alert rule ID: want the snapshot's current %q, got %q", "rid-current", got)
	}
}

func TestGetAlerts_StampedFallbackUsesAlertSource(t *testing.T) {
	for _, source := range []string{k8s.AlertSourcePlatform, k8s.AlertSourceUser} {
		t.Run(source, func(t *testing.T) {
			namespace := "tenant"
			if source == k8s.AlertSourcePlatform {
				namespace = k8s.ClusterMonitoringNamespace
			}
			// The dropped copy carries the rule ID and the alert's source; the
			// fallback must classify the stamped alert from it, not from an
			// arbitrary same-ID rule of a different source.
			dropped := monitoringv1.Rule{
				Alert: "SharedAlert",
				Labels: map[string]string{
					k8s.AlertRuleLabelId:                    "shared",
					k8s.AlertRuleDroppedLabel:               k8s.AlertRuleDroppedValue,
					k8s.PrometheusRuleLabelNamespace:        namespace,
					k8s.PrometheusRuleLabelName:             "shared-rule",
					k8s.AlertRuleClassificationComponentKey: "networking",
				},
			}
			mock := &testutils.MockClient{
				PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
					return &testutils.MockPrometheusAlertsInterface{
						FetchAlertsFunc: func(context.Context, k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
							return []k8s.PrometheusAlert{{Labels: map[string]string{
								managementlabels.AlertNameLabel: "SharedAlert", k8s.AlertRuleLabelId: "shared", k8s.AlertSourceLabel: source,
							}}}, nil, nil
						},
					}
				},
				RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
					return &testutils.MockRelabeledRulesInterface{
						SnapshotRules: []monitoringv1.Rule{dropped},
						GetFunc: func(context.Context, string) (monitoringv1.Rule, bool) {
							t.Fatal("fallback must not use an arbitrary same-ID primary")
							return monitoringv1.Rule{}, false
						},
					}
				},
				NamespaceFunc: func() k8s.NamespaceInterface {
					return &testutils.MockNamespaceInterface{MonitoringNamespaces: map[string]bool{k8s.ClusterMonitoringNamespace: true}}
				},
			}
			alerts, _, err := management.New(t.Context(), mock).EnrichAlerts(t.Context(), k8s.GetAlertsRequest{})
			require.NoError(t, err)
			require.Len(t, alerts, 1)
			require.Equal(t, "networking", alerts[0].AlertComponent)
			require.Equal(t, source, alerts[0].Labels[k8s.AlertSourceLabel])
		})
	}
}

func TestGetAlerts_SharedRuleMatchKeepsAlertSource(t *testing.T) {
	for _, tc := range []struct {
		name, alertSource, ruleNs string
	}{
		{"user copy primary keeps platform alert source", k8s.AlertSourcePlatform, "app-team"},
		{"platform copy primary keeps user alert source", k8s.AlertSourceUser, k8s.ClusterMonitoringNamespace},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// One content-shared rule ID: the entry carries no source label
			// (production cache entries never do), so its primary copy can be
			// a user or platform copy regardless of the alert's own source.
			shared := monitoringv1.Rule{
				Alert: "SharedAlert",
				Labels: map[string]string{
					k8s.AlertRuleLabelId:                    "shared",
					k8s.PrometheusRuleLabelNamespace:        tc.ruleNs,
					k8s.PrometheusRuleLabelName:             "shared-rule",
					k8s.AlertRuleClassificationComponentKey: "networking",
				},
			}
			mock := &testutils.MockClient{
				PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
					return &testutils.MockPrometheusAlertsInterface{
						FetchAlertsFunc: func(context.Context, k8s.GetAlertsRequest) ([]k8s.PrometheusAlert, []string, error) {
							return []k8s.PrometheusAlert{{Labels: map[string]string{
								managementlabels.AlertNameLabel: "SharedAlert", k8s.AlertSourceLabel: tc.alertSource,
							}}}, nil, nil
						},
					}
				},
				RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
					return &testutils.MockRelabeledRulesInterface{SnapshotRules: []monitoringv1.Rule{shared}}
				},
				NamespaceFunc: func() k8s.NamespaceInterface {
					return &testutils.MockNamespaceInterface{MonitoringNamespaces: map[string]bool{k8s.ClusterMonitoringNamespace: true}}
				},
			}
			alerts, _, err := management.New(t.Context(), mock).EnrichAlerts(t.Context(), k8s.GetAlertsRequest{})
			require.NoError(t, err)
			require.Len(t, alerts, 1)
			require.Equal(t, "shared", alerts[0].AlertRuleId)
			require.Equal(t, "networking", alerts[0].AlertComponent)
			require.Equal(t, tc.alertSource, alerts[0].Labels[k8s.AlertSourceLabel])
		})
	}
}
