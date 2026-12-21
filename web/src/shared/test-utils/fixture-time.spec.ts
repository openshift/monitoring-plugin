import { daysOffset, fixtureTimeMs, minutesOffset, toDate } from '@/shared/test-utils/fixture-time';

it.each([-5, 0, 5])('shifts the fixture timestamp by %i minutes', (minutes) => {
  expect(
    Date.parse(minutesOffset(minutes)),
    'The timestamp should preserve the signed offset',
  ).toBe(fixtureTimeMs + minutes * 60_000);
});

it.each([-1, 0, 1])('shifts the full fixture timestamp by %i days', (days) => {
  expect(Date.parse(daysOffset(days)), 'A day offset should preserve the UTC time of day').toBe(
    fixtureTimeMs + days * 86_400_000,
  );
});

it('extracts the date without applying a time offset', () => {
  expect(toDate('2026-01-31T23:59:59.999Z'), 'The date should omit the time').toBe('2026-01-31');
});
