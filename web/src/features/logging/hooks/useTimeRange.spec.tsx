/** @vitest-environment jsdom */

import { renderHook } from '@testing-library/react';

import { useTimeRange } from '@/features/logging/hooks/useTimeRange';
import { TimeRange } from '@/features/logging/utils/logs-types';

const mocks = vi.hoisted(() => ({
  storedTimeRange: null as TimeRange | null,
  defaultTimeRange: '15m',
}));

vi.mock('@/features/logging/hooks/useLocalStorage', () => ({
  useLocalStorage: () => [mocks.storedTimeRange, vi.fn()],
}));

vi.mock('@/features/logging/hooks/LogsConfigProvider', () => ({
  useLogsConfig: () => ({
    config: { defaultTimeRange: mocks.defaultTimeRange },
  }),
}));

it('uses URL, selection, storage, and configuration precedence', () => {
  mocks.storedTimeRange = { start: 'now-30m', end: 'now' };

  const { result, rerender } = renderHook(
    ({ urlTimeRange, selectedTimeRange }) => useTimeRange({ urlTimeRange, selectedTimeRange }),
    {
      initialProps: {
        urlTimeRange: undefined as TimeRange | undefined,
        selectedTimeRange: { start: 'now-2h', end: 'now' } as TimeRange | undefined,
      },
    },
  );

  expect(result.current).toEqual({ start: 'now-2h', end: 'now' });

  rerender({
    urlTimeRange: { start: 'now-1d', end: 'now' },
    selectedTimeRange: { start: 'now-2h', end: 'now' },
  });
  expect(result.current).toEqual({ start: 'now-1d', end: 'now' });

  rerender({ urlTimeRange: undefined, selectedTimeRange: undefined });
  expect(result.current).toEqual({ start: 'now-30m', end: 'now' });

  mocks.storedTimeRange = null;
  rerender({ urlTimeRange: undefined, selectedTimeRange: undefined });
  expect(result.current).toEqual({ start: 'now-15m', end: 'now' });
});
