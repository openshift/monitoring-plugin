package k8s

import (
	"context"
	"fmt"

	osmv1client "github.com/openshift/client-go/monitoring/clientset/versioned"
	routeclient "github.com/openshift/client-go/route/clientset/versioned"
	monitoringv1client "github.com/prometheus-operator/prometheus-operator/pkg/client/versioned"
	"github.com/sirupsen/logrus"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

var log = logrus.WithField("module", "k8s")

var _ Client = (*client)(nil)

type client struct {
	clientset             *kubernetes.Clientset
	monitoringv1clientset *monitoringv1client.Clientset
	osmv1clientset        *osmv1client.Clientset
	config                *rest.Config

	prometheusAlerts *prometheusAlerts

	prometheusRuleManager     *prometheusRuleManager
	alertRelabelConfigManager *alertRelabelConfigManager
	alertingRuleManager       *alertingRuleManager
	namespaceManager          *namespaceManager
	relabeledRulesManager     *relabeledRulesManager
	clusterMonitoringConfig   *clusterMonitoringConfigManager
}

func NewClient(ctx context.Context, config *rest.Config) (Client, error) {
	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create clientset: %w", err)
	}

	monitoringv1clientset, err := monitoringv1client.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create monitoringv1 clientset: %w", err)
	}

	osmv1clientset, err := osmv1client.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create osmv1 clientset: %w", err)
	}

	routeClientset, err := routeclient.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create route clientset: %w", err)
	}

	c := &client{
		clientset:             clientset,
		monitoringv1clientset: monitoringv1clientset,
		osmv1clientset:        osmv1clientset,
		config:                config,
	}

	c.prometheusRuleManager, err = newPrometheusRuleManager(ctx, monitoringv1clientset, config)
	if err != nil {
		return nil, fmt.Errorf("failed to create PrometheusRule manager: %w", err)
	}

	c.prometheusAlerts = newPrometheusAlerts(routeClientset, clientset.CoreV1(), config, c.prometheusRuleManager)
	// Rule events drop the cached user-rule namespace list so a
	// no-namespace fan-out sees newly created rules without waiting out
	// the cache TTL.
	err = c.prometheusRuleManager.onRuleChange(c.prometheusAlerts.nsCache.invalidate)
	if err != nil {
		return nil, fmt.Errorf("failed to add rule change handler: %w", err)
	}

	c.alertRelabelConfigManager, err = newAlertRelabelConfigManager(ctx, osmv1clientset, config)
	if err != nil {
		return nil, fmt.Errorf("failed to create alert relabel config manager: %w", err)
	}

	c.alertingRuleManager, err = newAlertingRuleManager(ctx, osmv1clientset, config)
	if err != nil {
		return nil, fmt.Errorf("failed to create alerting rule manager: %w", err)
	}

	c.namespaceManager, err = newNamespaceManager(ctx, clientset)
	if err != nil {
		return nil, fmt.Errorf("failed to create namespace manager: %w", err)
	}

	c.clusterMonitoringConfig, err = newClusterMonitoringConfigManager(ctx, clientset)
	if err != nil {
		return nil, fmt.Errorf("failed to create cluster monitoring config manager: %w", err)
	}

	c.relabeledRulesManager, err = newRelabeledRulesManager(ctx, c.namespaceManager, c.alertRelabelConfigManager, monitoringv1clientset, clientset)
	if err != nil {
		return nil, fmt.Errorf("failed to create relabeled rules config manager: %w", err)
	}

	return c, nil
}

func (c *client) TestConnection(_ context.Context) error {
	_, err := c.clientset.Discovery().ServerVersion()
	if err != nil {
		return fmt.Errorf("failed to connect to cluster: %w", err)
	}
	return nil
}

func (c *client) PrometheusAlerts() PrometheusAlertsInterface {
	return c.prometheusAlerts
}

func (c *client) PrometheusRules() PrometheusRuleInterface {
	return c.prometheusRuleManager
}

func (c *client) AlertRelabelConfigs() AlertRelabelConfigInterface {
	return c.alertRelabelConfigManager
}

func (c *client) AlertingRules() AlertingRuleInterface {
	return c.alertingRuleManager
}

func (c *client) RelabeledRules() RelabeledRulesInterface {
	return c.relabeledRulesManager
}

func (c *client) Namespace() NamespaceInterface {
	return c.namespaceManager
}
