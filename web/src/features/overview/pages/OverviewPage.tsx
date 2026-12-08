import {
  DocumentTitle,
  K8sResourceKind,
  ListPageHeader,
  useK8sWatchResource,
} from '@openshift-console/dynamic-plugin-sdk';
import { PageBody } from '@patternfly/react-core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { OverviewPageContent } from '@/features/overview/components/pages/OverviewPageContent';
import { StackSummary } from '@/features/overview/components/summary/StackSummary';
import { CSV_WATCH_RESOURCE } from '@/features/overview/constants/const';
import { useObservabilityCapabilities } from '@/features/overview/hooks/useObservabilityCapabilities';
import { MonitoringProvider } from '@/shared/contexts/MonitoringContext';

const OverviewPage: FC = () => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  const csvResults = useK8sWatchResource<K8sResourceKind[]>(CSV_WATCH_RESOURCE);
  const capabilitiesResult = useObservabilityCapabilities(csvResults);

  return (
    <>
      <DocumentTitle>{t('Observability services')}</DocumentTitle>
      <ListPageHeader
        title={t('Observability services')}
        helpText={t(
          'Manage observability capabilities and access cluster tools for metrics, logs, and traces.',
        )}
        hideFavoriteButton
      >
        <StackSummary
          observabilityCapabilities={capabilitiesResult.observabilityCapabilities}
          loaded={capabilitiesResult.loaded}
        />
      </ListPageHeader>
      <PageBody>
        <OverviewPageContent csvResults={csvResults} capabilitiesResult={capabilitiesResult} />
      </PageBody>
    </>
  );
};

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: false,
    },
  },
});

export const MpCmoOverviewPage: FC = () => {
  return (
    <QueryClientProvider client={queryClient}>
      <MonitoringProvider monitoringContext={{ plugin: 'monitoring-plugin', prometheus: 'cmo' }}>
        <OverviewPage />
      </MonitoringProvider>
    </QueryClientProvider>
  );
};
