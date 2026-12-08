import { Divider, Flex, FlexItem, Spinner } from '@patternfly/react-core';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

import { CapabilitiesSummaryStat } from '@/features/overview/components/summary/CapabilitiesSummaryStat';
import { OperatorsInstalledSummaryStat } from '@/features/overview/components/summary/OperatorsInstalledSummaryStat';
import { ObservabilityCapability } from '@/features/overview/types/types';
import { DataTestIDs } from '@/shared/constants/data-test';

type StackSummaryProps = {
  observabilityCapabilities: ObservabilityCapability[];
  loaded: boolean;
};

export const StackSummary: FC<StackSummaryProps> = ({ observabilityCapabilities, loaded }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <div data-test={DataTestIDs.OverviewPage.SummarySection}>
      {!loaded ? (
        <Spinner size="lg" aria-label={t('Loading stack summary data')} />
      ) : (
        <Flex
          spaceItems={{ default: 'spaceItemsLg' }}
          alignItems={{ default: 'alignItemsCenter' }}
          flexWrap={{ default: 'wrap' }}
        >
          <FlexItem>
            <CapabilitiesSummaryStat observabilityCapabilities={observabilityCapabilities} />
          </FlexItem>
          <Divider orientation={{ default: 'vertical' }} inset={{ default: 'insetXs' }} />
          <FlexItem>
            <OperatorsInstalledSummaryStat observabilityCapabilities={observabilityCapabilities} />
          </FlexItem>
        </Flex>
      )}
    </div>
  );
};
