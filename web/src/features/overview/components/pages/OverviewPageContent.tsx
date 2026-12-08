import { K8sResourceKind, WatchK8sResult } from '@openshift-console/dynamic-plugin-sdk';
import { Alert, PageSection } from '@patternfly/react-core';
import { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { CapabilitiesSection } from '@/features/overview/components/capabilities/CapabilitiesSection';
import { type ObservabilityCapabilitiesResult } from '@/features/overview/hooks/useObservabilityCapabilities';
import { sortCapabilitiesByName } from '@/features/overview/utils/sort-capabilities';

interface OverviewPageContentProps {
  csvResults: WatchK8sResult<K8sResourceKind[]>;
  capabilitiesResult: ObservabilityCapabilitiesResult;
}

export const OverviewPageContent: FC<OverviewPageContentProps> = ({
  csvResults,
  capabilitiesResult,
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [, , csvsLoadError] = csvResults;
  const { observabilityCapabilities, monitoringPlugin, loaded, loadError } = capabilitiesResult;

  const capabilities = sortCapabilitiesByName(observabilityCapabilities);

  return (
    <>
      {csvsLoadError ? (
        <PageSection>
          <Alert
            isInline
            variant="danger"
            title={t('Unable to determine services installation status')}
          >
            <p>{typeof csvsLoadError === 'string' ? csvsLoadError : csvsLoadError?.message}</p>
          </Alert>
        </PageSection>
      ) : null}
      {loadError ? (
        <PageSection>
          <Alert
            isInline
            variant="danger"
            title={t('There were some issues loading capability status.')}
          >
            <p>{typeof loadError === 'string' ? loadError : loadError?.message}</p>
          </Alert>
        </PageSection>
      ) : null}
      <PageSection>
        <CapabilitiesSection
          capabilities={capabilities}
          monitoringPlugin={monitoringPlugin}
          loaded={loaded}
        />
      </PageSection>
    </>
  );
};
