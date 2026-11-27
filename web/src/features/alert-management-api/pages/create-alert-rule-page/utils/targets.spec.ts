import type { K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';

import { toPrometheusRuleOptions } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';

const rule = (name: string, namespace: string): K8sResourceKind => ({
  apiVersion: 'monitoring.coreos.com/v1',
  kind: 'PrometheusRule',
  metadata: { name, namespace },
});

describe('toPrometheusRuleOptions', () => {
  it('keeps the name and namespace of every rule, sorted by name', () => {
    expect(
      toPrometheusRuleOptions([rule('team-b-rules', 'team-b'), rule('team-a-rules', 'team-a')]),
    ).toEqual([
      { name: 'team-a-rules', namespace: 'team-a' },
      { name: 'team-b-rules', namespace: 'team-b' },
    ]);
  });

  it('drops rules without a name or a namespace', () => {
    expect(
      toPrometheusRuleOptions([
        rule('valid', 'team-a'),
        { metadata: { namespace: 'team-a' } },
        { metadata: { name: 'nameless-namespace' } },
        {},
      ]),
    ).toEqual([{ name: 'valid', namespace: 'team-a' }]);
  });

  it('returns nothing for an empty list', () => {
    expect(toPrometheusRuleOptions([])).toEqual([]);
  });
});
