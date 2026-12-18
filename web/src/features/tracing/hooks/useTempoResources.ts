import { useQuery } from '@tanstack/react-query';

import { APIResponse, BACKEND_URL } from '@/features/tracing/hooks/api';
import { runSignalQuery } from '@/shared/utils/signal-query';

/**
 * Definition of a TempoStack or TempoMonolithic Custom Resource in the cluster.
 * This is different from TempoInstance, which represents a selected Tempo instance including the
 * tenant.
 */
export type TempoResource = {
  kind: 'TempoStack' | 'TempoMonolithic';
  namespace: string;
  name: string;
  /** list of tenants for multi-tenant instances, undefined for single-tenant instances */
  tenants?: string[];
  /** true if all components of the instance are up and the instance can be queried */
  ready: boolean;
  /**
   * human readable message explaining why the instance is not ready, if the operator reported one
   */
  statusMessage?: string;
};

type ListTempoResourcesResponse = APIResponse<TempoResource[]>;

class TempoDiscoveryError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly json?: ListTempoResourcesResponse,
  ) {
    super(message);
  }
}

const isTempoStackListResponse = (value: unknown): value is TempoResource => {
  const obj = value as TempoResource;
  return (
    obj.namespace !== undefined &&
    typeof obj.namespace === 'string' &&
    obj.name !== undefined &&
    typeof obj.name === 'string'
  );
};

async function listTempoResources(signal: AbortSignal): Promise<TempoResource[]> {
  const response = await fetch(`${BACKEND_URL}/api/v1/list-tempo-resources`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok && !response.headers.get('content-type')?.includes('application/json')) {
    throw new TempoDiscoveryError(await response.text(), response.status);
  }

  const result: ListTempoResourcesResponse = await response.json();
  if (!response.ok) {
    throw new TempoDiscoveryError(result.error, response.status, result);
  }
  if (
    result?.status === 'success' &&
    Array.isArray(result.data) &&
    result.data.every(isTempoStackListResponse)
  ) {
    return result.data;
  }
  throw new TempoDiscoveryError('Error retrieving Tempo resources', 500, result);
}

export function useTempoResources() {
  return useQuery<TempoResource[], TempoDiscoveryError>({
    queryKey: ['useTempoResources'],
    queryFn: ({ signal }) =>
      runSignalQuery('distributedTracing', signal, listTempoResources, 30_000),
    staleTime: 60 * 1000, // cache response for 1m
  });
}
