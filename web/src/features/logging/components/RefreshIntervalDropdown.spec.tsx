/** @vitest-environment jsdom */

import { act, render } from '@testing-library/react';

import { RefreshIntervalDropdown } from '@/features/logging/components/RefreshIntervalDropdown';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const STORED_REFRESH_INTERVAL_KEY = 'logging-view-plugin.refresh-interval';
const FIFTEEN_SECONDS = 15 * 1000;

// Index 1 in the refresh options list is "15 seconds"
const storeFifteenSecondInterval = () =>
  window.localStorage.setItem(STORED_REFRESH_INTERVAL_KEY, JSON.stringify({ interval: '1' }));

const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RefreshIntervalDropdown', () => {
  it('does not refresh when the refresh interval is off', () => {
    const onRefresh = vi.fn();
    render(<RefreshIntervalDropdown onRefresh={onRefresh} />);

    advance(FIFTEEN_SECONDS * 4);

    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('refreshes immediately and then on every interval tick', () => {
    storeFifteenSecondInterval();
    const onRefresh = vi.fn();
    render(<RefreshIntervalDropdown onRefresh={onRefresh} />);

    expect(onRefresh).toHaveBeenCalledTimes(1);

    advance(FIFTEEN_SECONDS);
    expect(onRefresh).toHaveBeenCalledTimes(2);

    advance(FIFTEEN_SECONDS * 2);
    expect(onRefresh).toHaveBeenCalledTimes(4);
  });

  it('calls the latest onRefresh callback without restarting the interval', () => {
    storeFifteenSecondInterval();
    const firstOnRefresh = vi.fn();
    const secondOnRefresh = vi.fn();
    const { rerender } = render(<RefreshIntervalDropdown onRefresh={firstOnRefresh} />);
    expect(firstOnRefresh).toHaveBeenCalledTimes(1);

    advance(FIFTEEN_SECONDS / 2);
    rerender(<RefreshIntervalDropdown onRefresh={secondOnRefresh} />);

    // Changing the callback must not trigger an immediate refresh or reset the timer
    expect(secondOnRefresh).not.toHaveBeenCalled();

    advance(FIFTEEN_SECONDS / 2);
    expect(secondOnRefresh).toHaveBeenCalledTimes(1);
    expect(firstOnRefresh).toHaveBeenCalledTimes(1);
  });

  it('stops refreshing after unmount', () => {
    storeFifteenSecondInterval();
    const onRefresh = vi.fn();
    const { unmount } = render(<RefreshIntervalDropdown onRefresh={onRefresh} />);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    unmount();
    advance(FIFTEEN_SECONDS * 4);

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
