import type {
  K8sGroupVersionKind,
  K8sResourceKind,
  WatchK8sResource,
} from '@openshift-console/dynamic-plugin-sdk';
import { dump } from 'js-yaml';

import type { ManagedRule } from '@/features/alert-management-api/types/types';

const ALERTING_RULE_GVK: K8sGroupVersionKind = {
  group: 'monitoring.openshift.io',
  version: 'v1',
  kind: 'AlertingRule',
};
const PROMETHEUS_RULE_GVK: K8sGroupVersionKind = {
  group: 'monitoring.coreos.com',
  version: 'v1',
  kind: 'PrometheusRule',
};

/**
 * The resource that defines the rule: the AlertingRule that generated the
 * rule's PrometheusRule (owner references are namespace-local, so both share a
 * namespace), otherwise the PrometheusRule itself. Null when the API reports
 * neither.
 */
export const getRuleResourceWatch = (
  rule: Pick<ManagedRule, 'labels' | 'namespace' | 'prometheusRuleName'>,
): WatchK8sResource | null => {
  const alertingRuleName = rule.labels?.openshift_io_alerting_rule_name;
  if (!rule.namespace || !(alertingRuleName || rule.prometheusRuleName)) {
    return null;
  }

  return {
    groupVersionKind: alertingRuleName ? ALERTING_RULE_GVK : PROMETHEUS_RULE_GVK,
    name: alertingRuleName || rule.prometheusRuleName,
    namespace: rule.namespace,
    isList: false,
  };
};

/** Serializes a fetched resource as `oc get -o yaml` does, without managedFields. */
export const toResourceYaml = (resource: K8sResourceKind): string => {
  const metadata = { ...resource.metadata };
  delete metadata.managedFields;

  return dump({ ...resource, metadata }, { noRefs: true, lineWidth: -1, sortKeys: false });
};
