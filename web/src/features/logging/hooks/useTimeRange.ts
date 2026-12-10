import { useMemo } from 'react';

import { useLogsConfig } from '@/features/logging/hooks/LogsConfigProvider';
import { useLocalStorage } from '@/features/logging/hooks/useLocalStorage';
import { TimeRange } from '@/features/logging/utils/logs-types';
import { getEffectiveTimeRange, STORED_TIME_RANGE_KEY } from '@/features/logging/utils/time-range';

interface UseTimeRangeOptions {
  urlTimeRange?: TimeRange;
  selectedTimeRange?: TimeRange;
}

export const useTimeRange = ({
  urlTimeRange,
  selectedTimeRange,
}: UseTimeRangeOptions = {}): TimeRange => {
  const { config } = useLogsConfig();
  const [storedTimeRange] = useLocalStorage<TimeRange>(STORED_TIME_RANGE_KEY);

  return useMemo(
    () =>
      getEffectiveTimeRange({
        urlTimeRange: urlTimeRange ?? selectedTimeRange,
        storedTimeRange,
        configuredDefaultTimeRange: config.defaultTimeRange,
      }),
    [urlTimeRange, selectedTimeRange, storedTimeRange, config.defaultTimeRange],
  );
};
