/** @vitest-environment jsdom */
import { act, fireEvent, screen, within } from '@testing-library/react';

import {
  checkedRows,
  currentParams,
  mount,
  navigate,
  openFilters,
  query,
  resetPageQueries,
  selectState,
  tableNames,
} from '@/features/alert-management-api/pages/silences-page/tests/SilencesManagementPageTestUtils';
import { QueryParams } from '@/shared/constants/query-params';

beforeEach(resetPageQueries);

describe('default silence states', () => {
  it('shows only active and pending silences by default and selects both state filters', async () => {
    mount();

    expect(tableNames(), 'Default filters should show active and pending silences').toHaveLength(6);
    expect(
      screen.queryByText('ExpiredAlert'),
      'Expired silences should be hidden by default',
    ).toBeNull();

    openFilters();
    const panel = within(document.getElementById('silence-filters')!);
    await act(async () => fireEvent.click(panel.getByRole('button', { name: 'State (2)' })));

    for (const label of ['Active (5)', 'Pending (1)']) {
      expect(
        (screen.getByRole('checkbox', { name: label }) as HTMLInputElement).checked,
        `${label} should be selected by default`,
      ).toBe(true);
    }
    expect(
      (screen.getByRole('checkbox', { name: 'Expired (2)' }) as HTMLInputElement).checked,
      'The expired state filter should not be selected by default',
    ).toBe(false);
  });

  it.each([
    { search: '?state=expired', count: 2 },
    { search: '?state=', count: 8 },
  ])('honors explicit URL state filters: $search', ({ search, count }) => {
    mount(search);

    expect(
      tableNames(),
      `URL state filters should determine the row count for ${search}`,
    ).toHaveLength(count);
    expect(
      screen.getByText('ExpiredAlert'),
      'Explicit state filters should allow expired silences',
    ).toBeDefined();
  });

  it('preserves an all-states choice across filter changes and browser history', () => {
    mount();

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove filter' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter' }));

    expect(tableNames(), 'Removing both default states should show every silence').toHaveLength(
      query.data.length,
    );
    expect(
      currentParams().getAll(QueryParams.State),
      'All states should be encoded explicitly in the URL',
    ).toEqual(['']);

    act(() => navigate(-1));

    expect(tableNames(), 'Back navigation should restore the pending-only filter').toHaveLength(1);
    expect(tableNames()[0], 'The pending silence should be restored by browser history').toContain(
      'HighRequestLatency',
    );

    act(() => navigate(1));

    expect(tableNames(), 'Forward navigation should restore the all-states choice').toHaveLength(
      query.data.length,
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Search by silence name' }), {
      target: { value: 'Expired' },
    });

    expect(
      tableNames(),
      'Name filtering should not restore the default state restriction',
    ).toHaveLength(2);
    expect(
      currentParams().getAll(QueryParams.State),
      'Changing another filter should retain explicit all-states selection',
    ).toEqual(['']);
  });

  it.each(['Clear filters', 'Clear all filters'])(
    'shows all silence states after clicking %s',
    (buttonName) => {
      mount('?state=expired&name=Expired&refreshInterval=30000');

      if (buttonName === 'Clear all filters') {
        openFilters();
      }
      fireEvent.click(screen.getByRole('button', { name: buttonName }));

      expect(tableNames(), `${buttonName} should show all silence states`).toHaveLength(
        query.data.length,
      );
      expect(
        screen.getByText('ExpiredAlert'),
        'Clearing filters should include expired silences',
      ).toBeDefined();

      expect(
        currentParams().getAll(QueryParams.State),
        'Clearing filters should encode all states explicitly',
      ).toEqual(['']);

      expect(currentParams().has('name'), 'Clearing filters should remove the name parameter').toBe(
        false,
      );
      expect(
        currentParams().get('refreshInterval'),
        'Clearing filters should preserve the refresh interval',
      ).toBe('30000');

      expect(
        screen.queryByRole('button', { name: 'Remove filter' }),
        'No filter chips should remain after clearing',
      ).toBeNull();

      act(() => navigate(-1));

      expect(tableNames(), 'Back navigation should restore the expired-only result').toHaveLength(
        2,
      );
      expect(
        currentParams().getAll(QueryParams.State),
        'Back navigation should restore the expired state parameter',
      ).toEqual(['expired']);
    },
  );
});

