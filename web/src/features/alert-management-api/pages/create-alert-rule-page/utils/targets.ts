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

// Listing one project at a time is required (a cluster-scoped list is denied to
// project-scoped users), but issuing every request at once storms the API server
// on clusters with many projects.
const MAX_CONCURRENT_PROJECT_LISTINGS = 8;

export type PrometheusRuleListing = {
  options: PrometheusRuleOption[];
  failedNamespaces: string[];
};

/**
 * Lists PrometheusRules with bounded concurrency. A failed project is reported
 * instead of thrown: one forbidden project must not hide the rules in the rest.
 */
export const listPrometheusRules = async (
  namespaces: string[],
  list: (namespace: string) => Promise<K8sResourceKind[]>,
  concurrency = MAX_CONCURRENT_PROJECT_LISTINGS,
): Promise<PrometheusRuleListing> => {
  const options: PrometheusRuleOption[] = [];
  const failedNamespaces: string[] = [];
  let next = 0;

  const worker = async () => {
    while (next < namespaces.length) {
      const namespace = namespaces[next];
      next += 1;
      try {
        options.push(...toPrometheusRuleOptions(await list(namespace)));
      } catch {
        failedNamespaces.push(namespace);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, namespaces.length) }, () => worker()),
  );

  return { options, failedNamespaces };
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
  const query = search.trim().toLocaleLowerCase();
  if (query === '') {
    return groups;
  }

  return groups.flatMap((group) => {
    if (group.namespace.toLocaleLowerCase().includes(query)) {
      return [group];
    }
    const rules = group.rules.filter((rule) => rule.name.toLocaleLowerCase().includes(query));
    return rules.length === 0 ? [] : [{ namespace: group.namespace, rules }];
  });
};
