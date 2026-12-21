/** @vitest-environment jsdom */
import { act, fireEvent, screen, within } from '@testing-library/react';

import {
  currentParams,
  mount,
  query,
  resetPageQueries,
  silenceById,
  tableNames,
} from '@/features/alert-management-api/pages/silences-page/tests/SilencesManagementPageTestUtils';
import { toManagedSilence } from '@/features/alert-management-api/utils/silences';
import { QueryParams } from '@/shared/constants/query-params';

beforeEach(resetPageQueries);

it('restores pagination and sorting and links to silence creation', () => {
  mount('?perPage=2&page=2&sort=name&sortDirection=desc');

  expect(tableNames()[0], 'The second page should start with the third descending name').toContain(
    'ServiceUnavailable',
  );
  expect(tableNames()[1], 'The second page should retain descending name order').toContain(
    'RepeatedRequestLatency',
  );
  expect(
    screen.getByRole('link', { name: 'Create silence' }).getAttribute('href'),
    'Create silence should link to the new management form',
  ).toBe('/monitoring/v2/management/silences/~new');
});

it('shows State and Firing alerts by default while hiding Starts and Ends', () => {
  mount();

  expect(
    screen.getByRole('columnheader', { name: 'State' }),
    'State should be visible by default',
  ).toBeDefined();
  expect(
    screen.getByRole('columnheader', { name: 'Firing alerts' }),
    'Firing alerts should be visible by default',
  ).toBeDefined();

  for (const name of ['Status', 'Starts', 'Ends']) {
    expect(
      screen.queryByRole('columnheader', { name }),
      `${name} should not be a default column`,
    ).toBeNull();
  }
});

it.each(['', '?sort=firingAlerts&sortDirection=desc'])(
  'sorts combined firing-alert counts descending without rematching: %s',
  (search) => {
    mount(search);

    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    const firingCell = (row: HTMLElement) => row.querySelector('[data-label="Firing alerts"]')!;

    expect(
      tableNames()[0],
      'The silence with the most firing alerts should appear first',
    ).toContain('RepeatedRequestLatency');
    expect(
      firingCell(rows[0]).textContent,
      'The table should count the three instances matched by the pod regex',
    ).toBe('3');
    expect(
      firingCell(rows[1]).textContent,
      'The pending silence should show its two matching firing instances',
    ).toBe('2');
    expect(
      firingCell(rows[rows.length - 1]).textContent,
      'Silences with no firing alerts should show a dash',
    ).toBe('-');
    expect(
      screen.getByRole('columnheader', { name: 'Firing alerts' }).getAttribute('aria-sort'),
      'The default firing-alert sort should be announced as descending',
    ).toBe('descending');

    fireEvent.click(screen.getByRole('button', { name: 'Firing alerts' }));

    expect(tableNames()[0], 'Ascending counts should place zero-alert silences first').toContain(
      'WorkloadPaymentServiceRequestQueueAgeAboveThreshold',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Firing alerts' }));

    expect(
      tableNames()[0],
      'Toggling back should restore descending firing-alert counts',
    ).toContain('RepeatedRequestLatency');
  },
);

it('restores visible columns, navigates to editing through React Router, and keeps expiration disabled', () => {
  mount('?columns=%5B%22name%22%2C%22state%22%5D');

  expect(
    screen.queryByRole('columnheader', { name: 'Matchers' }),
    'URL column preferences should hide matchers',
  ).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Actions for ServiceUnavailable' }));

  const editItem = screen.getByRole('menuitem', { name: 'Edit silence' });
  const editPath = '/monitoring/v2/management/silences/seed-ServiceUnavailable/edit';
  expect(
    editItem.getAttribute('href'),
    'The edit action should link to the selected silence form',
  ).toBe(editPath);
  expect(
    screen.getByRole('menuitem', { name: 'Expire silence' }).getAttribute('aria-disabled'),
    'The individual expire action should remain disabled until implemented',
  ).toBe('true');

  fireEvent.click(editItem);

  expect(
    screen.getByTestId('query').getAttribute('data-pathname'),
    'Clicking Edit silence should update the router location without a page reload',
  ).toBe(editPath);
});

it('does not offer editing for a silence without an ID', async () => {
  const silence = silenceById('seed-ServiceUnavailable');
  query.data = [{ ...silence, id: undefined }];
  mount();

  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Actions for ServiceUnavailable' })),
  );

  const menu = within(screen.getByRole('menu'));
  expect(
    menu.queryByRole('menuitem', { name: 'Edit silence' }),
    'Silences without IDs should not show an edit action',
  ).toBeNull();
});

