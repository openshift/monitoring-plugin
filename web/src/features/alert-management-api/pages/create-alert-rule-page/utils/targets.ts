import { k8sListItems } from '@openshift-console/dynamic-plugin-sdk';
import type { K8sModel, K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';

import { fanOutRequests } from '@/features/alert-management-api/utils/fan-out-requests';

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

// pkg/management/management.go: IsClusterMonitoringNamespace.
const CLUSTER_MONITORING_LABEL = 'openshift.io/cluster-monitoring';
// pkg/k8s/external_management.go: IsManagedByGitOps and ownerReferences.
const GITOPS_KEY_PREFIX = 'argocd.argoproj.io/';
const MANAGED_BY_LABEL = 'app.kubernetes.io/managed-by';
const GITOPS_MANAGERS = ['openshift-gitops', 'argocd-cluster', 'argocd'];

const hasGitOpsMetadata = (rule: K8sResourceKind): boolean => {
  const metadata = rule.metadata ?? {};
  const labels = metadata.labels ?? {};
  const annotations = metadata.annotations ?? {};
  if (
    Object.keys(annotations).some((key) => key.startsWith(GITOPS_KEY_PREFIX)) ||
    Object.keys(labels).some((key) => key.startsWith(GITOPS_KEY_PREFIX))
  ) {
    return true;
  }
  const managedBy = (labels[MANAGED_BY_LABEL] ?? '').trim().toLowerCase();
  return GITOPS_MANAGERS.includes(managedBy) || managedBy.includes('gitops');
};

export const isExternallyManagedRule = (rule: K8sResourceKind): boolean =>
  hasGitOpsMetadata(rule) || (rule.metadata?.ownerReferences?.length ?? 0) > 0;

export const toTargetNamespaces = (projects: K8sResourceKind[]): string[] =>
  [
    ...new Set(
      projects.flatMap((project) => {
        const name = project.metadata?.name;
        const clusterMonitoring = project.metadata?.labels?.[CLUSTER_MONITORING_LABEL] === 'true';
        return name && !clusterMonitoring ? [name] : [];
      }),
    ),
  ].sort();

const toOption = (rule: K8sResourceKind): PrometheusRuleOption | null => {
  if (isExternallyManagedRule(rule)) {
    return null;
  }
  const name = rule.metadata?.name;
  const namespace = rule.metadata?.namespace;
  return name && namespace ? { name, namespace } : null;
};

export const toPrometheusRuleOptions = (rules: K8sResourceKind[]): PrometheusRuleOption[] =>
  rules
    .map(toOption)
    .filter((option): option is PrometheusRuleOption => option !== null)
    .sort((a, b) => a.name.localeCompare(b.name));

// Listing one project at a time is required for project-scoped users, but the
// cluster-wide list is tried first so fully privileged users need one request.
export type PrometheusRuleListing = {
  options: PrometheusRuleOption[];
  failedNamespaces: string[];
};

const listRules = (signal: AbortSignal, namespace?: string): Promise<K8sResourceKind[]> =>
  k8sListItems({
    model: PrometheusRuleModel,
    queryParams: namespace === undefined ? {} : { ns: namespace },
    requestInit: { signal },
  });

/**
 * Lists PrometheusRules with one cluster-wide request when permitted, falling
 * back to bounded per-project listings. A failed project is reported instead of
 * thrown: one forbidden project must not hide the rules in the rest.
 */
export const listPrometheusRules = async (
  namespaces: string[],
  signal: AbortSignal,
): Promise<PrometheusRuleListing> => {
  if (namespaces.length === 0) {
    return { options: [], failedNamespaces: [] };
  }

  const targets = new Set(namespaces);
  const { values, failedKeys } = await fanOutRequests<K8sResourceKind, string>({
    admin: async (signal) =>
      (await listRules(signal)).filter((rule) => targets.has(rule.metadata?.namespace ?? '')),
    keys: async () => namespaces,
    request: (namespace, signal) => listRules(signal, namespace),
    // The picker turns an all-project failure into an error itself.
    failIfAllFail: false,
    signal,
  });

  return {
    options: toPrometheusRuleOptions(values),
    failedNamespaces: failedKeys,
  };
};

export type PrometheusRuleGroup = {
  namespace: string;
  rules: PrometheusRuleOption[];
};

/** Rules grouped under their namespace, for the grouped picker. */
export const groupPrometheusRuleOptions = (
  options: PrometheusRuleOption[],
): PrometheusRuleGroup[] => {
  const byNamespace = new Map<string, Map<string, PrometheusRuleOption>>();
  for (const option of options) {
    const rules = byNamespace.get(option.namespace) ?? new Map<string, PrometheusRuleOption>();
    rules.set(option.name, option);
    byNamespace.set(option.namespace, rules);
  }

  return [...byNamespace.entries()]
    .map(([namespace, rules]) => ({
      namespace,
      rules: [...rules.values()].sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.namespace.localeCompare(b.namespace));
};

/** Keeps groups whose namespace or any rule matches the search text. */
export const filterPrometheusRuleGroups = (
  groups: PrometheusRuleGroup[],
  search: string,
): PrometheusRuleGroup[] => {
  const query = search.trim().toLowerCase();
  if (query === '') {
    return groups;
  }

  return groups.flatMap((group) => {
    if (group.namespace.toLowerCase().includes(query)) {
      return [group];
    }
    const rules = group.rules.filter((rule) => rule.name.toLowerCase().includes(query));
    return rules.length === 0 ? [] : [{ namespace: group.namespace, rules }];
  });
};
