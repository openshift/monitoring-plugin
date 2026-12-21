import { useToast } from '@openshift-console/dynamic-plugin-sdk';
import { AlertVariant } from '@patternfly/react-core';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import type { ManagedSilence } from '@/features/alert-management-api/types/types';
import { QueryParams } from '@/shared/constants/query-params';

function clearSelection(params: URLSearchParams) {
  const next = new URLSearchParams(params);
  next.delete(QueryParams.SilenceID);
  next.delete(QueryParams.Tab);
  return next;
}

export function useSilenceDetailsSidebar(
  silences: ManagedSilence[] | undefined,
  canCheckMissing: boolean,
) {
  const [params, setParams] = useSearchParams();
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { addToast } = useToast();
  const silenceID = params.get(QueryParams.SilenceID);
  const selectedSilence = silenceID ? silences?.find(({ id }) => id === silenceID) : undefined;
  // A newly saved silence might not be in the cached list until its refetch finishes.
  const isInvalid = silenceID !== null && (!silenceID || (canCheckMissing && !selectedSilence));

  useEffect(() => {
    if (isInvalid) {
      addToast({
        title: t('Silence not found'),
        variant: AlertVariant.warning,
        content: t('No silence found with the specified ID'),
        dismissible: true,
      });
      setParams(clearSelection, { replace: true });
    }
  }, [isInvalid, addToast, t, setParams]);

  return { selectedSilence, closeSilenceDetails: () => setParams(clearSelection) };
}
