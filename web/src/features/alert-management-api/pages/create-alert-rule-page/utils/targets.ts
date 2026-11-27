import type { K8sModel, K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';

export const PrometheusRuleModel: K8sModel = {
  apiVersion: 'v1',
  apiGroup: 'monitoring.coreos.com',
  label: 'PrometheusRule',
  plural: 'prometheusrules',
  abbr: 'PR',
  kind: 'PrometheusRule',
  id: 'prometheusrule',
  labelPlural: 'PrometheusRules',
  namespaced: true,
};

export type PrometheusRuleOption = {
  name: string;
  namespace: string;
};

const toOption = (rule: K8sResourceKind): PrometheusRuleOption | null => {
  const name = rule.metadata?.name;
  const namespace = rule.metadata?.namespace;
  return name && namespace ? { name, namespace } : null;
};

export const toPrometheusRuleOptions = (rules: K8sResourceKind[]): PrometheusRuleOption[] =>
  rules
    .map(toOption)
    .filter((option): option is PrometheusRuleOption => option !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
