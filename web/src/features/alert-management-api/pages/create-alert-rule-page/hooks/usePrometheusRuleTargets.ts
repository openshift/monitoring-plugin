import { k8sListItems } from '@openshift-console/dynamic-plugin-sdk';
import { useQuery } from '@tanstack/react-query';

import {
  PrometheusRuleModel,
  toPrometheusRuleOptions,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/targets';

export const usePrometheusRuleTargets = (namespace: string) => {
  const query = useQuery({
    queryKey: ['prometheus-rules', namespace],
    enabled: namespace !== '',
    queryFn: () => k8sListItems({ model: PrometheusRuleModel, queryParams: { ns: namespace } }),
  });

  return {
    rules: toPrometheusRuleOptions(query.data ?? []),
    isLoading: query.isLoading,
    isError: query.isError,
    isSuccess: query.isSuccess,
    refetch: query.refetch,
  };
};
