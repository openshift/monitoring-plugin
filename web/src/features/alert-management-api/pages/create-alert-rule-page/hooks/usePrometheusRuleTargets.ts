import { useQuery } from '@tanstack/react-query';

import { useNamespaceOptions } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useNamespaceOptions';
import {
  groupPrometheusRuleOptions,
  listPrometheusRules,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';

export type PrometheusRuleTargetsError = 'namespaces' | 'rules' | null;

/**
 * PrometheusRules in every project the user can see, grouped by namespace.
 */
export const usePrometheusRuleTargets = () => {
  const {
    namespaces,
    isLoading: isLoadingNamespaces,
    isError: hasNamespaceError,
    refetch: refetchNamespaces,
  } = useNamespaceOptions();

  const query = useQuery({
    // The project list is part of the key: gaining project access refetches.
    queryKey: ['prometheus-rules', namespaces],
    queryFn: ({ signal }) => listPrometheusRules(namespaces, signal),
    enabled: namespaces.length > 0,
    staleTime: 30000,
    // Per-project failures are collected, not thrown, so this only fires on an
    // unexpected error in the listing itself.
    retry: false,
  });

  let error: PrometheusRuleTargetsError = null;
  if (hasNamespaceError) {
    error = 'namespaces';
  } else if (query.isError) {
    error = 'rules';
  }

  return {
    groups: groupPrometheusRuleOptions(query.data?.options ?? []),
    isLoading: isLoadingNamespaces || (namespaces.length > 0 && query.isLoading),
    error,
    failedProjects: query.data?.failedNamespaces ?? [],
    projectCount: namespaces.length,
    refetch: () => {
      void refetchNamespaces();
      void query.refetch();
    },
  };
};