it('filters pending and name, resets page and selection, and supports browser history', async () => {
  mount('?perPage=2&page=2');

  fireEvent.click(
    screen.getByRole('checkbox', { name: 'Select AlertmanagerReceiversNotConfigured' }),
  );

  expect(
    screen.getByRole('button', { name: /Expire selected silences/ }).textContent,
    'Selecting a row should update the bulk action count',
  ).toContain('(1)');

  await selectState('Pending');

  expect(tableNames(), 'The pending filter should show one silence').toHaveLength(1);
  expect(tableNames()[0], 'The pending filter should show the scheduled silence').toContain(
    'HighRequestLatency',
  );
  expect(
    screen.queryByRole('button', { name: /Expire selected silences/ }),
    'Changing state filters should clear selection',
  ).toBeNull();

  act(() => navigate(-1));

  expect(tableNames()[0], 'Back navigation should restore the earlier page').toContain(
    'AlertmanagerReceiversNotConfigured',
  );

  fireEvent.change(screen.getByRole('textbox', { name: 'Search by silence name' }), {
    target: { value: 'serviceunavailable' },
  });

  expect(tableNames(), 'Name search should narrow results to one silence').toHaveLength(1);
  expect(tableNames()[0], 'Name search should ignore case').toContain('ServiceUnavailable');
});

