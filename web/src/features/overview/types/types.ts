import { K8sGroupVersionKind, K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';

export enum RequirementKind {
  ClusterServiceVersion = 'ClusterServiceVersion',
  ClusterOperator = 'ClusterOperator',
  UIPlugin = 'UIPlugin',
  MonitoringStack = 'MonitoringStack',
  LokiStack = 'LokiStack',
  ClusterLogForwarder = 'ClusterLogForwarder',
  TempoStack = 'TempoStack',
  OpenTelemetryCollector = 'OpenTelemetryCollector',
  FlowCollector = 'FlowCollector',
  Subscription = 'Subscription',
}

export enum RequirementStatus {
  Success,
  /** Subscription without CSV, or CSV not Succeeded. */
  Progressing,
  Degraded,
  Missing,
}

export type RequiredOperator = {
  id: string;
  title: string;
  groupVersionKind: K8sGroupVersionKind;
  keywords?: string;
  packageName?: string;
  catalogSource?: string;
  catalogSourceNamespace?: string;
  status: RequirementStatus;
  message?: string;
  csv?: K8sResourceKind;
  subscription?: K8sResourceKind;
  /** Set for platform operators, which are not managed by OLM. */
  clusterOperator?: K8sResourceKind;
};

export enum RequiredConfigType {
  CustomResource,
  UiPlugin,
  MonitoringFeature,
}

export type RequiredConfig = {
  id: string;
  title: string;
  type: RequiredConfigType;
  groupVersionKind?: K8sGroupVersionKind;
  pluginName?: string;
  featureName?: string;
  requiredOperatorId?: string;
  /** Catalog default when CSV examples and existing instances do not specify a namespace. */
  createNamespace?: string;
  isClusterScoped?: boolean;
  status?: RequirementStatus;
  isRequiredOperatorInstalled?: boolean;
};

export enum CapabilityStatus {
  NotSetUp,
  Partial,
  Installing,
  Failed,
  Ready,
}

export type ObservabilityCapability = {
  id: string;
  title: string;
  requiredLabels?: string[];
  description: string;
  learnMoreUrl?: string;
  loaded: boolean;
  status: CapabilityStatus;
  requiredOperators: RequiredOperator[];
  requiredConfigs: RequiredConfig[];
};

export type RequiredOperatorDefinition = {
  id: string;
  title: string;
  operatorName: string;
  keywords?: string;
  /** For platform operators (e.g. CMO) not installed through OLM. */
  clusterOperatorName?: string;
  /** CatalogSource of the supported (Red Hat) flavor. */
  catalogSource?: string;
  catalogSourceNamespace?: string;
};

export type RequiredConfigDefinition = {
  id: string;
  title: string;
  type: RequiredConfigType;
  groupVersionKind?: RequirementKind;
  pluginName?: string;
  requiredOperatorId?: string;
  featureName?: string;
  createNamespace?: string;
};

export type CapabilityDefinition = {
  id: string;
  title: string;
  requiredLabels?: string[];
  description: string;
  learnMoreUrl?: string;
  requiredOperators: RequiredOperatorDefinition[];
  requiredConfigs: RequiredConfigDefinition[];
};
