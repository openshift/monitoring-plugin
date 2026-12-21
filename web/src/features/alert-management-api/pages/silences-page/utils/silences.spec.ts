import { SilenceStates } from '@openshift-console/dynamic-plugin-sdk';
import type { TFunction } from 'i18next';

import {
  defaultSilenceColumns,
  defaultSilenceFilters,
  filterSilences,
  getSilenceFilterOptions,
  getSilenceFilterValues,
  matcherText,
  parseSilenceColumns,
  sortSilences,
} from '@/features/alert-management-api/pages/silences-page/utils/silences';
import { makeManagedSilence } from '@/features/alert-management-api/tests/utils/managed-object-factories';
import { toManagedSilence } from '@/features/alert-management-api/utils/silences';
import { createMockAlertManagementBackend } from '@/shared/test-utils/alert/mock-alert-management-backend';
import { makeAlert } from '@/shared/test-utils/alert/utils/object-factories';
import { daysOffset, minutesOffset } from '@/shared/test-utils/fixture-time';

it('filters managed silences by name and all three backend states', () => {
  const silences = [SilenceStates.Active, SilenceStates.Pending, SilenceStates.Expired].map(
    (state, index) =>
      makeManagedSilence({
        id: String(index),
        matchers: [{ name: 'alertname', value: `Alert${index}`, isRegex: false }],
        status: { state },
      }),
  );
  expect(
    filterSilences(silences, {
      ...defaultSilenceFilters,
      name: ' ALERT1 ',
      state: ['pending'],
    }).map(({ id }) => id),
    'Name filtering should trim whitespace, ignore case, and combine with state',
  ).toEqual(['1']);
  const defaultStates = filterSilences(silences, defaultSilenceFilters).map(
    ({ status }) => status.state,
  );
  expect(defaultStates, 'Default filters should include only active and pending silences').toEqual([
    SilenceStates.Active,
    SilenceStates.Pending,
  ]);
  expect(
    filterSilences(silences, { ...defaultSilenceFilters, state: [] }),
    'An empty state filter should include every state',
  ).toHaveLength(3);
  expect(
    filterSilences(silences, { ...defaultSilenceFilters, name: 'missing' }),
    'An unmatched name should return no silences',
  ).toHaveLength(0);
  for (const state of [SilenceStates.Active, SilenceStates.Pending, SilenceStates.Expired]) {
    expect(
      filterSilences(silences, { ...defaultSilenceFilters, state: [state] }),
      `Filtering by ${state} should return only that state`,
    ).toHaveLength(1);
  }
});

it('filters namespaces and states with OR, labels with AND, and combines filter categories', () => {
  const silences = createMockAlertManagementBackend().getSilences().map(toManagedSilence);
  const names = (filters: Partial<typeof defaultSilenceFilters>) =>
    filterSilences(silences, { ...defaultSilenceFilters, ...filters })
      .map(({ name }) => name)
      .sort();
  expect(
    names({ namespace: ['production', 'payments'] }),
    'Namespace choices should be combined with OR',
  ).toEqual([
    'HighRequestLatency',
    'ServiceUnavailable',
    'WorkloadPaymentServiceRequestQueueAgeAboveThreshold',
  ]);
  expect(
    names({ state: ['active', 'pending'] }),
    'State choices should be combined with OR',
  ).toHaveLength(6);
  expect(
    names({ labels: ['team=application', 'environment!=dev'] }),
    'Label choices should be combined with AND',
  ).toEqual(['ServiceUnavailable']);
  expect(
    names({ labels: ['pod!~api-(2|4)'] }),
    'The label filter should preserve the negated regex operator',
  ).toEqual(['RepeatedRequestLatency']);
  expect(
    names({ scope: ['Cluster'] }),
    'Cluster scope should exclude silences with namespace matchers',
  ).toEqual(['AlertmanagerReceiversNotConfigured', 'RepeatedRequestLatency']);
  expect(
    names({ scope: ['Namespace'] }),
    'Namespace scope should exclude cluster silences',
  ).toEqual([
    'HighRequestLatency',
    'ServiceUnavailable',
    'Watchdog',
    'WorkloadPaymentServiceRequestQueueAgeAboveThreshold',
  ]);
  expect(
    names({ namespace: ['production'], state: ['pending'] }),
    'Namespace and state categories should both match',
  ).toEqual([]);
  expect(
    names({
      namespace: ['production'],
      labels: ['team=application'],
      scope: ['Namespace'],
      state: ['active'],
      name: 'SERVICE',
    }),
    'All filter categories should be applied together',
  ).toEqual(['ServiceUnavailable']);
});

