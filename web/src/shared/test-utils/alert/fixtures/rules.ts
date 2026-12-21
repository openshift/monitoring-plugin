import type { AlertStates, Rule, RuleStates } from '@openshift-console/dynamic-plugin-sdk';

import type {
  AlertingRule,
  GetRulesResponse,
  PrometheusRuleGroup,
} from '@/shared/clients/alert-management-api/generated/api';
import { createPrometheusAlert } from '@/shared/test-utils/alert/fixtures/prometheus-alert';
import { fixtureTimeIso, minutesOffset } from '@/shared/test-utils/fixture-time';

const alertNames = [
  'WorkloadCPUHigh',
  'WorkloadMemoryHigh',
  'WorkloadDiskPressure',
  'WorkloadPodRestarts',
  'WorkloadQuotaNearLimit',
  'WorkloadRequestLatency',
  'WorkloadErrorRate',
  'WorkloadReplicaShortage',
  'WorkloadIngressFailures',
  'WorkloadQueueBacklog',
  'WorkloadCertificateExpiry',
  'WorkloadNetworkDrops',
  'WorkloadStorageLatency',
  'WorkloadJobFailures',
  'WorkloadContainerOOM',
  'WorkloadAPITimeouts',
  'WorkloadUnavailable',
  'WorkloadVolumeFull',
];
const severities = ['critical', 'warning', 'info'] as const;
const namespaces = ['production', 'payments', 'logging', 'analytics'];
const components = [
  'Compute',
  'Networking',
  'Storage',
  'Workload',
  'kube-apiserver',
  'etcd',
  'Scheduler',
  'Controller',
];

const platformRules = {
  name: 'platform-alerts',
  file: 'platform-alerts-mock',
  rules: [
    {
      name: 'ClusterNotUpgradeable',
      query: 'cluster_operator_conditions{condition="Upgradeable"} == 0',
      duration: 3600,
      labels: { severity: 'info' },
      alertNamespace: 'openshift-cluster-version',
      state: 'pending',
      activeAt: minutesOffset(-64),
      value: '0',
      summary: 'A cluster operator is blocking an upgrade.',
    },
    {
      name: 'Watchdog',
      query: 'vector(1)',
      duration: 0,
      labels: { severity: 'none', namespace: 'openshift-monitoring' },
      state: 'firing',
      activeAt: minutesOffset(-81),
      value: '1',
      summary: 'The alerting pipeline is functioning.',
    },
    {
      name: 'AlertmanagerReceiversNotConfigured',
      query: 'cluster:alertmanager_integrations:max == 0',
      duration: 600,
      labels: { severity: 'warning', namespace: 'openshift-monitoring' },
      state: 'firing',
      activeAt: minutesOffset(-80),
      value: '0',
      summary: 'Alertmanager has no notification receivers configured.',
    },
  ].map(({ name, query, duration, labels, alertNamespace, state, activeAt, value, summary }) => ({
    name,
    query,
    duration,
    labels: {
      ...labels,
      managed_cluster: 'mock-cluster-1',
      prometheus: 'openshift-monitoring/k8s',
    },
    annotations: {},
    alerts: [
      {
        labels: {
          alertname: name,
          namespace: alertNamespace ?? labels.namespace,
          severity: labels.severity,
        },
        annotations: { summary },
        state,
        activeAt,
        value,
      },
    ],
  })),
};

const namespaceRules = {
  file: 'alert-management-api-mock',
  name: 'user-workload-alerts',
  rules: [
    {
      alerts: [
        {
          activeAt: minutesOffset(-12),
          annotations: { summary: 'The checkout service is unavailable.' },
          labels: {
            alertname: 'ServiceUnavailable',
            namespace: 'production',
            severity: 'critical',
          },
          state: 'firing',
          value: '1',
        },
      ],
      annotations: {},
      duration: 0,
      labels: { prometheus: 'openshift-user-workload-monitoring', severity: 'critical' },
      name: 'ServiceUnavailable',
      query: 'up == 0',
      type: 'alerting',
    },
    {
      alerts: ['payments-1', 'payments-2'].map((pod) => ({
        activeAt: minutesOffset(-8),
        annotations: {
          summary: 'The payments service has high latency.',
          description: 'Requests to the payments service are exceeding the latency threshold.',
          runbook_url: 'https://example.com/runbooks/payments-latency',
        },
        labels: {
          alertname: 'HighRequestLatency',
          namespace: 'payments',
          severity: 'warning',
          pod,
        },
        state: 'firing',
        value: '1',
      })),
      annotations: {},
      duration: 0,
      labels: { prometheus: 'openshift-user-workload-monitoring', severity: 'warning' },
      name: 'HighRequestLatency',
      query: 'histogram_quantile(0.99, http_request_duration_seconds_bucket) > 1',
      type: 'alerting',
    },
    ...alertNames.map((name, index) => {
      const severity = severities[index % severities.length];
      return {
        alerts: [
          {
            activeAt: minutesOffset(-(index * 40 + 3)),
            annotations: { summary: `${name} is firing.` },
            labels: {
              alertname: name,
              namespace: namespaces[index % namespaces.length],
              severity,
              pod: `workload-${index + 1}`,
            },
            state: 'firing',
            value: '1',
          },
        ],
        annotations: {},
        duration: 0,
        labels: { prometheus: 'openshift-user-workload-monitoring', severity },
        name,
        query: `vector(${index + 1})`,
        type: 'alerting',
      };
    }),
    {
      alerts: Array.from({ length: 6 }, (_, index) => ({
        activeAt: minutesOffset(-index - 1),
        annotations: { summary: 'Requests to the API are slow.' },
        labels: {
          alertname: 'RepeatedRequestLatency',
          namespace: 'production',
          severity: index === 5 ? 'critical' : 'warning',
          pod: `api-${index + 1}`,
        },
        state: 'firing',
        value: '1',
      })),
      annotations: {},
      duration: 0,
      labels: { prometheus: 'openshift-user-workload-monitoring', severity: 'warning' },
      name: 'RepeatedRequestLatency',
      query: 'histogram_quantile(0.99, api_request_duration_seconds_bucket) > 1',
      type: 'alerting',
    },
    {
      alerts: [],
      annotations: {},
      duration: 0,
      labels: { prometheus: 'openshift-user-workload-monitoring', severity: 'warning' },
      name: 'WorkloadAvailability',
      query: 'up == 0',
      state: 'inactive',
      type: 'alerting',
    },
  ],
};

