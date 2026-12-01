/** @vitest-environment jsdom */
import { SilenceStates } from '@openshift-console/dynamic-plugin-sdk';
import { act, fireEvent, screen, within } from '@testing-library/react';

import {
  checkedRows,
  managementQueries,
  mount,
  navigate,
  query,
  resetPageQueries,
  tableNames,
} from '@/features/alert-management-api/pages/silences-page/tests/SilencesManagementPageTestUtils';

beforeEach(resetPageQueries);

it('shows the bulk expire action beside table controls only when silences are selected', () => {
  mount();

  expect(
    screen.queryByRole('button', { name: /Expire selected silences/ }),
    'Bulk expiration should be hidden when no silences are selected',
  ).toBeNull();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert0' }));
  const tableControls = within(
    screen.getByRole('button', { name: 'Manage columns' }).closest<HTMLElement>('.pf-v6-l-flex')!,
  );
  const expireButton = tableControls.getByRole('button', { name: 'Expire selected silences (1)' });

  expect(
    expireButton.getAttribute('aria-disabled'),
    'Bulk expiration should remain disabled until implemented',
  ).toBe('true');

  const filterToolbar = within(
    screen
      .getByRole('textbox', { name: 'Search by silence name' })
      .closest<HTMLElement>('.pf-v6-c-panel__main')!,
  );

  expect(
    filterToolbar.queryByRole('button', { name: /Expire selected silences/ }),
    'Bulk expiration should not appear in the filter toolbar',
  ).toBeNull();
  expect(
    filterToolbar.getByRole('link', { name: 'Create silence' }),
    'Create silence should remain in the filter toolbar',
  ).toBeDefined();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert0' }));

  expect(
    screen.queryByRole('button', { name: /Expire selected silences/ }),
    'Deselecting the last silence should hide bulk expiration',
  ).toBeNull();
});

it('sorts with URL controls and keeps selection on an unchanged refresh', () => {
  mount('?perPage=2');

  fireEvent.click(screen.getByRole('button', { name: 'Silence name' }));

  expect(tableNames()[0], 'Clicking the name header should sort names ascending').toContain(
    'Alert0',
  );

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select all silences on this page' }));

  expect(
    screen.getByRole('button', { name: /Expire selected silences/ }).textContent,
    'Selecting the page should select both visible silences',
  ).toContain('(2)');

  query.dataUpdatedAt++;
  act(() => navigate('?perPage=2&sort=name&sortDirection=desc&refresh=1'));

  expect(tableNames()[0], 'URL sorting should update the visible row order').toContain('Alert4');
  expect(
    screen.getByRole('button', { name: /Expire selected silences/ }).textContent,
    'An unchanged refresh should preserve both selected silences',
  ).toContain('(2)');
});

it.each(['rules', 'alerts', 'silences'] as const)(
  'keeps selection when %s refreshes with unchanged data',
  (endpoint) => {
    mount();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert0' }));

    if (endpoint === 'silences') {
      query.data = structuredClone(query.data);
      query.dataUpdatedAt++;
    } else {
      const refreshedQuery = managementQueries[endpoint];
      refreshedQuery.data = { ...refreshedQuery.data };
      refreshedQuery.dataUpdatedAt++;
    }
    act(() => navigate('?refresh=1'));

    expect(
      (screen.getByRole('checkbox', { name: 'Select Alert0' }) as HTMLInputElement).checked,
      `An unchanged ${endpoint} refresh should preserve the selected row`,
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: /Expire selected silences/ }).textContent,
      'The bulk action should retain its selection count after an unchanged refresh',
    ).toContain('(1)');
  },
);

it.each(['rules', 'alerts'] as const)(
  'preserves selection when %s data changes without new silences',
  (endpoint) => {
    mount();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert0' }));

    managementQueries[endpoint].data = { changed: true };
    managementQueries[endpoint].dataUpdatedAt++;
    act(() => navigate('?refresh=1'));

    expect(
      (screen.getByRole('checkbox', { name: 'Select Alert0' }) as HTMLInputElement).checked,
      `Changed ${endpoint} data should not deselect a silence still in the results`,
    ).toBe(true);
  },
);

it('preserves page selections across pagination and supports deselecting the current page', () => {
  mount('?perPage=2');
  const selectPage = () =>
    screen.getByRole('checkbox', { name: 'Select all silences on this page' });

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert0' }));

  expect(
    (selectPage() as HTMLInputElement).indeterminate,
    'Selecting one row should make the page checkbox indeterminate',
  ).toBe(true);

  fireEvent.click(selectPage());

  expect(
    checkedRows(),
    'Selecting the first page should check its two rows and header',
  ).toHaveLength(3);

  fireEvent.click(screen.getAllByRole('button', { name: 'Go to next page' })[0]);

  expect(checkedRows(), 'The second page should initially have no selected rows').toHaveLength(0);

  fireEvent.click(selectPage());

  expect(
    checkedRows(),
    'Selecting the second page should check its two rows and header',
  ).toHaveLength(3);
  expect(
    screen.getByRole('button', { name: /Expire selected silences/ }).textContent,
    'Selections from both pages should contribute to the bulk count',
  ).toContain('(4)');

  fireEvent.click(selectPage());

  expect(checkedRows(), 'Deselecting the second page should uncheck all of its rows').toHaveLength(
    0,
  );
  expect(
    screen.getByRole('button', { name: /Expire selected silences/ }).textContent,
    'Deselecting the current page should preserve off-page selections',
  ).toContain('(2)');

  fireEvent.click(screen.getAllByRole('button', { name: 'Go to previous page' })[0]);

  expect(
    checkedRows(),
    'Returning to the first page should restore its selected rows and header',
  ).toHaveLength(3);
});

it('does not restore stale selection when navigating back to an earlier filter', () => {
  mount('?state=active');

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert0' }));
  act(() => navigate('?state=pending'));
  act(() => navigate(-1));

  expect(
    checkedRows(),
    'Browser history should not restore a selection cleared by filter changes',
  ).toHaveLength(0);
});

it.each(['removed', 'expired'] as const)(
  'clears a selected silence that is %s without losing other selections',
  (change) => {
    mount();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert0' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alert1' }));

    const originalSilences = query.data!;
    if (change === 'removed') {
      query.data = originalSilences.filter(({ id }) => id !== '0');
    } else {
      query.data = originalSilences.map((silence) =>
        silence.id === '0' ? { ...silence, status: { state: SilenceStates.Expired } } : silence,
      );
    }
    act(() => navigate('?refresh=1'));

    expect(
      screen.queryByRole('checkbox', { name: 'Select Alert0' }),
      'The removed or expired silence should no longer appear in the results',
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Expire selected silences (1)' }),
      'Only the selection still in the results should count toward the bulk action',
    ).toBeDefined();
    expect(
      (screen.getByRole('checkbox', { name: 'Select Alert1' }) as HTMLInputElement).checked,
      'The other selected silence should stay checked',
    ).toBe(true);

    query.data = originalSilences;
    act(() => navigate('?refresh=2'));

    expect(
      (screen.getByRole('checkbox', { name: 'Select Alert0' }) as HTMLInputElement).checked,
      'Returning silences should not regain a pruned selection',
    ).toBe(false);
  },
);
