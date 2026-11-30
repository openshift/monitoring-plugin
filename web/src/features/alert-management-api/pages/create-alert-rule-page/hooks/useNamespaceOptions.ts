import { k8sListItems } from '@openshift-console/dynamic-plugin-sdk';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { toTargetNamespaces } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';
import { ProjectModel } from '@/shared/console/models';

export const useNamespaceOptions = () => {
  const query = useQuery({
    queryKey: ['projects'],
    queryFn: () => k8sListItems({ model: ProjectModel, queryParams: {} }),
  });

  return {
    namespaces: useMemo(() => toTargetNamespaces(query.data ?? []), [query.data]),
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
};
