import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

import SummaryStat from '@/features/overview/components/summary/SummaryStat';
import { CapabilityStatus, ObservabilityCapability } from '@/features/overview/types/types';

type CapabilitiesSummaryStatProps = {
  observabilityCapabilities: ObservabilityCapability[];
};

export const CapabilitiesSummaryStat: FC<CapabilitiesSummaryStatProps> = ({
  observabilityCapabilities,
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  const countOf = (...statuses: CapabilityStatus[]) =>
    observabilityCapabilities.filter((capability) => statuses.includes(capability.status)).length;

  const enabledCount = countOf(CapabilityStatus.Ready);
  const inProgressCount = countOf(CapabilityStatus.Partial, CapabilityStatus.Installing);
  const failedCount = countOf(CapabilityStatus.Failed);
  const notSetUpCount = countOf(CapabilityStatus.NotSetUp);

  return (
    <SummaryStat
      statId="capabilities-enabled"
      count={enabledCount}
      title={t('Capabilities enabled')}
      status={failedCount ? 'danger' : undefined}
      footer={t(
        '{{inProgress}} in progress · {{failed}} failed · {{notSetUp}} available to set up',
        { inProgress: inProgressCount, failed: failedCount, notSetUp: notSetUpCount },
      )}
    />
  );
};