it('explains why an expired silence without an ID has no actions and keeps its menu closed', async () => {
  mount('?state=expired');

  const toggle = screen.getByRole('button', { name: 'Actions for ExpiredWithoutID' });
  fireEvent.mouseEnter(toggle);
  expect(
    (await screen.findByRole('tooltip')).textContent,
    'The tooltip should explain why the silence has no actions',
  ).toBe('No available actions');

  await act(async () => fireEvent.click(toggle));
  expect(screen.queryByRole('menu'), 'Clicking the toggle must not open an empty menu').toBeNull();
});

it('preserves refresh and filters when sorting and removes redundant default sort parameters', () => {
  mount('?state=active&refreshInterval=30000&perPage=2&page=2');

  fireEvent.click(screen.getByRole('button', { name: 'Firing alerts' }));

  expect(
    currentParams().get('sort'),
    'Changing sort should set the selected column in the URL',
  ).toBe('firingAlerts');
  expect(
    currentParams().get('sortDirection'),
    'Clicking the default descending sort should switch to ascending',
  ).toBe('asc');
  expect(currentParams().get('page'), 'Changing sort should reset pagination').toBe('1');
  expect(
    currentParams().get(QueryParams.State),
    'Changing sort should preserve the state filter',
  ).toBe('active');
  expect(
    currentParams().get('refreshInterval'),
    'Changing sort should preserve the refresh interval',
  ).toBe('30000');
  expect(tableNames()[0], 'Ascending counts should place the unmatched silence first').toContain(
    'WorkloadPaymentServiceRequestQueueAgeAboveThreshold',
  );

  fireEvent.click(screen.getByRole('button', { name: 'Firing alerts' }));

  expect(
    currentParams().has('sort'),
    'Restoring the default sort should remove the redundant column parameter',
  ).toBe(false);
  expect(
    currentParams().has('sortDirection'),
    'Restoring the default sort should remove the redundant direction parameter',
  ).toBe(false);
  expect(
    tableNames()[0],
    'Restoring default sort should place the highest active firing-alert count first',
  ).toContain('RepeatedRequestLatency');
});

it.each([
  '?sort=unknown&sortDirection=sideways',
  '?columns=["name","state","firingAlerts"]&sort=endsAt',
])('falls back to the default sort for invalid or hidden columns: %s', (search) => {
  mount(search);

  expect(
    tableNames()[0],
    'Invalid or hidden sort columns should fall back to the default ordering',
  ).toContain('RepeatedRequestLatency');
  expect(
    screen.getByRole('columnheader', { name: 'Firing alerts' }).getAttribute('aria-sort'),
    'The fallback firing-alert sort should be announced as descending',
  ).toBe('descending');
});

it.each(['?columns=["name"]', '?columns=["name"]&sort=firingAlerts&sortDirection=desc'])(
  'sorts by name when the default firing-alert column is hidden: %s',
  (search) => {
    mount(search);

    expect(tableNames()[0], 'The fallback should sort names descending').toContain(
      'WorkloadPaymentServiceRequestQueueAgeAboveThreshold',
    );
    expect(
      screen.getByRole('columnheader', { name: 'Silence name' }).getAttribute('aria-sort'),
      'The fallback sort should be announced on the visible name column',
    ).toBe('descending');
  },
);

it('keeps reordered headers, body cells, and sorting aligned without pinning a moved name column', () => {
  mount('?columns=["createdBy","name","state"]');

  expect(
    screen.getAllByRole('columnheader').map((header) => header.textContent),
    'Reordered headers should match the configured column order',
  ).toEqual(['', 'Created by', 'Silence name', 'State', 'Actions']);

  const row = within(screen.getByRole('table')).getAllByRole('row')[1];
  const cells = within(row).getAllByRole('cell');

  expect(
    cells[1].textContent,
    'Created-by cells should align with the first configured column',
  ).toBe('mock-user');
  expect(cells[2].textContent, 'Name cells should align with the moved name header').toContain(
    'WorkloadPaymentServiceRequestQueueAgeAboveThreshold',
  );
  expect(cells[3].textContent, 'State cells should align with the state header').toBe('active');
  expect(
    cells[2].classList.contains('pf-v6-c-table__sticky-cell'),
    'A moved name cell should not remain pinned',
  ).toBe(false);
  expect(
    screen
      .getByRole('columnheader', { name: 'Silence name' })
      .classList.contains('pf-v6-c-table__sticky-cell'),
    'A moved name header should not remain pinned',
  ).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'State' }));

  expect(currentParams().get('sort'), 'The reordered state header should still sort by state').toBe(
    'state',
  );
  expect(
    screen.getByRole('columnheader', { name: 'State' }).getAttribute('aria-sort'),
    'The state header should announce ascending order after sorting',
  ).toBe('ascending');
  expect(
    tableNames()[5],
    'Ascending state order should place pending after active silences',
  ).toContain('pending');
});

