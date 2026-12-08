import { TFunction } from 'i18next';

import {
  CMO_CLUSTER_OPERATOR_NAME,
  CMO_ID,
  COO_ID,
  COO_NAME,
  DEFAULT_CATALOG_SOURCE_NAMESPACE,
  LOGGING_CR_NAMESPACE,
  RED_HAT_CATALOG_SOURCE,
} from '@/features/overview/constants/const';
import {
  CapabilityDefinition,
  RequiredConfigDefinition,
  RequiredConfigType,
  RequiredOperatorDefinition,
  RequirementKind,
} from '@/features/overview/types/types';

const csvOperator = (
  id: string,
  title: string,
  operatorName: string,
  keywords: string,
): RequiredOperatorDefinition => ({
  id,
  title,
  operatorName,
  keywords,
  catalogSource: RED_HAT_CATALOG_SOURCE,
  catalogSourceNamespace: DEFAULT_CATALOG_SOURCE_NAMESPACE,
});

const customResourceConfig = (
  id: string,
  title: string,
  groupVersionKind: RequirementKind,
  requiredOperatorId: string,
  createNamespace?: string,
): RequiredConfigDefinition => ({
  id,
  title,
  type: RequiredConfigType.CustomResource,
  groupVersionKind,
  requiredOperatorId,
  createNamespace,
});

const monitoringFeatureConfig = (
  id: string,
  title: string,
  featureName: string,
): RequiredConfigDefinition => ({
  id,
  title,
  type: RequiredConfigType.MonitoringFeature,
  featureName,
  requiredOperatorId: COO_ID,
});

const uiPluginConfig = (
  id: string,
  title: string,
  pluginName: string,
): RequiredConfigDefinition => ({
  id,
  title,
  type: RequiredConfigType.UiPlugin,
  groupVersionKind: RequirementKind.UIPlugin,
  pluginName,
  requiredOperatorId: COO_ID,
});

