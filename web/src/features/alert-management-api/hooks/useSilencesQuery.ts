import { consoleFetchJSON, k8sListItems, Silence } from '@openshift-console/dynamic-plugin-sdk';
import { useQuery } from '@tanstack/react-query';

import { getMockSilencesResponse } from '@/features/alert-management-api/tests/fixtures/mock-responses';
import { fanOutRequests } from '@/features/alert-management-api/utils/fan-out-requests';
import { ProjectModel } from '@/shared/console/models';
import { useMonitoring } from '@/shared/hooks/useMonitoring';
import { getAlertmanagerSilencesUrl, Prometheus } from '@/shared/utils/utils';

const useMockResponses = process.env.NODE_ENV === 'development';

const dedupeSilences = (silences: Silence[]): Silence[] => {
  const seenIds = new Set<string>();
  return silences.filter(({ id }) => {
    if (!id || seenIds.has(id)) {
      return false;
    }
    seenIds.add(id);
    return true;
  });
};

const fetchSilences = async (prometheus: Prometheus, signal: AbortSignal): Promise<Silence[]> => {
  const { values, usedFallback } = await fanOutRequests<Silence, string>({
    admin: (signal) =>
      consoleFetchJSON(getAlertmanagerSilencesUrl({ prometheus, useTenancyPath: false }), 'GET', {
        signal,
      }),
    keys: async (signal) => {
      const projects = await k8sListItems({
        model: ProjectModel,
        queryParams: {},
        requestInit: { signal },
      });
      return [
        ...new Set(projects.flatMap(({ metadata }) => (metadata?.name ? [metadata.name] : []))),
      ];
    },
    request: (namespace, signal) =>
      consoleFetchJSON(
        getAlertmanagerSilencesUrl({ prometheus, useTenancyPath: true, namespace }),
        'GET',
        { signal },
      ),
    signal,
  });

  return usedFallback ? dedupeSilences(values) : values;
};

export const useSilencesQuery = (refreshIntervalMs: number | false = false) => {
  const { prometheus } = useMonitoring();

  return useQuery<Silence[], Error>({
    queryKey: ['alert-management-api', prometheus, 'silences'],
    queryFn: ({ signal }) =>
      useMockResponses
        ? Promise.resolve(getMockSilencesResponse())
        : fetchSilences(prometheus, signal),
    // RBAC failures should not retry the fanout before surfacing an error
    retry: false,
    refetchInterval: refreshIntervalMs,
  });
};
