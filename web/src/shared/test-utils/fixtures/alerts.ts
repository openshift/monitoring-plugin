import {
  Alert,
  AlertSeverity,
  AlertStates,
  RuleStates,
} from '@openshift-console/dynamic-plugin-sdk';

import { fixtureTimeIso } from '@/shared/test-utils/fixture-time';

export const alertFixtures: Alert[] = [
  {
    name: 'Alert1',
    severity: AlertSeverity.Critical,
    namespace: 'openshift-monitoring',
    instance: 'instance-0',
  },
  {
    name: 'Alert1',
    severity: AlertSeverity.Critical,
    namespace: 'openshift-monitoring',
    instance: 'instance-1',
  },
  {
    name: 'Alert1',
    severity: AlertSeverity.Warning,
    namespace: 'openshift-monitoring',
    instance: 'instance-2',
  },
  {
    name: 'Alert3',
    severity: AlertSeverity.Critical,
    namespace: 'openshift-monitoring',
    instance: 'instance-3',
  },
  {
    name: 'Alert4',
    severity: AlertSeverity.Critical,
    namespace: 'workloads',
    instance: 'instance-4',
  },
  {
    name: 'Alert5',
    severity: AlertSeverity.Critical,
    namespace: 'workloads',
    instance: 'instance-5',
  },
  {
    name: 'Alert6',
    severity: AlertSeverity.Warning,
    namespace: 'workloads',
    instance: 'instance-6',
  },
  {
    name: 'Alert7',
    severity: AlertSeverity.Info,
    namespace: 'workloads',
    instance: 'instance-7',
  },
  {
    name: 'Alert8',
    severity: AlertSeverity.Info,
    namespace: 'workloads',
    instance: 'instance-8',
  },
  {
    name: 'Alert9',
    severity: AlertSeverity.Info,
    namespace: 'workloads',
    instance: 'instance-9',
  },
  {
    name: 'Alert10',
    severity: AlertSeverity.None,
    namespace: 'workloads',
    instance: 'instance-10',
  },
  {
    name: 'Alert11',
    severity: 'unknown',
    namespace: 'workloads',
    instance: 'instance-11',
  },
  {
    name: 'Alert12',
    severity: '',
    namespace: 'workloads',
    instance: 'instance-12',
  },
  {
    name: 'Alert13',
    severity: undefined,
    namespace: 'workloads',
    instance: 'instance-13',
  },
].map(({ name, severity, namespace, instance }) => ({
  activeAt: fixtureTimeIso,
  annotations: {
    description: 'This is a long alert description that should wrap within its column.',
    runbook_url: 'https://example.com/runbook',
    dashboard_url: 'https://example.com/dashboard',
  },
  labels: {
    alertname: name,
    severity,
    namespace,
    instance,
    pod: 'test-pod',
    resource: 'test-resource',
    team: 'payments',
  },
  rule: {
    id: name,
    name,
    labels: {},
    alerts: [],
    annotations: {},
    duration: 600,
    query: 'sum(rate(container_cpu_usage_seconds_total{namespace="test"}[5m])) > 1',
    state: RuleStates.Inactive,
    type: 'alerting',
  },
  state: AlertStates.Firing,
  value: '1',
}));
