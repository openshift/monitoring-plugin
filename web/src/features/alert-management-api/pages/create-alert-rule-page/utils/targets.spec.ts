import type { K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';

import {
  toPrometheusRuleOptions,
  toTargetNamespaces,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';

const rule = (
  name: string,
  namespace: string,
  metadata: Partial<K8sResourceKind['metadata']> = {},
): K8sResourceKind => ({
  apiVersion: 'monitoring.coreos.com/v1',
  kind: 'PrometheusRule',
  metadata: { name, namespace, ...metadata },
});

const project = (
  name: string | undefined,
  labels: Record<string, string> = {},
): K8sResourceKind => ({ metadata: { name, labels } });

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

  it('drops rules managed by Argo CD or an operator', () => {
    expect(
      toPrometheusRuleOptions([
        rule('plain', 'team-a'),
        rule('argocd-annotated', 'team-a', {
          annotations: { 'argocd.argoproj.io/sync-wave': '1' },
        }),
        rule('argocd-labelled', 'team-a', {
          labels: { 'argocd.argoproj.io/instance': 'platform-rules' },
        }),
        rule('gitops-managed', 'team-a', {
          labels: { 'app.kubernetes.io/managed-by': 'OpenShift-GitOps' },
        }),
        rule('operator-owned', 'team-a', {
          ownerReferences: [{ apiVersion: 'v1', kind: 'ConfigMap', name: 'owner', uid: 'uid' }],
        }),
      ]),
    ).toEqual([{ name: 'plain', namespace: 'team-a' }]);
  });

  it('returns nothing for an empty list', () => {
    expect(toPrometheusRuleOptions([])).toEqual([]);
  });
});

describe('toTargetNamespaces', () => {
  it('excludes the cluster monitoring namespace, dedupes, and sorts', () => {
    expect(
      toTargetNamespaces([
        project('team-b'),
        project('openshift-monitoring', { 'openshift.io/cluster-monitoring': 'true' }),
        project('team-a'),
        project('team-b'),
        project(undefined),
      ]),
    ).toEqual(['team-a', 'team-b']);
  });

  it('keeps namespaces with a non-true cluster monitoring label', () => {
    expect(
      toTargetNamespaces([project('team-a', { 'openshift.io/cluster-monitoring': 'false' })]),
    ).toEqual(['team-a']);
  });
});