export const getCapabilityDefinitions = (t: TFunction): CapabilityDefinition[] => {
  const clusterObservabilityOperator: RequiredOperatorDefinition = {
    id: COO_ID,
    title: t('Cluster Observability Operator'),
    operatorName: COO_NAME,
    keywords: 'cluster observability operator',
    catalogSource: RED_HAT_CATALOG_SOURCE,
    catalogSourceNamespace: DEFAULT_CATALOG_SOURCE_NAMESPACE,
  };

  const clusterMonitoringOperator: RequiredOperatorDefinition = {
    id: CMO_ID,
    title: t('Cluster Monitoring Operator'),
    operatorName: CMO_ID,
    clusterOperatorName: CMO_CLUSTER_OPERATOR_NAME,
  };

  return [
    {
      id: 'default-monitoring',
      title: t('Default Monitoring'),
      requiredLabels: [t('OpenShift'), t('CMO')],
      description: t(
        'Platform monitoring included with OpenShift. Prometheus, Alertmanager, and Thanos Querier collect metrics and manage alerts for core cluster components. Available under Observe → Metrics and Observe → Alerting.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/openshift_container_platform/latest/html/monitoring/about-ocp-monitoring',
      requiredOperators: [clusterMonitoringOperator],
      requiredConfigs: [],
    },
    {
      id: 'monitoring',
      title: t('User defined monitoring'),
      requiredLabels: [t('COO'), t('MonitoringStack')],
      description: t(
        'Deploy additional, customizable Prometheus and Alertmanager instances with MonitoringStack resources, for example to monitor selected namespaces with longer retention or remote write. Runs alongside the default OpenShift monitoring, which stays unchanged.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/red_hat_openshift_cluster_observability_operator/1-latest/html/installing_red_hat_openshift_cluster_observability_operator/configuring-the-cluster-observability-operator-to-monitor-a-service',
      requiredOperators: [clusterObservabilityOperator],
      requiredConfigs: [
        customResourceConfig(
          'monitoring-stack',
          t('COO MonitoringStack CR'),
          RequirementKind.MonitoringStack,
          COO_ID,
        ),
      ],
    },
    {
      id: 'logging',
      title: t('Logging'),
      requiredLabels: [t('COO'), t('Loki'), t('Logging')],
      description: t(
        'Query application, infrastructure, and audit logs. Available under Observe → Logs once configured.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/red_hat_openshift_cluster_observability_operator/1-latest/html/ui_plugins_for_red_hat_openshift_cluster_observability_operator/logging-ui-plugin',
      requiredOperators: [
        clusterObservabilityOperator,
        csvOperator('loki-operator', t('Loki Operator'), 'loki-operator', 'loki operator'),
        csvOperator(
          'clo-operator',
          t('Red Hat OpenShift Logging'),
          'cluster-logging',
          'openshift logging',
        ),
      ],
      requiredConfigs: [
        customResourceConfig(
          'loki-stack',
          t('LokiStack CR'),
          RequirementKind.LokiStack,
          'loki-operator',
          LOGGING_CR_NAMESPACE,
        ),
        customResourceConfig(
          'cluster-log-forwarder',
          t('ClusterLogForwarder CR'),
          RequirementKind.ClusterLogForwarder,
          'clo-operator',
          LOGGING_CR_NAMESPACE,
        ),
        uiPluginConfig('logging', t('COO Logging UI Plugin CR'), 'Logging'),
      ],
    },
    {
      id: 'distributed-tracing',
      title: t('Distributed tracing'),
      requiredLabels: [t('COO'), t('Tempo'), t('OpenTelemetry')],
      description: t(
        'Analyze microservice request latency and spans using distributed traces. Available under Observe → Traces once configured.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/red_hat_openshift_cluster_observability_operator/1-latest/html/ui_plugins_for_red_hat_openshift_cluster_observability_operator/distributed-tracing-ui-plugin',
      requiredOperators: [
        clusterObservabilityOperator,
        csvOperator('tempo-operator', t('Tempo Operator'), 'tempo-product', 'tempo operator'),
        csvOperator(
          'otel-operator',
          t('Red Hat build of OpenTelemetry'),
          'opentelemetry-product',
          'opentelemetry',
        ),
      ],
      requiredConfigs: [
        customResourceConfig(
          'tempo-stack',
          t('TempoStack CR'),
          RequirementKind.TempoStack,
          'tempo-operator',
        ),
        customResourceConfig(
          'otel-collector',
          t('OTELCollector'),
          RequirementKind.OpenTelemetryCollector,
          'otel-operator',
        ),
        uiPluginConfig(
          'distributed-tracking',
          t('COO Distributed Tracing UI Plugin CR'),
          'DistributedTracing',
        ),
      ],
    },
    {
      id: 'dashboards',
      title: t('Dashboards'),
      requiredLabels: [t('COO'), t('Perses')],
      description: t(
        'Create and manage custom Perses dashboards. Available under Observe → Dashboards once enabled.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/red_hat_openshift_cluster_observability_operator/1-latest/html/ui_plugins_for_red_hat_openshift_cluster_observability_operator/perses-dashboard',
      requiredOperators: [clusterObservabilityOperator],
      requiredConfigs: [
        monitoringFeatureConfig(
          'perses-dashboards',
          t('COO Monitoring UI Plugin CR (Perses feature)'),
          'perses',
        ),
      ],
    },
    {
      id: 'network-observability',
      title: t('Network observability'),
      requiredLabels: [t('NetObserv')],
      description: t(
        'Map network flows, cross-namespace traffic, and egress bottlenecks using eBPF. Available under Observe → Network Traffic once configured.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/openshift_container_platform/latest/html/network_observability/index',
      requiredOperators: [
        csvOperator(
          'network-observability',
          t('Network Observability'),
          'netobserv-operator',
          'network observability',
        ),
      ],
      requiredConfigs: [
        customResourceConfig(
          'flow-collector',
          t('FlowCollector CR'),
          RequirementKind.FlowCollector,
          'network-observability',
        ),
      ],
    },
    {
      id: 'signal-correlation',
      title: t('Signal correlation'),
      requiredLabels: [t('COO'), t('Korrel8r')],
      description: t(
        'Correlate metrics, logs, traces, and alerts across workloads. Available from the global header once enabled.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/red_hat_openshift_cluster_observability_operator/1-latest/html/ui_plugins_for_red_hat_openshift_cluster_observability_operator/troubleshooting-ui-plugin',
      requiredOperators: [clusterObservabilityOperator],
      requiredConfigs: [
        uiPluginConfig(
          'troubleshooting-panel',
          t('COO Troubleshooting Panel UI Plugin CR'),
          'TroubleshootingPanel',
        ),
      ],
    },
    {
      id: 'incident-detection',
      title: t('Incident detection'),
      requiredLabels: [t('COO'), t('Health Analyzer')],
      description: t(
        'Group alerts into actionable incidents to reduce noise. Available under Observe → Alerts → Incidents once enabled.',
      ),
      learnMoreUrl:
        'https://docs.redhat.com/en/documentation/red_hat_openshift_cluster_observability_operator/1-latest/html/ui_plugins_for_red_hat_openshift_cluster_observability_operator/monitoring-ui-plugin#coo-incident-detection-overview_monitoring-ui-plugin',
      requiredOperators: [clusterObservabilityOperator],
      requiredConfigs: [
        monitoringFeatureConfig(
          'monitoring-ui-plugin',
          t('COO Monitoring UI Plugin CR (Health Analyzer feature)'),
          'clusterHealthAnalyzer',
        ),
      ],
    },
  ];
};
