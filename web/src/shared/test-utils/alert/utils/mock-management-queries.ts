import type { createMockAlertManagementBackend } from '@/shared/test-utils/alert/mock-alert-management-backend';

function queryResult<T>(data: T) {
  return {
    data: data as T | undefined,
    isError: false,
    isFetching: false,
    isLoading: false,
    dataUpdatedAt: 0,
    error: null as Error | null,
  };
}

/** Stable inputs for the three read hooks, independently adjustable for loading/error cases. */
export function mockManagementQueries(
  backend: ReturnType<typeof createMockAlertManagementBackend>,
) {
  return {
    rules: queryResult(backend.getRulesResponse()),
    alerts: queryResult(backend.getAlertsResponse()),
    silences: queryResult(backend.getSilences()),
  };
}
