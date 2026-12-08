import { type ComponentProps, type FC, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import SummaryStat from '@/features/overview/components/summary/SummaryStat';
import {
  ObservabilityCapability,
  RequiredOperator,
  RequirementStatus,
} from '@/features/overview/types/types';
import { isPlatformOperator } from '@/features/overview/utils/services-utils';

/** Several capabilities can require the same operator; count it once. */
const getOperatorKey = (operator: RequiredOperator): string => operator.packageName ?? operator.id;

type OperatorsInstalledSummaryStatProps = {
  observabilityCapabilities: ObservabilityCapability[];
};

/** OLM installation status of the required operators, not their runtime health. */
export const OperatorsInstalledSummaryStat: FC<OperatorsInstalledSummaryStatProps> = ({
  observabilityCapabilities,
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  const { installed, installing, failed } = useMemo(() => {
    const operators = new Map<string, RequirementStatus>();
    observabilityCapabilities.forEach((capability) =>
      capability.requiredOperators?.forEach((operator) => {
        if (operator.status !== RequirementStatus.Missing && !isPlatformOperator(operator)) {
          operators.set(getOperatorKey(operator), operator.status);
        }
      }),
    );
    const statuses = Array.from(operators.values());
    const countOf = (status: RequirementStatus) => statuses.filter((s) => s === status).length;
    return {
      installed: countOf(RequirementStatus.Success),
      installing: countOf(RequirementStatus.Progressing),
      failed: countOf(RequirementStatus.Degraded),
    };
  }, [observabilityCapabilities]);

  const total = installed + installing + failed;

  let status: ComponentProps<typeof SummaryStat>['status'];
  if (failed) {
    status = 'danger';
  } else if (installing) {
    status = 'info';
  } else if (installed) {
    status = 'success';
  }

  return (
    <SummaryStat
      statId="operators-installed"
      count={total}
      title={t('Operator installations')}
      status={status}
      footer={
        total
          ? t('{{installed}} installed · {{installing}} installing · {{failed}} failed', {
              installed,
              installing,
              failed,
            })
          : t('No operators installed')
      }
    />
  );
};
