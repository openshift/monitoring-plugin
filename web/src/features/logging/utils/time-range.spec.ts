import {
  defaultTimeRange,
  getEffectiveTimeRange,
  intervalFromTimeRange,
  numericTimeRange,
  spanFromTimeRange,
} from '@/features/logging/utils/time-range';
import { fixtureTimeMs } from '@/shared/test-utils/fixture-time';

const hourMs = 60 * 60 * 1000;
const numericRange = { start: fixtureTimeMs - hourMs, end: fixtureTimeMs };
const stringRange = { start: String(numericRange.start), end: String(numericRange.end) };

describe('Time Range', () => {
  it('uses the configured default only when URL and saved ranges are absent', () => {
    const configuredRange = { start: 'now-15m', end: 'now' };
    const savedRange = { start: 'now-5m', end: 'now' };
    const urlRange = { start: 'now-30m', end: 'now' };

    expect(getEffectiveTimeRange({ configuredDefaultTimeRange: '15m' })).toEqual(configuredRange);
    expect(
      getEffectiveTimeRange({
        storedTimeRange: savedRange,
        configuredDefaultTimeRange: '15m',
      }),
    ).toEqual(savedRange);
    expect(
      getEffectiveTimeRange({
        urlTimeRange: urlRange,
        storedTimeRange: savedRange,
        configuredDefaultTimeRange: '15m',
      }),
    ).toEqual(urlRange);
    expect(getEffectiveTimeRange({ configuredDefaultTimeRange: 'unsupported' })).toEqual({
      start: 'now-1h',
      end: 'now',
    });
  });

  it('should create a valid numeric time range from a time range', () => {
    [
      {
        timeRange: { start: 'now-1h', end: '1h' },
        expected: numericRange,
      },
      { timeRange: numericRange, expected: numericRange },
      { timeRange: stringRange, expected: numericRange },
      {
        timeRange: { ...stringRange, start: 'invalid start' },
        expected: defaultTimeRange(fixtureTimeMs),
      },
      {
        timeRange: { ...stringRange, end: 'invalid end' },
        expected: defaultTimeRange(fixtureTimeMs),
      },
    ].forEach(({ timeRange, expected }) => {
      expect(numericTimeRange(timeRange, fixtureTimeMs)).toEqual(expected);
    });
  });

  it('should create a valid interval from a time range', () => {
    [
      {
        timeRange: { start: 'now-2h', end: 'now' },
        expected: 2 * 60 * 1000, // Every 2 minutes
      },
      {
        timeRange: { start: 'now-1d', end: 'now' },
        expected: 24 * 60 * 1000, // Every 24 minutes
      },
      {
        timeRange: stringRange,
        expected: 60 * 1000, // Every minute
      },
    ].forEach(({ timeRange, expected }) => {
      expect(intervalFromTimeRange(timeRange, fixtureTimeMs)).toEqual(expected);
    });
  });

  it('should create a valid span from a time range', () => {
    [
      {
        timeRange: { start: 'now-2h', end: 'now' },
        expected: 2 * 60 * 60 * 1000,
      },
      {
        timeRange: numericRange,
        expected: hourMs,
      },
      {
        timeRange: stringRange,
        expected: hourMs,
      },
    ].forEach(({ timeRange, expected }) => {
      expect(spanFromTimeRange(timeRange, fixtureTimeMs)).toEqual(expected);
    });
  });
});
