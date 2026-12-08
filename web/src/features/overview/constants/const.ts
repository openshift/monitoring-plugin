import { K8sGroupVersionKind, WatchK8sResource } from '@openshift-console/dynamic-plugin-sdk';

import { RequirementKind } from '@/features/overview/types/types';

export const COO_ID = 'cluster-observability-operator';
export const COO_NAME = 'cluster-observability-operator';

export const CMO_ID = 'cluster-monitoring-operator';
export const CMO_CLUSTER_OPERATOR_NAME = 'monitoring';

export const LOGGING_CR_NAMESPACE = 'openshift-logging';

export const RED_HAT_CATALOG_SOURCE = 'redhat-operators';
export const DEFAULT_CATALOG_SOURCE_NAMESPACE = 'openshift-marketplace';

export const RequirementGroupVersionKinds: Record<RequirementKind, K8sGroupVersionKind> = {
  [RequirementKind.ClusterServiceVersion]: {
    group: 'operators.coreos.com',
    version: 'v1alpha1',
    kind: 'ClusterServiceVersion',
  },
  [RequirementKind.ClusterOperator]: {
    group: 'config.openshift.io',
    version: 'v1',
    kind: 'ClusterOperator',
  },
  [RequirementKind.UIPlugin]: {
    group: 'observability.openshift.io',
    version: 'v1alpha1',
    kind: 'UIPlugin',
  },
  [RequirementKind.MonitoringStack]: {
    group: 'monitoring.rhobs',
    version: 'v1alpha1',
    kind: 'MonitoringStack',
  },
  [RequirementKind.LokiStack]: {
    group: 'loki.grafana.com',
    version: 'v1',
    kind: 'LokiStack',
  },
  [RequirementKind.ClusterLogForwarder]: {
    group: 'observability.openshift.io',
    version: 'v1',
    kind: 'ClusterLogForwarder',
  },
  [RequirementKind.TempoStack]: {
    group: 'tempo.grafana.com',
    version: 'v1alpha1',
    kind: 'TempoStack',
  },
  [RequirementKind.OpenTelemetryCollector]: {
    group: 'opentelemetry.io',
    version: 'v1beta1',
    kind: 'OpenTelemetryCollector',
  },
  [RequirementKind.FlowCollector]: {
    group: 'flows.netobserv.io',
    version: 'v1beta2',
    kind: 'FlowCollector',
  },
  [RequirementKind.Subscription]: {
    group: 'operators.coreos.com',
    version: 'v1alpha1',
    kind: 'Subscription',
  },
};

export const CLUSTER_SCOPED_REQUIREMENT_KINDS: ReadonlySet<RequirementKind> = new Set([
  RequirementKind.ClusterOperator,
  RequirementKind.UIPlugin,
  RequirementKind.FlowCollector,
]);

export const ClusterServiceVersionGroupVersionKind =
  RequirementGroupVersionKinds[RequirementKind.ClusterServiceVersion];

export const OLM_COPIED_FROM_LABEL = 'olm.copiedFrom';

/**
 * Excludes copied CSVs: all-namespaces operators can produce hundreds, and the console reports
 * paged lists as loaded after the first page, briefly showing installed operators as missing.
 */
export const CSV_WATCH_RESOURCE: WatchK8sResource = {
  isList: true,
  groupVersionKind: ClusterServiceVersionGroupVersionKind,
  selector: { matchExpressions: [{ key: OLM_COPIED_FROM_LABEL, operator: 'DoesNotExist' }] },
  optional: true,
};

export const CSV_GROUP_VERSION_KIND =
  `${ClusterServiceVersionGroupVersionKind.group}~` +
  `${ClusterServiceVersionGroupVersionKind.version}~` +
  `${ClusterServiceVersionGroupVersionKind.kind}`;

export const UIPluginGroupVersionKind = RequirementGroupVersionKinds[RequirementKind.UIPlugin];