it('replaces the current history entry when typing or clearing a silence name', () => {
  mount();
  act(() => navigate('?state=active&page=2&perPage=2'));

  const search = screen.getByRole('textbox', { name: 'Search by silence name' });
  for (const value of ['S', 'Se', 'ServiceUnavailable']) {
    fireEvent.change(search, { target: { value } });
  }
  expect(currentParams().get(QueryParams.Name)).toBe('ServiceUnavailable');
  expect(currentParams().get(QueryParams.Page)).toBe('1');
  expect(currentParams().get(QueryParams.State)).toBe('active');

  act(() => navigate(-1));
  expect(currentParams().toString(), 'Back should skip the intermediate searches').toBe('');

  act(() => navigate(1));
  expect(currentParams().get(QueryParams.Name)).toBe('ServiceUnavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  expect(currentParams().has(QueryParams.Name)).toBe(false);

  act(() => navigate(-1));
  expect(currentParams().toString(), 'Clearing should not add a history entry').toBe('');
});

it('restores multiple valid URL states and ignores invalid states', async () => {
  mount('?state=invalid&state=pending&state=active');

  expect(
    tableNames(),
    'Valid URL states should be restored even alongside invalid values',
  ).toHaveLength(6);
  expect(
    screen.queryByText('invalid'),
    'Invalid states should not produce a filter chip',
  ).toBeNull();

  openFilters();
  const panel = within(document.getElementById('silence-filters')!);
  await act(async () => fireEvent.click(panel.getByRole('button', { name: 'State (2)' })));

  for (const label of ['Pending (1)', 'Active (5)']) {
    expect(
      (screen.getByRole('checkbox', { name: label }) as HTMLInputElement).checked,
      `${label} should be restored from URL state parameters`,
    ).toBe(true);
  }
});

it('opens and closes the filter sidebar without losing URL filters', () => {
  mount('?scope=Namespace');

  expect(
    screen.queryByRole('heading', { name: 'Filter silences' }),
    'The filter sidebar should be closed initially',
  ).toBeNull();

  openFilters();

  expect(
    screen.getByRole('heading', { name: 'Filter silences' }),
    'The filter toggle should open the sidebar',
  ).toBeDefined();
  expect(
    screen.getByRole('button', { name: 'Open silence filters' }).getAttribute('aria-expanded'),
    'The filter toggle should announce that its sidebar is expanded',
  ).toBe('true');

  fireEvent.click(screen.getByRole('button', { name: 'Close' }));

  expect(
    screen.queryByRole('heading', { name: 'Filter silences' }),
    'The close button should hide the sidebar',
  ).toBeNull();
  expect(currentParams().get('scope'), 'Closing the sidebar should preserve URL filters').toBe(
    'Namespace',
  );
});

it('combines all sidebar filters, resets pagination and selection, and preserves URL settings', async () => {
  mount('?perPage=2&page=2&sort=name&sortDirection=desc&refreshInterval=30000');

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select ServiceUnavailable' }));
  openFilters();
  const panel = within(document.getElementById('silence-filters')!);
  fireEvent.click(panel.getByRole('button', { name: 'Namespace' }));

  expect(currentParams().get('page'), 'Changing sidebar filters should reset pagination').toBe('1');
  expect(checkedRows(), 'Changing sidebar filters should clear selected rows').toHaveLength(0);

  const namespaceToggle = panel.getByRole('button', { name: 'Select namespaces' });
  await act(async () => fireEvent.click(namespaceToggle));
  fireEvent.change(screen.getByRole('textbox', { name: 'Search namespaces' }), {
    target: { value: 'PAY' },
  });

  expect(
    screen.queryByRole('checkbox', { name: 'production (1)' }),
    'Namespace search should hide nonmatching options',
  ).toBeNull();

  fireEvent.click(screen.getByRole('checkbox', { name: 'payments (2)' }));
  await act(async () => fireEvent.click(namespaceToggle));

  const labelsToggle = panel.getByRole('button', { name: 'Select labels' });
  await act(async () => fireEvent.click(labelsToggle));
  fireEvent.change(screen.getByRole('textbox', { name: 'Search silence labels' }), {
    target: { value: 'TEAM=' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: 'team=application (3)' }));
  await act(async () => fireEvent.click(labelsToggle));

  await selectState('Pending');

  expect(
    tableNames(),
    'Combining all sidebar filters should leave one matching silence',
  ).toHaveLength(1);
  expect(tableNames()[0], 'The scheduled silence should satisfy all sidebar filters').toContain(
    'HighRequestLatency',
  );
  expect(
    currentParams().getAll('namespace'),
    'The selected namespace should be stored in the URL',
  ).toEqual(['payments']);
  expect(
    currentParams().getAll('labels'),
    'The selected matcher should be stored in the URL',
  ).toEqual(['team=application']);
  expect(currentParams().getAll('scope'), 'The selected scope should be stored in the URL').toEqual(
    ['Namespace'],
  );
  expect(
    currentParams().getAll(QueryParams.State),
    'The selected state should be stored in the URL',
  ).toEqual(['pending']);
  expect(
    currentParams().get('sortDirection'),
    'Changing sidebar filters should preserve sort direction',
  ).toBe('desc');
  expect(
    currentParams().get('refreshInterval'),
    'Changing sidebar filters should preserve the refresh interval',
  ).toBe('30000');

  act(() => navigate(-1));

  expect(
    tableNames(),
    'Back navigation should restore results from the previous filter combination',
  ).toHaveLength(2);

  fireEvent.click(panel.getByRole('button', { name: 'Clear all filters' }));

  for (const key of ['namespace', 'labels', 'scope']) {
    expect(currentParams().has(key), `Clear all should remove the ${key} filter parameter`).toBe(
      false,
    );
  }
  expect(
    currentParams().getAll(QueryParams.State),
    'Clear all should explicitly select every state',
  ).toEqual(['']);
  expect(currentParams().get('sortDirection'), 'Clear all should preserve sort direction').toBe(
    'desc',
  );
  expect(
    currentParams().get('refreshInterval'),
    'Clear all should preserve the refresh interval',
  ).toBe('30000');
});

it('restores namespace, label and scope chips and removes them without opening the sidebar', () => {
  mount('?namespace=payments&labels=team%3Dapplication&scope=Namespace');

  expect(
    tableNames(),
    'URL namespace, label, and scope filters should be applied together',
  ).toHaveLength(2);

  const toolbar = within(
    screen
      .getByRole('textbox', { name: 'Search by silence name' })
      .closest<HTMLElement>('.pf-v6-c-panel__main')!,
  );

  expect(
    toolbar.getByText('payments'),
    'The namespace chip should be restored from the URL',
  ).toBeDefined();
  expect(
    toolbar.getByText('team=application'),
    'The label chip should be restored from the URL',
  ).toBeDefined();

  fireEvent.click(screen.getAllByRole('button', { name: 'Remove filter' })[0]);

  expect(
    currentParams().has('namespace'),
    'Removing the namespace chip should remove its URL parameter',
  ).toBe(false);
  expect(currentParams().get('labels'), 'Removing one chip should preserve the other filters').toBe(
    'team=application',
  );

  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

  expect(tableNames(), 'Clearing toolbar filters should restore all fixture silences').toHaveLength(
    query.data.length,
  );
});

it('removes state chips and clears filters while preserving sorting and refresh settings', async () => {
  mount('?state=pending&name=Latency&sort=name&sortDirection=desc&refreshInterval=30000');

  fireEvent.click(screen.getByRole('button', { name: 'Remove filter' }));

  expect(
    currentParams().getAll(QueryParams.State),
    'Removing the state chip should explicitly enable all states',
  ).toEqual(['']);
  expect(currentParams().get('name'), 'Removing the state chip should preserve name search').toBe(
    'Latency',
  );
  expect(tableNames(), 'Removing the state restriction should show all name matches').toHaveLength(
    2,
  );

  await selectState('Active');
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

  expect(
    currentParams().getAll(QueryParams.State),
    'Clear filters should retain an explicit all-states parameter',
  ).toEqual(['']);
  expect(currentParams().has('name'), 'Clear filters should remove name search').toBe(false);
  expect(
    currentParams().get('sortDirection'),
    'Clear filters should retain the current sort direction',
  ).toBe('desc');
  expect(
    currentParams().get('refreshInterval'),
    'Clear filters should retain the current refresh interval',
  ).toBe('30000');
  expect(currentParams().get('page'), 'Clear filters should reset to the first page').toBe('1');
});