it('saves column visibility, keeps the name required, and resets sorting when hiding its column', () => {
  mount('?sort=createdBy&sortDirection=desc&state=active&refreshInterval=30000');

  fireEvent.click(screen.getByRole('button', { name: 'Manage columns' }));
  const dialog = within(screen.getByRole('dialog'));
  const name = dialog.getByRole('checkbox', { name: 'Silence name' }) as HTMLInputElement;

  expect(name.disabled, 'The required name column should not be hideable').toBe(true);
  expect(name.checked, 'The required name column should always be selected').toBe(true);

  for (const label of ['Starts', 'Ends']) {
    const checkbox = dialog.getByRole('checkbox', { name: label }) as HTMLInputElement;
    expect(checkbox.checked, `${label} should be hidden by default in column preferences`).toBe(
      false,
    );

    fireEvent.click(checkbox);
  }

  fireEvent.click(dialog.getByRole('checkbox', { name: 'Created by' }));
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Matchers' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

  expect(
    screen.queryByRole('dialog'),
    'Saving columns should close the preferences dialog',
  ).toBeNull();
  expect(
    screen.queryByRole('columnheader', { name: 'Created by' }),
    'Saving should hide the deselected created-by column',
  ).toBeNull();
  expect(
    screen.queryByRole('columnheader', { name: 'Matchers' }),
    'Saving should hide the deselected matchers column',
  ).toBeNull();
  expect(
    JSON.parse(currentParams().get('columns')!),
    'Saved column visibility should be encoded in the URL',
  ).toEqual(['name', 'firingAlerts', 'state', 'startsAt', 'endsAt']);
  expect(
    currentParams().has('sort'),
    'Hiding the sorted column should restore the default sort column',
  ).toBe(false);
  expect(
    currentParams().has('sortDirection'),
    'Hiding the sorted column should restore the default sort direction',
  ).toBe(false);
  expect(
    currentParams().get(QueryParams.State),
    'Saving columns should preserve state filters',
  ).toBe('active');
  expect(
    currentParams().get('refreshInterval'),
    'Saving columns should preserve the refresh interval',
  ).toBe('30000');
});

it('provides a focusable scroll region and matching sticky name and selection cells', () => {
  const { name } = toManagedSilence(silenceById('seed-QueueAge'));

  mount();

  const region = screen.getByRole('region', { name: 'Silences table scroll area' });
  expect(region.tabIndex, 'The table scroll region should be keyboard focusable').toBe(0);

  const table = within(region).getByRole('table');
  expect(
    table.classList.contains('pf-m-grid-md'),
    'The table should retain its horizontally scrollable layout',
  ).toBe(false);

  const nameHeader = screen.getByRole('columnheader', { name: 'Silence name' });
  const nameCell = screen.getByText(name).closest('td')!;
  for (const cell of [nameHeader, nameCell]) {
    expect(
      cell.classList.contains('pf-v6-c-table__sticky-cell'),
      'The first name header and body cell should both be sticky',
    ).toBe(true);
    expect(
      cell.classList.contains('pf-m-nowrap'),
      'Long silence names should not wrap in sticky cells',
    ).toBe(true);
    expect(
      cell.style.getPropertyValue('--pf-v6-c-table__sticky-cell--InsetInlineStart'),
      'Sticky name cells should leave space for the selection column',
    ).toBe('2rem');
  }

  const selectionHeader = screen
    .getByRole('checkbox', { name: 'Select all silences on this page' })
    .closest('th')!;
  const selectionCell = screen.getByRole('checkbox', { name: `Select ${name}` }).closest('td')!;
  for (const cell of [selectionHeader, selectionCell]) {
    expect(
      cell.classList.contains('pf-v6-c-table__sticky-cell'),
      'Selection header and body cells should both be sticky',
    ).toBe(true);
    expect(
      cell.style.getPropertyValue('--pf-v6-c-table__sticky-cell--InsetInlineStart'),
      'Selection cells should be pinned to the start of the table',
    ).toBe('0');
  }
});
