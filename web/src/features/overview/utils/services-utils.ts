import { K8sGroupVersionKind, K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';
import { get, isEmpty, isNil } from 'lodash-es';

import {
  CLUSTER_SCOPED_REQUIREMENT_KINDS,
  CSV_GROUP_VERSION_KIND,
  DEFAULT_CATALOG_SOURCE_NAMESPACE,
  OLM_COPIED_FROM_LABEL,
  RequirementGroupVersionKinds,
  UIPluginGroupVersionKind,
} from '@/features/overview/constants/const';
import {
  CapabilityDefinition,
  CapabilityStatus,
  ObservabilityCapability,
  RequiredConfig,
  RequiredConfigType,
  RequiredOperator,
  RequirementKind,
  RequirementStatus,
} from '@/features/overview/types/types';
import { ALL_NAMESPACES_KEY } from '@/shared/utils/utils';

export type RequirementResources = Record<
  RequirementKind,
  [K8sResourceKind[] | undefined, boolean, unknown]
>;

const OLM_PROPERTIES_ANNOTATION = 'olm.properties';
const OPERATOR_TYPE_ANNOTATION = 'operators.operatorframework.io/operator-type';
const NON_STANDALONE_OPERATOR_TYPE = 'non-standalone';
const CSV_PHASE_FAILED = 'Failed';
const CSV_PHASE_SUCCEEDED = 'Succeeded';
const CSV_REASON_COPIED = 'Copied';

const packageNameFromOlmProperties = (olmProperties: string): string | undefined => {
  try {
    const props: { type: string; value?: { packageName?: string } }[] = JSON.parse(olmProperties);
    const packageProp = props.find(
      (property) => property.type === 'olm.package' && property.value?.packageName,
    );
    return packageProp?.value?.packageName;
  } catch {
    return undefined;
  }
};

export const isCopiedCSV = (csv: K8sResourceKind): boolean =>
  csv?.status?.reason === CSV_REASON_COPIED ||
  Boolean(csv?.metadata?.labels?.[OLM_COPIED_FROM_LABEL]);

/** Matches OLM Installed Operators list: hide dependency CSVs unless they failed. */
export const isStandaloneCSV = (csv: K8sResourceKind): boolean =>
  csv?.metadata?.annotations?.[OPERATOR_TYPE_ANNOTATION] !== NON_STANDALONE_OPERATOR_TYPE ||
  csv?.status?.phase === CSV_PHASE_FAILED;

/** CSVs suitable for cluster-wide operator discovery (matches console all-namespaces list). */
export const filterCSVsForOperatorDiscovery = (
  csvs: K8sResourceKind[] | undefined,
): K8sResourceKind[] => csvs?.filter((csv) => !isCopiedCSV(csv) && isStandaloneCSV(csv)) ?? [];

const csvRecencyTimestamp = (csv: K8sResourceKind): number => {
  const timestamp = csv?.status?.lastUpdateTime ?? csv?.metadata?.creationTimestamp;
  return timestamp ? Date.parse(timestamp) : 0;
};

const pickNewestCSV = (candidates: K8sResourceKind[]): K8sResourceKind =>
  candidates.reduce((newest, candidate) =>
    csvRecencyTimestamp(candidate) > csvRecencyTimestamp(newest) ? candidate : newest,
  );

export const getCSVPackageName = (csv: K8sResourceKind): string | undefined => {
  const operatorLabel = Object.keys(csv?.metadata?.labels ?? {}).find((label) =>
    label.startsWith('operators.coreos.com/'),
  );

  if (operatorLabel) {
    return operatorLabel.replace('operators.coreos.com/', '').split('.')[0];
  }

  const olmProperties = csv?.metadata?.annotations?.[OLM_PROPERTIES_ANNOTATION];
  if (olmProperties) {
    const packageName = packageNameFromOlmProperties(olmProperties);
    if (packageName) {
      return packageName;
    }
  }

  return csv?.metadata?.name?.split('.')[0];
};

export const isUiPluginInstalled = (
  pluginType: string,
  uiPlugins: K8sResourceKind[] = [],
): boolean =>
  Boolean(pluginType) &&
  uiPlugins.some((plugin) => plugin.spec?.type?.toLowerCase() === pluginType.toLowerCase());

export const findCSVForSubscription = (
  subscription: K8sResourceKind | undefined,
  csvs: K8sResourceKind[] | undefined,
): K8sResourceKind | undefined => {
  const installedCSVName = subscription?.status?.installedCSV;
  const subscriptionNamespace = subscription?.metadata?.namespace;
  if (!installedCSVName || !subscriptionNamespace) {
    return undefined;
  }

  return filterCSVsForOperatorDiscovery(csvs).find(
    (csv) =>
      csv.metadata?.name === installedCSVName && csv.metadata?.namespace === subscriptionNamespace,
  );
};

const csvMatchesSubscriptionInstallProgress = (
  csv: K8sResourceKind,
  subscription: K8sResourceKind,
): boolean => {
  const targetNames = [subscription?.status?.currentCSV, subscription?.spec?.startingCSV];
  return (
    targetNames.includes(csv?.metadata?.name) &&
    csv?.metadata?.namespace === subscription?.metadata?.namespace &&
    !isCopiedCSV(csv)
  );
};

export const findCSVForSubscriptionInstallProgress = (
  subscription: K8sResourceKind | undefined,
  csvs: K8sResourceKind[] | undefined,
): K8sResourceKind | undefined =>
  csvs?.find((csv) => subscription && csvMatchesSubscriptionInstallProgress(csv, subscription));

export const findInstalledOperator = (
  packageName: string,
  csvs: K8sResourceKind[] | undefined,
): K8sResourceKind | undefined => {
  const candidates = filterCSVsForOperatorDiscovery(csvs).filter(
    (candidate) => getCSVPackageName(candidate) === packageName,
  );
  if (!candidates.length) {
    return undefined;
  }

  const succeeded = candidates.filter(
    (candidate) => candidate.status?.phase === CSV_PHASE_SUCCEEDED,
  );
  if (succeeded.length) {
    return pickNewestCSV(succeeded);
  }

  return pickNewestCSV(candidates);
};

const subscriptionHasResolvableCSV = (
  subscription: K8sResourceKind,
  csvs: K8sResourceKind[] | undefined,
): boolean =>
  Boolean(
    findCSVForSubscription(subscription, csvs) ||
    findCSVForSubscriptionInstallProgress(subscription, csvs),
  );

/** Subscriptions that are actively installing and do not yet have a matching CSV in the cluster. */
export const getInstallingSubscriptions = (
  subscriptions: K8sResourceKind[] | undefined,
  csvs: K8sResourceKind[] | undefined,
): K8sResourceKind[] =>
  subscriptions?.filter(
    (sub) => isNil(get(sub, 'status.installedCSV')) && !subscriptionHasResolvableCSV(sub, csvs),
  ) ?? [];

export const groupVersionKindToPath = (gvk: K8sGroupVersionKind): string =>
  `${gvk.group}~${gvk.version}~${gvk.kind}`;

export const editResourceKindPath = (resource: K8sResourceKind): string => {
  const [group, version] = resource.apiVersion.split('/');
  if (!group || !version) {
    return '#';
  }

  const base = resource.metadata.namespace
    ? `/k8s/ns/${resource.metadata.namespace}`
    : '/k8s/cluster';

  return (
    `${base}/${groupVersionKindToPath({ group, version, kind: resource.kind })}/` +
    `${resource.metadata.name}/yaml`
  );
};

/** Preselects the operator's catalog source so users don't pick between Red Hat and community. */
export const getOperatorCatalogURL = (operator: RequiredOperator): string => {
  const params = new URLSearchParams();
  if (operator.keywords) {
    params.set('keyword', operator.keywords);
  }
  if (operator.packageName && operator.catalogSource) {
    params.set(
      'selectedId',
      `${operator.packageName}-${operator.catalogSource}-` +
        `${operator.catalogSourceNamespace || DEFAULT_CATALOG_SOURCE_NAMESPACE}`,
    );
  }
  return `/catalog/all-namespaces?${params.toString()}`;
};

export const getNewPluginURL = (coo: K8sResourceKind): string =>
  coo
    ? `/k8s/ns/` +
      `${coo.metadata.namespace}/` +
      `${CSV_GROUP_VERSION_KIND}/` +
      `${coo.metadata.name}/` +
      `${groupVersionKindToPath(UIPluginGroupVersionKind)}/` +
      `~new`
    : '#';

const ALM_EXAMPLES_ANNOTATION = 'alm-examples';

export const getNamespaceFromAlmExamples = (
  csv: K8sResourceKind | undefined,
  kind: string,
): string | undefined => {
  const raw = csv?.metadata?.annotations?.[ALM_EXAMPLES_ANNOTATION];
  if (!raw) {
    return undefined;
  }

  try {
    const examples: K8sResourceKind[] = JSON.parse(raw);
    return examples.find((example) => example.kind === kind)?.metadata?.namespace;
  } catch {
    return undefined;
  }
};

export const buildNamespacedCreateResourcePath = (
  namespace: string,
  groupVersionKind: K8sGroupVersionKind,
): string => `/k8s/ns/${namespace}/${groupVersionKindToPath(groupVersionKind)}/~new`;

const findOwningOperator = (
  config: RequiredConfig,
  requiredOperators: RequiredOperator[],
): RequiredOperator | undefined => {
  if (config.requiredOperatorId) {
    return requiredOperators.find((operator) => operator.id === config.requiredOperatorId);
  }

  return requiredOperators.find((operator) => operator.csv);
};

/**
 * Namespace precedence for namespaced kinds: CSV `alm-examples`, `config.createNamespace`, then
 * `activeNamespace`. With none, links to the all-namespaces list so the user picks a project.
 */
export const getCreateResourceURL = (
  config: RequiredConfig,
  requiredOperators: RequiredOperator[],
  activeNamespace?: string,
): string | undefined => {
  if (config.type !== RequiredConfigType.CustomResource || !config.groupVersionKind) {
    return undefined;
  }

  const { groupVersionKind } = config;

  if (config.isClusterScoped) {
    return `/k8s/cluster/${groupVersionKindToPath(groupVersionKind)}/~new`;
  }

  const owningOperator = findOwningOperator(config, requiredOperators);
  const almExampleNamespace = getNamespaceFromAlmExamples(
    owningOperator?.csv,
    groupVersionKind.kind,
  );
  if (almExampleNamespace) {
    return buildNamespacedCreateResourcePath(almExampleNamespace, groupVersionKind);
  }

  const namespace =
    config.createNamespace ||
    (activeNamespace && activeNamespace !== ALL_NAMESPACES_KEY ? activeNamespace : undefined);
  if (namespace) {
    return buildNamespacedCreateResourcePath(namespace, groupVersionKind);
  }

  return `/k8s/all-namespaces/${groupVersionKindToPath(groupVersionKind)}`;
};

const getRequiredOperatorStatus = (
  operator?: K8sResourceKind,
  subscription?: K8sResourceKind,
): RequirementStatus => {
  if (!operator) {
    if (!subscription) {
      return RequirementStatus.Missing;
    }
    // OLM creates no CSV while resolution fails; without this it would look like it is installing.
    const resolutionFailed = (
      subscription.status?.conditions as { type?: string; status?: string }[] | undefined
    )?.some((condition) => condition.type === 'ResolutionFailed' && condition.status === 'True');
    return resolutionFailed ? RequirementStatus.Degraded : RequirementStatus.Progressing;
  }
  switch (operator.status?.phase) {
    case CSV_PHASE_SUCCEEDED:
      return RequirementStatus.Success;
    case CSV_PHASE_FAILED:
      return RequirementStatus.Degraded;
    default:
      // Pending, InstallReady, Installing, Replacing, Deleting, or not yet reported.
      return RequirementStatus.Progressing;
  }
};

type ClusterOperatorCondition = { type: string; status: string; message?: string };

const getClusterOperatorCondition = (
  clusterOperator: K8sResourceKind | undefined,
  type: string,
): ClusterOperatorCondition | undefined =>
  (clusterOperator?.status?.conditions as ClusterOperatorCondition[] | undefined)?.find(
    (condition) => condition.type === type,
  );

const isConditionTrue = (clusterOperator: K8sResourceKind, type: string): boolean =>
  getClusterOperatorCondition(clusterOperator, type)?.status === 'True';

/** Maps ClusterOperator conditions (as shown by `oc get clusteroperators`) to a status. */
export const getClusterOperatorStatus = (clusterOperator?: K8sResourceKind): RequirementStatus => {
  if (!clusterOperator) {
    return RequirementStatus.Missing;
  }
  // Progressing/Degraded are runtime conditions; an Available operator counts as installed.
  if (isConditionTrue(clusterOperator, 'Available')) {
    return RequirementStatus.Success;
  }
  if (isConditionTrue(clusterOperator, 'Degraded')) {
    return RequirementStatus.Degraded;
  }
  if (isConditionTrue(clusterOperator, 'Progressing')) {
    return RequirementStatus.Progressing;
  }
  if (getClusterOperatorCondition(clusterOperator, 'Available')?.status === 'False') {
    return RequirementStatus.Degraded;
  }
  return RequirementStatus.Progressing;
};

export const isPlatformOperator = (operator: RequiredOperator): boolean =>
  operator.groupVersionKind.kind ===
  RequirementGroupVersionKinds[RequirementKind.ClusterOperator].kind;

const getRequiredConfigStatus = (
  config: CapabilityDefinition['requiredConfigs'][number],
  requirementResources: RequirementResources,
): RequirementStatus => {
  const [uiPlugins] = requirementResources[RequirementKind.UIPlugin];

  if (config.type === RequiredConfigType.UiPlugin) {
    return isUiPluginInstalled(config.pluginName ?? '', uiPlugins)
      ? RequirementStatus.Success
      : RequirementStatus.Missing;
  }

  if (config.type === RequiredConfigType.MonitoringFeature) {
    const monitoringPlugin = uiPlugins?.find((plugin) => plugin.metadata.name === 'monitoring');
    return monitoringPlugin?.spec?.monitoring?.[config.featureName]?.enabled === true
      ? RequirementStatus.Success
      : RequirementStatus.Missing;
  }

  if (!config.groupVersionKind) {
    return RequirementStatus.Missing;
  }

  const [resources, loaded, error] = requirementResources[config.groupVersionKind] ?? [
    [],
    false,
    undefined,
  ];
  if (!loaded || error) {
    return RequirementStatus.Missing;
  }
  return resources?.length ? RequirementStatus.Success : RequirementStatus.Missing;
};

const getCapabilityStatus = (
  requiredOperators: RequiredOperator[],
  requiredConfigs: RequiredConfig[],
): CapabilityStatus => {
  const statuses = [
    ...requiredOperators.map((operator) => operator.status),
    ...requiredConfigs.map((config) => config.status ?? RequirementStatus.Missing),
  ];

  if (isEmpty(statuses) || statuses.every((status) => status === RequirementStatus.Success)) {
    return CapabilityStatus.Ready;
  }
  if (statuses.includes(RequirementStatus.Degraded)) {
    return CapabilityStatus.Failed;
  }
  if (statuses.includes(RequirementStatus.Progressing)) {
    return CapabilityStatus.Installing;
  }
  if (statuses.every((status) => status === RequirementStatus.Missing)) {
    return CapabilityStatus.NotSetUp;
  }
  return CapabilityStatus.Partial;
};

const isCapabilityLoaded = (
  definition: CapabilityDefinition,
  requirementResources: RequirementResources,
): boolean => {
  const requirementKinds = new Set<RequirementKind>();

  definition.requiredOperators.forEach((operator) => {
    requirementKinds.add(
      operator.clusterOperatorName
        ? RequirementKind.ClusterOperator
        : RequirementKind.ClusterServiceVersion,
    );
  });

  definition.requiredConfigs.forEach((config) => {
    if (
      config.type === RequiredConfigType.UiPlugin ||
      config.type === RequiredConfigType.MonitoringFeature
    ) {
      requirementKinds.add(RequirementKind.UIPlugin);
    }
    if (config.groupVersionKind) {
      requirementKinds.add(config.groupVersionKind);
    }
  });

  return Array.from(requirementKinds).every((kind) => requirementResources[kind]?.[1]);
};

const isOperatorInstalled = (requiredOperator?: RequiredOperator) =>
  requiredOperator?.status === RequirementStatus.Success ||
  requiredOperator?.status === RequirementStatus.Progressing ||
  requiredOperator?.status === RequirementStatus.Degraded;

export const getObservabilityCapability = (
  definition: CapabilityDefinition,
  requirementResources: RequirementResources,
): ObservabilityCapability => {
  const [csvs] = requirementResources[RequirementKind.ClusterServiceVersion];
  const [subscriptions] = requirementResources[RequirementKind.Subscription];
  const [clusterOperators] = requirementResources[RequirementKind.ClusterOperator] ?? [];

  const requiredOperators: RequiredOperator[] = definition.requiredOperators.map((operator) => {
    if (operator.clusterOperatorName) {
      const clusterOperator = clusterOperators?.find(
        (resource) => resource.metadata?.name === operator.clusterOperatorName,
      );
      const status = getClusterOperatorStatus(clusterOperator);
      return {
        id: operator.id,
        title: operator.title,
        groupVersionKind: RequirementGroupVersionKinds[RequirementKind.ClusterOperator],
        status,
        message:
          status === RequirementStatus.Degraded
            ? (getClusterOperatorCondition(clusterOperator, 'Degraded')?.message ??
              getClusterOperatorCondition(clusterOperator, 'Available')?.message)
            : undefined,
        clusterOperator,
      };
    }

    const matchesOperatorSubscription = (sub: K8sResourceKind) =>
      sub.spec?.name === operator.operatorName ||
      sub.status?.currentCSV?.startsWith(`${operator.operatorName}.`) ||
      sub.spec?.startingCSV?.startsWith(`${operator.operatorName}.`);

    const resolveCSVFromSubscription = (sub: K8sResourceKind) =>
      findCSVForSubscription(sub, csvs) ?? findCSVForSubscriptionInstallProgress(sub, csvs);

    const installedOperator =
      findInstalledOperator(operator.operatorName, csvs) ??
      subscriptions
        ?.filter(matchesOperatorSubscription)
        .map((sub) => resolveCSVFromSubscription(sub))
        .find((csv) => csv !== undefined);

    const subscription = getInstallingSubscriptions(subscriptions, csvs).find(
      matchesOperatorSubscription,
    );
    const status = getRequiredOperatorStatus(installedOperator, subscription);

    return {
      id: operator.id,
      title: operator.title,
      groupVersionKind: RequirementGroupVersionKinds[RequirementKind.ClusterServiceVersion],
      keywords: operator.keywords,
      packageName: operator.operatorName,
      catalogSource: operator.catalogSource,
      catalogSourceNamespace: operator.catalogSourceNamespace,
      status,
      message:
        status === RequirementStatus.Degraded ? installedOperator?.status?.message : undefined,
      csv: installedOperator,
      subscription,
    };
  });

  const requiredConfigs: RequiredConfig[] = definition.requiredConfigs.map((config) => ({
    id: config.id,
    title: config.title,
    type: config.type,
    groupVersionKind: config.groupVersionKind
      ? RequirementGroupVersionKinds[config.groupVersionKind]
      : undefined,
    pluginName: config.pluginName,
    featureName: config.featureName,
    requiredOperatorId: config.requiredOperatorId,
    createNamespace: config.createNamespace,
    isClusterScoped: config.groupVersionKind
      ? CLUSTER_SCOPED_REQUIREMENT_KINDS.has(config.groupVersionKind)
      : undefined,
    status: getRequiredConfigStatus(config, requirementResources),
    isRequiredOperatorInstalled: config.requiredOperatorId
      ? isOperatorInstalled(
          requiredOperators.find(
            (requiredOperator) => requiredOperator.id === config.requiredOperatorId,
          ),
        )
      : true,
  }));

  return {
    id: definition.id,
    title: definition.title,
    requiredLabels: definition.requiredLabels,
    description: definition.description,
    learnMoreUrl: definition.learnMoreUrl,
    loaded: isCapabilityLoaded(definition, requirementResources),
    status: getCapabilityStatus(requiredOperators, requiredConfigs),
    requiredOperators,
    requiredConfigs,
  };
};
