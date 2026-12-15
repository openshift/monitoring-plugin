import {
  makeAlert,
  makeSilence,
} from '@/features/alert-management-api/tests/utils/object-factories';
import { toManagedSilence } from '@/features/alert-management-api/utils/silences';

it('normalizes missing equality without mutating API data or trusting backend names', () => {
  const silence = makeSilence({
    name: 'ignored',
    matchers: [{ name: 'alertname', value: 'Alert', isRegex: false }],
  });
  const managed = toManagedSilence(silence);
  expect(managed.name, 'The display name should be derived from matchers').toBe('Alert');
  expect(managed.matchers[0].isEqual, 'Omitted equality should default to true').toBe(true);
  expect(silence.name, 'Normalization should not replace the source name').toBe('ignored');
  expect(
    silence.matchers[0].isEqual,
    'Normalization should not mutate source matchers',
  ).toBeUndefined();
});

it.each([
  { matchers: [], name: '' },
  {
    matchers: [{ name: 'namespace', value: 'payments', isRegex: false }],
    name: 'namespace=payments',
  },
])('derives a name without an alertname matcher: $name', ({ matchers, name }) => {
  const silence = makeSilence({ matchers });
  expect(silence.name, 'The source fixture should have no name').toBeUndefined();
  expect(toManagedSilence(silence).name, 'Names should also be derived without alertname').toBe(
    name,
  );
});

it.each([undefined, null])('normalizes missing firing alerts (%j) to an array', (firingAlerts) => {
  const silence = makeSilence({ firingAlerts });
  expect(
    toManagedSilence(silence).firingAlerts,
    'Missing firing alerts should become an empty array',
  ).toEqual([]);
  expect(silence.firingAlerts, 'The source firing alerts should remain unchanged').toBe(
    firingAlerts,
  );
});

it('preserves explicit equality and inequality matchers', () => {
  const silence = makeSilence({
    matchers: [
      { name: 'alertname', value: 'Example', isRegex: false, isEqual: true },
      { name: 'namespace', value: 'dev', isRegex: false, isEqual: false },
    ],
  });
  const original = structuredClone(silence);

  expect(
    toManagedSilence(silence).matchers,
    'Explicit matcher equality should be preserved',
  ).toEqual(silence.matchers);
  expect(silence, 'Matcher normalization should not mutate the source silence').toEqual(original);
});

it('preserves existing firing alerts without matching them again', () => {
  const alerts = [makeAlert({ labels: { alertname: 'AnotherAlert' } })];
  const silence = makeSilence({ firingAlerts: alerts });
  const original = structuredClone(silence);

  const managed = toManagedSilence(silence);

  expect(managed.firingAlerts, 'Existing firing alerts should retain their array reference').toBe(
    alerts,
  );
  expect(silence, 'Preserving firing alerts should not mutate the source silence').toEqual(
    original,
  );
});
