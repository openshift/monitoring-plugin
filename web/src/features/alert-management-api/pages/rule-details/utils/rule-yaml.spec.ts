import { load } from 'js-yaml';

import {
  isRuleResourceKnown,
  toRuleYaml,
} from '@/features/alert-management-api/pages/rule-details/utils/rule-yaml';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';

type YamlDocument = {
  apiVersion: string;
  kind: string;
  metadata: Record<string, string>;
  spec: { groups: { name: string; rules: Record<string, unknown>[] }[] };
};

const loadYaml = (yaml: string) => load(yaml) as YamlDocument;

it('renders a platform rule as an AlertingRule with its owning resource and group', () => {
  const yaml = toRuleYaml(
    makeManagedRule({
      name: 'ClusterDown',
      query: 'up == 0',
      duration: 300,
      keepFiringFor: 60,
      source: 'platform',
      groupName: 'platform-group',
      labels: {
        alertname: 'ClusterDown',
        severity: 'critical',
        team: 'platform',
        openshift_io_alert_rule_id: 'rid_example',
        openshift_io_alerting_rule_name: 'my-platform-rules',
      },
      annotations: { summary: 'A cluster is down.' },
    }),
  );
  const document = loadYaml(yaml);

  expect(document.apiVersion).toBe('monitoring.openshift.io/v1');
  expect(document.kind).toBe('AlertingRule');
  expect(document.metadata).toEqual({
    name: 'my-platform-rules',
    namespace: 'openshift-monitoring',
  });
  expect(document.spec.groups[0]!.name).toBe('platform-group');
  expect(document.spec.groups[0]!.rules[0]).toEqual({
    alert: 'ClusterDown',
    expr: 'up == 0',
    for: '5m',
    labels: { severity: 'critical', team: 'platform' },
    annotations: { summary: 'A cluster is down.' },
  });
});

it('falls back to the platform owning resource and group defaults', () => {
  const document = loadYaml(toRuleYaml(makeManagedRule({ source: 'platform', labels: {} })));

  expect(document.metadata).toEqual({
    name: 'platform-alert-rules',
    namespace: 'openshift-monitoring',
  });
  expect(document.spec.groups[0]!.name).toBe('platform-alert-rules');
});

it('renders a user rule as a PrometheusRule from its metadata labels and defaults its group', () => {
  const document = loadYaml(
    toRuleYaml(
      makeManagedRule({
        name: 'HighLatency',
        query: 'latency > 1',
        duration: 0,
        source: 'user',
        labels: {
          openshift_io_prometheus_rule_name: 'user-rules',
          openshift_io_prometheus_rule_namespace: 'team-a',
          severity: 'warning',
        },
        annotations: {},
      }),
    ),
  );

  expect(document.apiVersion).toBe('monitoring.coreos.com/v1');
  expect(document.kind).toBe('PrometheusRule');
  expect(document.metadata).toEqual({ name: 'user-rules', namespace: 'team-a' });
  expect(document.spec.groups[0]!.name).toBe('user-defined-rules');
  expect(document.spec.groups[0]!.rules[0]).toEqual({
    alert: 'HighLatency',
    expr: 'latency > 1',
    labels: { severity: 'warning' },
  });
});

it('formats sub-second rule durations in milliseconds', () => {
  const document = loadYaml(
    toRuleYaml(
      makeManagedRule({
        name: 'FastRule',
        query: 'up == 0',
        duration: 0.5,
        keepFiringFor: 0.25,
        source: 'user',
        labels: { openshift_io_prometheus_rule_name: 'user-rules' },
        annotations: {},
      }),
    ),
  );

  expect(document.spec.groups[0]!.rules[0]).toEqual({
    alert: 'FastRule',
    expr: 'up == 0',
    for: '500ms',
    keep_firing_for: '250ms',
  });
});

it('reports whether the owning resource is known', () => {
  expect(isRuleResourceKnown(makeManagedRule({ source: 'platform', labels: {} }))).toBe(true);
  expect(isRuleResourceKnown(makeManagedRule({ source: 'user', labels: {} }))).toBe(false);
  expect(
    isRuleResourceKnown(
      makeManagedRule({
        source: 'user',
        labels: { openshift_io_prometheus_rule_name: 'user-rules' },
      }),
    ),
  ).toBe(true);
});
