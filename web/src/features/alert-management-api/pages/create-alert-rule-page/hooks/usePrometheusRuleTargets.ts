import { k8sListItems } from '@openshift-console/dynamic-plugin-sdk';
import { useQueries } from '@tanstack/react-query';

import { useNamespaceOptions } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useNamespaceOptions';
import {
  groupPrometheusRuleOptions,
  PrometheusRuleModel,
  toPrometheusRuleOptions,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';

/**
 * PrometheusRules in every project the user can see, grouped by namespace.
 * `enabled` defers the per-namespace listings until the picker is opened.
 */
export const usePrometheusRuleTargets = (enabled = true) => {
  const {
    namespaces,
    isLoading: isLoadingNamespaces,
    isError: hasNamespaceError,
    refetch: refetchNamespaces,
  } = useNamespaceOptions();

  const queries = useQueries({
    queries: namespaces.map((namespace) => ({
      queryKey: ['prometheus-rules', namespace],
      queryFn: () => k8sListItems({ model: PrometheusRuleModel, queryParams: { ns: namespace } }),
      enabled: enabled && namespace !== '',
      staleTime: 30000,
      // One forbidden namespace should not block the rest of the list.
      retry: false,
    })),
  });

  return {
    groups: groupPrometheusRuleOptions(
      queries.flatMap((query) => toPrometheusRuleOptions(query.data ?? [])),
    ),
    isLoading: isLoadingNamespaces || (enabled && queries.some((query) => query.isLoading)),
    // Partial failures only hide the affected projects; report a failure when
    // nothing could be listed at all.
    isError: hasNamespaceError || (queries.length > 0 && queries.every((query) => query.isError)),
    refetch: () => {
      void refetchNamespaces();
      queries.forEach((query) => {
        if (query.isError) {
          void query.refetch();
        }
      });
    },
  };
};
