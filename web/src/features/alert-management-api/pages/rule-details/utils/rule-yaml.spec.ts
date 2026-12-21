import { load } from 'js-yaml';

import {
  getRuleResourceWatch,
  toResourceYaml,
} from '@/features/alert-management-api/pages/rule-details/utils/rule-yaml';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/managed-object-factories';

it('watches the owning AlertingRule when the rule was generated from one', () => {
  expect(
    getRuleResourceWatch(
      makeManagedRule({
        source: 'platform',
        labels: {
          openshift_io_alerting_rule_name: 'my-platform-rules',
          openshift_io_prometheus_rule_name: 'my-platform-rules-generated',
          openshift_io_prometheus_rule_namespace: 'openshift-monitoring',
        },
      }),
    ),
  ).toEqual({
    groupVersionKind: { group: 'monitoring.openshift.io', version: 'v1', kind: 'AlertingRule' },
    name: 'my-platform-rules',
    namespace: 'openshift-monitoring',
    isList: false,
  });
});

it('watches the PrometheusRule when no AlertingRule owns it', () => {
  expect(
    getRuleResourceWatch(
      makeManagedRule({
        source: 'user',
        labels: {
          openshift_io_prometheus_rule_name: 'user-rules',
          openshift_io_prometheus_rule_namespace: 'team-a',
        },
      }),
    ),
  ).toEqual({
    groupVersionKind: { group: 'monitoring.coreos.com', version: 'v1', kind: 'PrometheusRule' },
    name: 'user-rules',
    namespace: 'team-a',
    isList: false,
  });
});

it.each([
  ['no resource name', { openshift_io_prometheus_rule_namespace: 'team-a' }],
  ['no namespace', { openshift_io_prometheus_rule_name: 'user-rules' }],
  ['no namespace for an AlertingRule', { openshift_io_alerting_rule_name: 'platform-alert-rules' }],
])('watches nothing when the rule reports %s', (_case, labels) => {
  expect(getRuleResourceWatch(makeManagedRule({ source: 'platform', labels }))).toBeNull();
});

it('serializes the resource unchanged except for managedFields', () => {
  const resource = {
    apiVersion: 'monitoring.coreos.com/v1',
    kind: 'PrometheusRule',
    metadata: {
      name: 'user-rules',
      namespace: 'team-a',
      labels: { 'app.kubernetes.io/managed-by': 'argocd' },
      managedFields: [{ manager: 'argocd-controller' }],
    },
    spec: { groups: [{ name: 'g', rules: [{ alert: 'A', expr: 'up == 0', for: '5m' }] }] },
  };

  const yaml = toResourceYaml(resource);

  expect(load(yaml)).toEqual({
    ...resource,
    metadata: {
      name: 'user-rules',
      namespace: 'team-a',
      labels: { 'app.kubernetes.io/managed-by': 'argocd' },
    },
  });
  expect(yaml.indexOf('metadata:')).toBeLessThan(yaml.indexOf('spec:'));
  expect(resource.metadata.managedFields).toHaveLength(1);
});