export function createPrometheusRuleGroups(): PrometheusRuleGroup[] {
  const groups: PrometheusRuleGroup[] = structuredClone([platformRules, namespaceRules]).map(
    (group) => ({
      ...group,
      interval: 30,
      limit: 0,
      evaluationTime: 0,
      lastEvaluation: fixtureTimeIso,
      rules: group.rules.map((rule) => ({
        ...rule,
        type: 'alerting',
        state: 'state' in rule ? rule.state : (rule.alerts[0]?.state ?? 'inactive'),
        keepFiringFor: 0,
        health: 'ok',
        evaluationTime: 0,
        lastEvaluation: fixtureTimeIso,
      })),
    }),
  );
  groups.forEach((group, groupIndex) => {
    group.rules.forEach((rule, ruleIndex) => {
      const component = components[(groupIndex + ruleIndex) % components.length];
      rule.labels.openshift_io_alert_rule_component = component;
      rule.labels.openshift_io_alert_rule_id = `rid_mock_${groupIndex}_${ruleIndex}`;
      rule.labels.openshift_io_alert_source =
        rule.labels.prometheus === 'openshift-monitoring/k8s' ? 'platform' : 'user';
      rule.labels.openshift_io_prometheus_rule_namespace =
        groupIndex === 0 ? 'openshift-monitoring' : namespaces[ruleIndex % namespaces.length];
      rule.labels.openshift_io_prometheus_rule_name = group.name;
      rule.labels.openshift_io_rule_managed_by = groupIndex === 0 ? 'operator' : 'gitops';
      rule.labels.team = groupIndex === 0 ? 'platform' : 'application';
      rule.labels.environment = ruleIndex % 2 === 0 ? 'production' : 'staging';
      // UI-only metadata until the management read API exposes enablement.
      // Keep pending examples available in the data-driven state filters.
      const hasPendingAlerts =
        rule.type === 'alerting' && rule.alerts.some((alert) => alert.state === 'pending');
      const alertingRuleEnabled = hasPendingAlerts || (groupIndex + ruleIndex) % 4 !== 0;
      Object.assign(rule, { alertingRuleEnabled });
      if (rule.type !== 'alerting') {
        return;
      }
      if (!alertingRuleEnabled) {
        rule.alerts = [];
        rule.state = 'inactive';
      }
      rule.alerts.forEach((alert, alertIndex) => {
        const resourceIndex = Math.floor(ruleIndex / 8) + Math.floor(alertIndex / 3) + 1;
        alert.labels.component = component;
        alert.labels.resource = `${component.toLowerCase()}-${resourceIndex}`;
      });
    });
  });
  groups[0].rules.push({
    type: 'recording',
    name: 'job:up:sum',
    query: 'sum(up) by (job)',
    labels: {},
    health: 'ok',
    evaluationTime: 0,
    lastEvaluation: fixtureTimeIso,
  });
  return groups;
}

export function createRulesResponse(groups = createPrometheusRuleGroups()): GetRulesResponse {
  return { data: { groups } };
}

/** Selects the original rule objects from an existing response. */
export const getAlertingRules = (response: GetRulesResponse): AlertingRule[] =>
  response.data.groups.flatMap((group) => group.rules).filter((rule) => rule.type === 'alerting');

export const createAlertingRules = (): AlertingRule[] => getAlertingRules(createRulesResponse());

/** SDK rules for the same evaluations returned by the management API fixtures. */
export function createSdkRules(response = createRulesResponse()): Rule[] {
  return getAlertingRules(response).map((rule) => ({
    ...rule,
    id: rule.labels.openshift_io_alert_rule_id,
    sourceId: rule.labels.openshift_io_alert_source,
    state: rule.state as RuleStates,
    alerts: rule.alerts.map((instance) => ({
      ...createPrometheusAlert(rule, instance),
      state: instance.state as AlertStates,
    })),
  }));
}
