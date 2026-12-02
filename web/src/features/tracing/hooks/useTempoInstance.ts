import { useMemo } from 'react';
import { StringParam, useQueryParams } from 'use-query-params';

import { QueryParams } from '@/shared/constants/query-params';

/** a selected Tempo instance, including the tenant for multi-tenant instances */
export interface TempoInstance {
  namespace: string;
  name: string;
  tenant: string | undefined;
}

const tempoQueryParams = {
  [QueryParams.Namespace]: StringParam,
  [QueryParams.Name]: StringParam,
  [QueryParams.Tenant]: StringParam,
};

export function useTempoInstance(): [
  TempoInstance | undefined,
  (tempo: TempoInstance | undefined) => void,
] {
  const [queryParams, setQueryParams] = useQueryParams(tempoQueryParams, {
    updateType: 'replaceIn',
  });

  // either return a fully populated TempoInstance if all required params are set, or undefined
  const tempo = useMemo(() => {
    return queryParams[QueryParams.Namespace] && queryParams[QueryParams.Name]
      ? {
          namespace: queryParams[QueryParams.Namespace],
          name: queryParams[QueryParams.Name],
          tenant: queryParams[QueryParams.Tenant] ?? undefined, // convert null to undefined,
        }
      : undefined;
  }, [queryParams]);

  const setTempo = (tempo: TempoInstance | undefined) => {
    if (tempo) {
      setQueryParams(tempo);
    } else {
      setQueryParams({
        [QueryParams.Namespace]: undefined,
        [QueryParams.Name]: undefined,
        [QueryParams.Tenant]: undefined,
      });
    }
  };

  return [tempo, setTempo];
}
