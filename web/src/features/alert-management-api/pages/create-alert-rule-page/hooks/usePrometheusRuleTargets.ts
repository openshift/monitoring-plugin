import { k8sListItems } from '@openshift-console/dynamic-plugin-sdk';
import { useQuery } from '@tanstack/react-query';

import { useNamespaceOptions } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useNamespaceOptions';
import {
  groupPrometheusRuleOptions,
  listPrometheusRules,
  PrometheusRuleModel,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';

/** Which resource failed: the project list, or the listing of every project. */
export type PrometheusRuleTargetsError = 'namespaces' | 'rules' | null;

/**
 * PrometheusRules in every project the user can see, grouped by namespace.
 * `enabled` defers the per-project listings until the picker is opened.
 */
export const usePrometheusRuleTargets = (enabled = true) => {
  const {
    namespaces,
    isLoading: isLoadingNamespaces,
    isError: hasNamespaceError,
    refetch: refetchNamespaces,
  } = useNamespaceOptions();

  const query = useQuery({
    // The project list is part of the key: gaining project access refetches.
    queryKey: ['prometheus-rules', namespaces],
    queryFn: () =>
      listPrometheusRules(namespaces, (namespace) =>
        k8sListItems({ model: PrometheusRuleModel, queryParams: { ns: namespace } }),
      ),
    enabled: enabled && namespaces.length > 0,
    staleTime: 30000,
    // Per-project failures are collected, not thrown, so this only fires on an
    // unexpected error in the listing itself.
    retry: false,
  });

  const failedNamespaces = query.data?.failedNamespaces ?? [];
  const everyProjectFailed = namespaces.length > 0 && failedNamespaces.length === namespaces.length;

  const error: PrometheusRuleTargetsError = hasNamespaceError
    ? 'namespaces'
    : query.isError || everyProjectFailed
      ? 'rules'
      : null;

  return {
    groups: groupPrometheusRuleOptions(query.data?.options ?? []),
    isLoading: isLoadingNamespaces || (enabled && namespaces.length > 0 && query.isLoading),
    error,
    /** Projects whose listing failed while others succeeded; shown as a warning. */
    failedProjects: error === null && failedNamespaces.length > 0 ? failedNamespaces.length : 0,
    refetch: () => {
      void refetchNamespaces();
      void query.refetch();
    },
  };
};
