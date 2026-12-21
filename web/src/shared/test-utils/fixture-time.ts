// A shared reference time keeps fixture timestamps and relative windows deterministic.
export const fixtureTimeMs = Date.parse('2026-09-29T14:00:00Z');

export const minutesOffset = (minutes: number) =>
  new Date(fixtureTimeMs + minutes * 60_000).toISOString();

export const daysOffset = (days: number) => minutesOffset(days * 24 * 60);

export const toDate = (timestampIso: string) => timestampIso.slice(0, 10);

export const toMs = (timestampIso: string) => Date.parse(timestampIso);

export const fixtureTimeIso = new Date(fixtureTimeMs).toISOString();
