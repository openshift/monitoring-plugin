/** @vitest-environment jsdom */
import { screen } from '@testing-library/react';

import {
  currentParams,
  managementQueries,
  mount,
  query,
  rerenderPage,
  resetPageQueries,
  tableNames,
} from '@/features/alert-management-api/pages/silences-page/tests/SilencesManagementPageTestUtils';

beforeEach(resetPageQueries);

it.each([
  new Error('Network error'),
  Object.assign(new Error('Service unavailable'), { code: 503 }),
])('shows a general loading error for $message', (error) => {
  Object.assign(query, { data: undefined, isError: true, error });

  mount();

  expect(
    screen.getByText('Error loading silences'),
    'The loading error should be displayed',
  ).toBeDefined();
  expect(
    screen.getByText(error.message),
    'The underlying failure should be displayed',
  ).toBeDefined();
  expect(
    screen.queryByText(/due to cluster policy/),
    'A network or server error should not be described as access denied',
  ).toBeNull();
  expect(screen.queryByRole('table'), 'The table should be hidden without silence data').toBeNull();
});

it.each([401, 403])('shows access denied for an initial HTTP %s error', (status) => {
  const error = Object.assign(new Error('Cannot access silences'), { response: { status } });
  Object.assign(query, { data: undefined, isError: true, error });

  mount();

  expect(
    screen.getByText(/due to cluster policy/),
    'Authorization failures should show access denied',
  ).toBeDefined();
  expect(
    screen.getByText(error.message),
    'The authorization failure should be displayed',
  ).toBeDefined();
});

it('hides the table during initial silence loading', () => {
  query.data = undefined;
  query.isLoading = true;
  mount();

  expect(
    screen.queryByRole('table'),
    'The table should be hidden during initial silence loading',
  ).toBeNull();
});

it.each(['rules', 'alerts'] as const)(
  'renders silences while %s loads and fills in the counts when it resolves',
  (endpoint) => {
    const loadedData = managementQueries[endpoint].data;
    managementQueries[endpoint].data = undefined;
    managementQueries[endpoint].isLoading = true;

    const view = mount('?page=2&perPage=2');

    expect(tableNames(), 'The requested page should show two silences').toHaveLength(2);
    expect(currentParams().get('page'), 'Loading counts should not clamp the page').toBe('2');
    expect(screen.getAllByText('Unavailable')).toHaveLength(2);
    expect(screen.queryByText('Error loading firing alert counts')).toBeNull();

    managementQueries[endpoint].data = loadedData;
    managementQueries[endpoint].isLoading = false;
    rerenderPage(view);

    expect(screen.queryByText('Unavailable')).toBeNull();
    expect(tableNames()).toHaveLength(2);
  },
);

it.each(['rules', 'alerts'] as const)(
  'shows a count warning without hiding silences on an initial %s error',
  (endpoint) => {
    Object.assign(managementQueries[endpoint], {
      data: undefined,
      isError: true,
      error: new Error(`${endpoint} unavailable`),
    });

    mount();

    expect(
      screen.getByText(`${endpoint} unavailable`),
      `The initial ${endpoint} error should be displayed`,
    ).toBeDefined();
    expect(screen.getByText('Error loading firing alert counts')).toBeDefined();
    expect(tableNames(), 'Active and pending silences should remain visible').toHaveLength(6);
    expect(screen.getAllByText('Unavailable'), 'Counts should not be shown as zero').toHaveLength(
      6,
    );
  },
);

it.each(['rules', 'alerts'] as const)('keeps combined data on a %s refresh error', (endpoint) => {
  Object.assign(managementQueries[endpoint], {
    isError: true,
    error: new Error(`${endpoint} refresh failed`),
  });

  mount();

  expect(
    screen.getByText('Error loading firing alert counts'),
    `A ${endpoint} refresh failure should show a warning`,
  ).toBeDefined();
  expect(
    screen.getByText(`${endpoint} refresh failed`),
    'The refresh warning should include the underlying error',
  ).toBeDefined();
  expect(
    tableNames(),
    'Previously loaded silences should remain visible after a refresh error',
  ).toHaveLength(6);
  expect(
    screen.queryByText('Unavailable'),
    'Previously loaded counts should remain visible',
  ).toBeNull();
});

it('keeps stale data visible with a refresh warning and handles empty data', () => {
  query.isError = true;
  query.error = new Error('refresh failed');

  mount();

  expect(
    screen.getByText('Error loading silences'),
    'A silence refresh failure should show a warning',
  ).toBeDefined();
  expect(tableNames(), 'A silence refresh failure should preserve the stale rows').toHaveLength(6);
});

it('shows empty state and clamps a stale page', () => {
  query.data = [];

  mount('?page=9');

  expect(
    screen.getByText('No silences found'),
    'An empty successful response should show the empty state',
  ).toBeDefined();
  expect(
    screen.getByText('?page=1&perPage=20'),
    'An empty result should clamp an out-of-range page to one',
  ).toBeDefined();
});