it.each([
  { matcher: { value: 'payments', isRegex: false, isEqual: true }, exact: true },
  { matcher: { value: 'payments', isRegex: false }, exact: true },
  { matcher: { value: 'prod.*', isRegex: true, isEqual: true }, exact: false },
  { matcher: { value: 'dev', isRegex: false, isEqual: false }, exact: false },
  { matcher: { value: 'test.*', isRegex: true, isEqual: false }, exact: false },
])('only uses exact equality for namespace filtering: $matcher', ({ matcher, exact }) => {
  const silence = makeManagedSilence({ matchers: [{ name: 'namespace', ...matcher }] });
  expect(
    getSilenceFilterValues(silence, 'scope'),
    'Every namespace matcher operator should imply namespace scope',
  ).toEqual(['Namespace']);
  expect(
    filterSilences([silence], { ...defaultSilenceFilters, namespace: [matcher.value] }),
    'Namespace filtering should match only exact equality matchers',
  ).toEqual(exact ? [silence] : []);
});

it('counts each silence once per option and preserves label matcher operators', () => {
  const options = getSilenceFilterOptions(
    [
      makeManagedSilence({
        matchers: [
          { name: 'namespace', value: 'payments', isRegex: false },
          { name: 'namespace', value: 'payments', isRegex: false },
          { name: 'env', value: 'prod.*', isRegex: true, isEqual: false },
        ],
      }),
      makeManagedSilence({
        matchers: [
          { name: 'namespace', value: 'logging', isRegex: false },
          { name: 'namespace', value: 'prod.*', isRegex: true },
          { name: 'namespace', value: 'dev', isRegex: false, isEqual: false },
        ],
      }),
      makeManagedSilence({ matchers: [] }),
    ],
    ((key: string) => `translated:${key}`) as TFunction,
  );
  expect(
    options.namespace,
    'Namespace options should deduplicate exact matchers and exclude regex and negated matchers',
  ).toEqual([
    { value: 'logging', label: 'logging', count: 1 },
    { value: 'payments', label: 'payments', count: 1 },
  ]);
  expect(options.labels, 'Label options should preserve negated regex operators').toContainEqual({
    value: 'env!~prod.*',
    label: 'env!~prod.*',
    count: 1,
  });
  expect(
    options.scope,
    'Scope counts should count silences rather than namespace matchers',
  ).toContainEqual({ value: 'Namespace', label: 'Namespace', count: 2 });
  expect(options.state, 'State options should include translated labels and zero counts').toEqual([
    { value: 'active', label: 'translated:Active', count: 3 },
    { value: 'pending', label: 'translated:Pending', count: 0 },
    { value: 'expired', label: 'translated:Expired', count: 0 },
  ]);
});

it('formats every matcher operator including omitted equality', () => {
  const matcher = { name: 'namespace', value: 'test', isRegex: false };
  expect(matcherText(matcher), 'Omitted equality should format as an equality matcher').toBe(
    'namespace=test',
  );
  expect(
    matcherText({ ...matcher, isEqual: false }),
    'Negated equality should format with !=',
  ).toBe('namespace!=test');
  expect(matcherText({ ...matcher, isRegex: true }), 'Regex equality should format with =~').toBe(
    'namespace=~test',
  );
  expect(
    matcherText({ ...matcher, isRegex: true, isEqual: false }),
    'Negated regex should format with !~',
  ).toBe('namespace!~test');
});

it('sorts chronologically without mutating the source', () => {
  const silences = [
    makeManagedSilence({ id: '1' }),
    makeManagedSilence({ id: '2', startsAt: minutesOffset(-1) }),
  ];
  expect(
    sortSilences(silences, { column: 'startsAt', direction: 'asc' }).map(({ id }) => id),
    'Ascending start times should place the earlier timestamp first',
  ).toEqual(['2', '1']);
  expect(
    sortSilences(silences, { column: 'startsAt', direction: 'desc' }).map(({ id }) => id),
    'Descending start times should place the later timestamp first',
  ).toEqual(['1', '2']);
  expect(silences[0].id, 'Sorting should not reorder the source array').toBe('1');
});

