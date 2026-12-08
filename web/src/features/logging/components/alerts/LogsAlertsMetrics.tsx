import { FC, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { LogsMetrics } from '@/features/logging/components/LogsMetrics';
import { TimeRangeDropdown } from '@/features/logging/components/TimeRangeDropdown';
import { LogsConfigProvider, useLogsConfig } from '@/features/logging/hooks/LogsConfigProvider';
import { useLocalStorage } from '@/features/logging/hooks/useLocalStorage';
import { useLogs } from '@/features/logging/hooks/useLogs';
import { Rule, TimeRange } from '@/features/logging/utils/logs-types';
import { getEffectiveTimeRange, STORED_TIME_RANGE_KEY } from '@/features/logging/utils/time-range';
import { getSchema } from '@/features/logging/utils/value-utils';

interface LogsAlertMetricsProps {
  rule?: Rule;
}

const LOKI_TENANT_LABEL_KEY = 'tenantId';

const LogsAlertMetrics: FC<LogsAlertMetricsProps> = ({ rule }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { getLogs, logsData, logsError, isLoadingLogsData } = useLogs();
  const { config, configLoaded } = useLogsConfig();
  const [storedTimeRange] = useLocalStorage<TimeRange>(STORED_TIME_RANGE_KEY);

  const tenant = rule?.labels?.[config.alertingRuleTenantLabelKey ?? LOKI_TENANT_LABEL_KEY];
  const [timeRange, setTimeRange] = useState<TimeRange | undefined>();
  // Keep the dropdown and Loki query on the same effective range.
  const effectiveTimeRange = useMemo(
    () =>
      timeRange ??
      getEffectiveTimeRange({
        storedTimeRange,
        configuredDefaultTimeRange: config.defaultTimeRange,
      }),
    [timeRange, storedTimeRange, config.defaultTimeRange],
  );

  useEffect(() => {
    if (!configLoaded) {
      return;
    }

    if (rule?.query && tenant) {
      getLogs({
        query: rule.query,
        timeRange: effectiveTimeRange,
        tenant,
        schema: getSchema(config.schema),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rule?.query, effectiveTimeRange, configLoaded, tenant, config.schema]);

  const tenantError = !tenant
    ? new Error(
        t('Label {{tenantKey}} is required to display the alert metrics', {
          tenantKey: LOKI_TENANT_LABEL_KEY,
        }),
      )
    : undefined;

  return (
    <div className="lv-plugin__alert-metrics__container">
      <div className="lv-plugin__metrics__header">
        <TimeRangeDropdown value={effectiveTimeRange} onChange={setTimeRange} />
      </div>
      <LogsMetrics
        logsData={logsData}
        error={logsError || tenantError}
        isLoading={isLoadingLogsData}
        timeRange={effectiveTimeRange}
      />
    </div>
  );
};

const LogsAlertMetricsWrapper: FC<LogsAlertMetricsProps> = (props) => {
  return (
    <LogsConfigProvider>
      <LogsAlertMetrics {...props} />
    </LogsConfigProvider>
  );
};

export default LogsAlertMetricsWrapper;