it.each(['name', 'createdBy', 'state', 'matchers', 'startsAt', 'endsAt'] as const)(
  'sorts %s in both directions',
  (column) => {
    const silences = [
      makeManagedSilence({
        id: 'b',
        name: 'Zulu',
        createdBy: 'zulu',
        status: { state: SilenceStates.Pending },
        startsAt: daysOffset(1),
        endsAt: daysOffset(2),
        matchers: [{ name: 'alertname', value: 'Zulu', isRegex: false }],
      }),
      makeManagedSilence({
        id: 'a',
        name: 'Alpha',
        createdBy: 'alpha',
        status: { state: SilenceStates.Active },
        matchers: [{ name: 'alertname', value: 'Alpha', isRegex: false }],
      }),
    ];
    expect(
      sortSilences(silences, { column, direction: 'asc' }).map(({ id }) => id),
      `${column} should sort in ascending order`,
    ).toEqual(['a', 'b']);
    expect(
      sortSilences(silences, { column, direction: 'desc' }).map(({ id }) => id),
      `${column} should sort in descending order`,
    ).toEqual(['b', 'a']);
  },
);

it('sorts state by lifecycle order instead of alphabetically', () => {
  const silences = [
    makeManagedSilence({ id: 'expired', name: 'A', status: { state: SilenceStates.Expired } }),
    makeManagedSilence({ id: 'pending', name: 'B', status: { state: SilenceStates.Pending } }),
    makeManagedSilence({ id: 'active', name: 'C', status: { state: SilenceStates.Active } }),
  ];
  expect(
    sortSilences(silences, { column: 'state', direction: 'asc' }).map(({ id }) => id),
    'Ascending state should follow Active, Pending, Expired',
  ).toEqual(['active', 'pending', 'expired']);
  expect(
    sortSilences(silences, { column: 'state', direction: 'desc' }).map(({ id }) => id),
    'Descending state should follow Expired, Pending, Active',
  ).toEqual(['expired', 'pending', 'active']);
});

it.each(['asc', 'desc'] as const)(
  'uses ascending name and ID tie-breakers when sorting %s',
  (direction) => {
    const silences = [
      makeManagedSilence({ id: 'z', name: 'Alpha' }),
      makeManagedSilence({ id: 'a', name: 'Zulu' }),
      makeManagedSilence({ id: 'b', name: 'Alpha' }),
    ];
    for (const column of ['state', 'firingAlerts'] as const) {
      expect(
        sortSilences(silences, { column, direction }).map(({ id }) => id),
        `${column} ties should use ascending names and IDs when sorting ${direction}`,
      ).toEqual(['b', 'z', 'a']);
    }
    expect(
      sortSilences(silences, { column: 'name', direction }).map(({ id }) => id),
      `Name sorting should respect ${direction} while breaking ties by ascending ID`,
    ).toEqual(direction === 'asc' ? ['b', 'z', 'a'] : ['a', 'b', 'z']);
  },
);

it.each([null, 'invalid', '{}', '[]', '["state"]', '["name","unknown"]'])(
  'restores default columns for invalid or incomplete input: %s',
  (value) => {
    expect(
      parseSilenceColumns(value),
      'Invalid or incomplete column settings should restore defaults',
    ).toEqual(defaultSilenceColumns);
  },
);

it('defaults to Firing alerts before State with Starts and Ends hidden but selectable', () => {
  expect(
    defaultSilenceColumns,
    'Default columns should place firing alerts before state and omit timestamps',
  ).toEqual(['name', 'matchers', 'firingAlerts', 'state', 'createdBy']);
  expect(
    parseSilenceColumns('["name","startsAt","endsAt"]'),
    'Hidden timestamp columns should still be selectable',
  ).toEqual(['name', 'startsAt', 'endsAt']);
});

it('sorts Firing alerts numerically, including empty arrays', () => {
  const alerts = Array.from({ length: 10 }, () => makeAlert());
  const silences = [
    makeManagedSilence({ id: 'ten', firingAlerts: alerts }),
    makeManagedSilence({ id: 'two', firingAlerts: alerts.slice(0, 2) }),
    makeManagedSilence({ id: 'none', firingAlerts: [] }),
  ];
  expect(
    sortSilences(silences, { column: 'firingAlerts', direction: 'asc' }).map(({ id }) => id),
    'Ascending firing-alert counts should be numeric and include zero',
  ).toEqual(['none', 'two', 'ten']);
  expect(
    sortSilences(silences, { column: 'firingAlerts', direction: 'desc' }).map(({ id }) => id),
    'Descending firing-alert counts should place ten before two',
  ).toEqual(['ten', 'two', 'none']);
});

it('preserves valid column order and removes duplicates', () => {
  expect(parseSilenceColumns('["name","name"]'), 'Duplicate column keys should be removed').toEqual(
    ['name'],
  );
  expect(
    parseSilenceColumns('["state","name"]'),
    'Valid configured column order should be preserved',
  ).toEqual(['state', 'name']);
});
