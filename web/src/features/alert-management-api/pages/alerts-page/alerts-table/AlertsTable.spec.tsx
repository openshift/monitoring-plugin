/** @vitest-environment jsdom */

import { AlertSeverity, AlertStates } from '@openshift-console/dynamic-plugin-sdk';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import type { ComponentPropsWithRef } from 'react';
import { MemoryRouter } from 'react-router';

import { AlertsTable } from '@/features/alert-management-api/pages/alerts-page/alerts-table/AlertsTable';
import type { AlertsTableRef } from '@/features/alert-management-api/pages/alerts-page/alerts-table/AlertsTable';
import {
  alertColumns,
  defaultAlertColumns,
} from '@/features/alert-management-api/pages/alerts-page/utils/alert-columns';
import {
  AlertGroupBy,
  groupAlerts,
} from '@/features/alert-management-api/pages/alerts-page/utils/group-alerts';
import { aggregateAlerts, toManagedAlert } from '@/features/alert-management-api/utils/alerts';
import { defaultAlertSort } from '@/features/alert-management-api/utils/sort-alerts';
import { DataTestIDs } from '@/shared/constants/data-test';
import { createSdkAlerts } from '@/shared/test-utils/alert/fixtures/alerts';
import { minutesOffset } from '@/shared/test-utils/fixture-time';

vi.mock('@/shared/hooks/agentic-runs/useAgenticRunCheck', () => ({
  useAgenticRunCheck: () => ({
    agenticRuns: [],
    hasAgenticRun: false,
    prefetch: vi.fn(),
    isFetching: false,
  }),
}));

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@openshift-console/dynamic-plugin-sdk/lib/api/common-types')),
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  ResourceIcon: ({ kind }: { kind: string }) => (
    <span data-testid={DataTestIDs.AlertResourceIcon}>{kind}</span>
  ),
  Timestamp: () => null,
  ActionServiceProvider: ({ children }) => children({ actions: [], loaded: true }),
  useAccessReview: () => [true, false],
  useActiveNamespace: () => ['#ALL_NS#', vi.fn()],
}));

vi.mock('@/shared/hooks/useMonitoring', () => ({
  useMonitoring: () => ({
    useAlertsTenancy: false,
    accessCheckLoading: false,
  }),
}));

const testAlerts = createSdkAlerts().map(toManagedAlert);

const table = ({
  aggregatedAlerts = aggregateAlerts(testAlerts),
  pageGroups = groupAlerts(testAlerts, AlertGroupBy.Scope, true, defaultAlertSort),
  ...props
}: Partial<ComponentPropsWithRef<typeof AlertsTable>> = {}) => (
  <MemoryRouter>
    <AlertsTable
      aggregatedAlerts={aggregatedAlerts}
      pageGroups={pageGroups}
      groupBy={AlertGroupBy.Scope}
      isAggregated
      sort={defaultAlertSort}
      onSort={vi.fn()}
      {...props}
    />
  </MemoryRouter>
);

it.each([true, false])(
  'aligns reordered group and alert cells with aggregation %s',
  (isAggregated) => {
    const onSort = vi.fn();
    render(
      table({
        isAggregated,
        pageGroups: groupAlerts(testAlerts, AlertGroupBy.Scope, isAggregated, defaultAlertSort),
        columns: ['source', 'total', 'severity', 'name'],
        onSort,
      }),
    );
    const headers = screen.getAllByRole('columnheader');
    expect(headers.slice(1, -1).map((header) => header.textContent)).toEqual(
      isAggregated
        ? ['Source', 'Total', 'Severity', 'Alert name']
        : ['Source', 'Severity', 'Alert name'],
    );
    expect(
      screen
        .getByRole('columnheader', { name: 'Alert name' })
        .classList.contains('pf-v6-c-table__sticky-cell'),
    ).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(onSort).toHaveBeenCalledWith({ column: 'source', direction: 'asc' });
    const summary = screen.getByText(/^Alert scope: Namespace \(/).closest('tr')!;
    const cells = within(summary).getAllByRole('cell');
    expect(cells[1].textContent).toBe('');
    expect(cells[isAggregated ? 4 : 3].textContent).toContain('Alert scope: Namespace');
    fireEvent.click(within(summary).getByRole('button'));
    if (isAggregated) {
      const aggregateRow = screen.getByText('HighRequestLatency').closest('tr')!;
      fireEvent.click(within(aggregateRow).getByRole('button', { name: 'Details' }));
    }
    for (const row of screen.getAllByRole('row').slice(1)) {
      expect(within(row).getAllByRole('cell')).toHaveLength(headers.length);
    }
  },
);

it('expands an ungrouped aggregate into its individual rows', () => {
  const alertName = 'HighRequestLatency';
  const latencyAlerts = testAlerts.filter(({ labels }) => labels.alertname === alertName);
  render(
    table({
      aggregatedAlerts: aggregateAlerts(latencyAlerts),
      pageGroups: [],
      groupBy: AlertGroupBy.None,
    }),
  );

  expect(
    screen.getByRole('region', { name: 'Alerts table scroll area' }),
    'The alerts table should be contained in a labeled scroll region',
  ).toBeDefined();
  for (const column of ['Severity', 'Alert scope', 'Affected component', 'Source']) {
    expect(
      screen.getByRole('button', { name: `More about ${column}` }),
      `The ${column} column should provide additional information`,
    ).toBeDefined();
  }
  const header = screen.getByRole('columnheader', { name: 'Alert name' });
  expect(
    header.classList.contains('pf-v6-c-table__sticky-cell'),
    'The alert name header should remain sticky while scrolling',
  ).toBe(true);
  expect(
    header.classList.contains('pf-m-fit-content'),
    'The alert name header should have enough width for its content',
  ).toBe(false);
  expect(
    screen
      .getByRole('columnheader', { name: 'Affected component' })
      .classList.contains('pf-m-fit-content'),
    'The affected component header should have enough width for its content',
  ).toBe(false);
  expect(
    header.style.getPropertyValue('--pf-v6-c-table__sticky-cell--InsetInlineStart'),
    'The alert name header should be offset past the expand control',
  ).toBe('3rem');
  expect(
    screen.getAllByText(alertName),
    'The alert name should appear once when the aggregate is collapsed',
  ).toHaveLength(1);
  expect(
    screen.getAllByTestId(DataTestIDs.AlertResourceIcon).map((icon) => icon.textContent),
    'Each rendered alert row should show its alert resource icon',
  ).toEqual(['Alert']);

  const aggregateRow = screen.getByText(alertName).closest('tr')!;
  expect(
    within(aggregateRow).getByRole('cell', { name: 'User' }),
    'The HighRequestLatency aggregate row should show its source',
  ).toBeDefined();
  expect(
    within(aggregateRow).getByRole('cell', { name: /Firing/ }),
    'The HighRequestLatency aggregate row should show its firing state',
  ).toBeDefined();
  const expandButton = screen.getByRole('button', { name: 'Details' });
  expect(
    expandButton.id.startsWith(DataTestIDs.AlertManagementAPI.ExpandRowPrefix),
    'The aggregate details button should use the alert row expand ID prefix',
  ).toBe(true);
  expect(
    expandButton.getAttribute('aria-expanded'),
    'Aggregate details should be collapsed before the button is clicked',
  ).toBe('false');
  fireEvent.click(expandButton);
  expect(
    expandButton.getAttribute('aria-expanded'),
    'Clicking the details button should expand the aggregate',
  ).toBe('true');
  expect(
    screen.getAllByText(alertName),
    'The alert name should appear in the aggregate row and each of its alert rows',
  ).toHaveLength(3);
  screen.getAllByText(alertName).forEach((name) => {
    expect(
      name.closest('td')?.classList.contains('pf-v6-c-table__sticky-cell'),
      'Each expanded alert name cell should remain sticky',
    ).toBe(true);
  });
  expect(
    screen.getAllByTestId(DataTestIDs.AlertResourceIcon).map((icon) => icon.textContent),
    'Each expanded alert row should show its alert resource icon',
  ).toEqual(['Alert', 'Alert', 'Alert']);
  const expandedRows = within(aggregateRow.closest('tbody')!).getAllByRole('row');
  expect(
    expandedRows,
    'The expanded HighRequestLatency aggregate should show its two alert rows',
  ).toHaveLength(3);
  expandedRows.forEach((row) => {
    expect(
      within(row).getByRole('cell', { name: 'User' }),
      'Each row in the expanded HighRequestLatency aggregate should show its source',
    ).toBeDefined();
    expect(
      within(row).getByRole('cell', { name: /Firing/ }),
      'Each row in the expanded HighRequestLatency aggregate should show its firing state',
    ).toBeDefined();
  });
});

it('shows ordered state counts for aggregates and single counts for their alert rows', () => {
  const serviceAlert = testAlerts.find(({ labels }) => labels.alertname === 'ServiceUnavailable')!;
  const alerts = [
    AlertStates.Silenced,
    AlertStates.Firing,
    AlertStates.Pending,
    AlertStates.Firing,
  ].map((state, index) => ({
    ...serviceAlert,
    activeAt: minutesOffset(index - 4),
    state,
  }));
  render(
    table({
      aggregatedAlerts: aggregateAlerts(alerts),
      pageGroups: [],
      groupBy: AlertGroupBy.None,
    }),
  );
  const stateCell = screen.getByRole('cell', { name: /2 Firing/ });
  expect(stateCell.textContent).toBe(' 2 Firing 1 Pending 1 Silenced');
  expect(within(stateCell).queryByText(/Enabled|Disabled|Unknown/)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  const alertRows = screen.getAllByRole('row').slice(2);
  expect(alertRows).toHaveLength(4);
  for (const [index, label] of ['Silenced', 'Firing', 'Pending', 'Firing'].entries()) {
    expect(within(alertRows[index]).getByText(`1 ${label}`)).toBeDefined();
  }
});

it.each([AlertStates.Firing, AlertStates.Pending, AlertStates.Silenced])(
  'shows a count of one for an unaggregated %s alert',
  (state) => {
    const serviceAlert = testAlerts.find(
      ({ labels }) => labels.alertname === 'ServiceUnavailable',
    )!;
    render(
      table({
        aggregatedAlerts: aggregateAlerts([{ ...serviceAlert, state }]),
        isAggregated: false,
        pageGroups: [],
        groupBy: AlertGroupBy.None,
      }),
    );
    expect(screen.getByRole('cell', { name: new RegExp(`1 ${state}`, 'i') })).toBeDefined();
  },
);

it('derives group counts from rows in aligned sibling bodies with optional columns', () => {
  const namespaceAlerts = testAlerts.filter(({ alertScope }) => alertScope === 'Namespace');
  const clusterAlerts = testAlerts.filter(({ alertScope }) => alertScope === 'Cluster');
  const namespaceAggregates = aggregateAlerts(namespaceAlerts);
  const severityCounts = [
    AlertSeverity.Critical,
    AlertSeverity.Warning,
    AlertSeverity.Info,
    AlertSeverity.None,
  ]
    .map((severity) => namespaceAggregates.filter((row) => row.severity === severity).length)
    .filter((count) => count > 0)
    .map(String);
  const summaryLabel = (scope: string, count: number) =>
    `Alert scope: ${scope} (${count} ${count === 1 ? 'alert' : 'alerts'})`;
  const namespaceSummary = summaryLabel('Namespace', namespaceAlerts.length);

  const { container } = render(table({ columns: alertColumns.map(({ key }) => key) }));
  expect(
    container.querySelectorAll('table > tbody'),
    'Grouped rows should render in two sibling table bodies',
  ).toHaveLength(2);
  expect(
    container.querySelector('tbody tbody'),
    'Grouped table bodies should not be nested',
  ).toBeNull();
  const summary = screen.getByText(namespaceSummary).closest('tr')!;
  const cells = within(summary).getAllByRole('cell');
  expect(
    cells[1].classList.contains('pf-v6-c-table__sticky-cell'),
    'The group summary label should remain sticky with the alert name column',
  ).toBe(true);
  expect(
    cells[1].getAttribute('colspan'),
    'The sticky summary label should occupy one cell',
  ).toBeNull();
  expect(
    cells[1].style.getPropertyValue('--pf-v6-c-table__sticky-cell--InsetInlineStart'),
    'The summary row should offset its sticky label past the expand column',
  ).toBe('3rem');
  expect(
    screen.getByRole('button', { name: `Toggle group: ${namespaceSummary}` }),
    'Each group summary should provide a control to expand or collapse it',
  ).toBeDefined();
  expect(
    within(cells[2])
      .getAllByText(/^\d+$/)
      .map((badge) => badge.textContent),
    'The group summary should show aggregate row counts in severity order',
  ).toEqual(severityCounts);
  expect(
    cells[3].textContent,
    'The group total should count individual alerts, including those in the same aggregate',
  ).toBe(String(namespaceAlerts.length));
  const headers = screen.getAllByRole('columnheader');
  const columnCount = headers.length;
  headers.forEach((header, index) => {
    expect(
      header.classList.contains('pf-m-fit-content'),
      'Only the expand and final detail columns should fit their content',
    ).toBe(index === 0 || index === columnCount - 1);
  });
  screen
    .getAllByRole('row')
    .slice(1)
    .forEach((row) => {
      expect(
        within(row)
          .getAllByRole('cell')
          .reduce((sum, cell) => sum + (cell as HTMLTableCellElement).colSpan, 0),
        'Every row should have cells spanning the same number of columns as the header',
      ).toBe(columnCount);
    });
  expect(
    screen.getByText(summaryLabel('Cluster', clusterAlerts.length)),
    'The cluster group summary should also be rendered',
  ).toBeDefined();
});

it('expands and collapses all groups through its ref', () => {
  const ref = createRef<AlertsTableRef>();
  render(table({ ref }));
  const groupToggles = screen.getAllByRole('button', { name: /^Toggle group:/ });
  expect(
    groupToggles.map((button) => button.getAttribute('aria-expanded')),
    'All groups should start collapsed',
  ).toEqual(['false', 'false']);

  act(() => ref.current?.expandAllGroups());
  expect(
    groupToggles.map((button) => button.getAttribute('aria-expanded')),
    'Expanding all groups should open every group',
  ).toEqual(['true', 'true']);

  act(() => ref.current?.collapseAllGroups());
  expect(
    groupToggles.map((button) => button.getAttribute('aria-expanded')),
    'Collapsing all groups should close every group',
  ).toEqual(['false', 'false']);
});

it('preserves aggregate expansion across group collapse and reordering', () => {
  const alertName = 'HighRequestLatency';
  const matchingAlerts = testAlerts.filter(({ labels }) => labels.alertname === alertName);
  const aggregatedAlerts = aggregateAlerts(testAlerts);
  const pageGroups = groupAlerts(testAlerts, AlertGroupBy.Scope, true, defaultAlertSort);
  const ref = createRef<AlertsTableRef>();
  const { rerender } = render(table({ aggregatedAlerts, pageGroups, ref }));
  act(() => ref.current?.expandAllGroups());
  const aggregateRow = screen.getByText(alertName).closest('tr')!;
  fireEvent.click(within(aggregateRow).getByRole('button', { name: 'Details' }));
  expect(
    screen.getAllByRole('link', { name: alertName }),
    'The expanded aggregate should show a link for each matching alert',
  ).toHaveLength(matchingAlerts.length);
  expect(
    screen.getAllByText('Since'),
    'The expanded aggregate should show a firing time for each alert',
  ).toHaveLength(matchingAlerts.length);
  const groupToggle = screen.getByRole('button', { name: /^Toggle group: Alert scope: Namespace/ });
  expect(
    groupToggle.getAttribute('aria-expanded'),
    'The group should remain expanded before it is collapsed',
  ).toBe('true');
  fireEvent.click(groupToggle);
  expect(
    groupToggle.getAttribute('aria-expanded'),
    'Clicking the group control should collapse the group',
  ).toBe('false');
  expect(
    screen.queryByRole('link', { name: alertName }),
    'Collapsing the group should hide its alert links',
  ).toBeNull();
  fireEvent.click(groupToggle);
  expect(
    screen.getAllByRole('link', { name: alertName }),
    'Reopening the group should preserve the aggregate expansion',
  ).toHaveLength(matchingAlerts.length);
  const summaryCells = within(groupToggle.closest('tr')!).getAllByRole('cell');
  const headers = screen.getAllByRole('columnheader');
  [summaryCells[0], headers[0]].forEach((cell) => {
    expect(
      cell.classList.contains('pf-m-fit-content'),
      'Group summary and leading header cells should fit their content',
    ).toBe(true);
  });
  rerender(
    table({
      pageGroups: [...pageGroups].reverse(),
      aggregatedAlerts: [...aggregatedAlerts].reverse(),
      ref,
    }),
  );
  expect(
    screen.getAllByRole('link', { name: alertName }),
    'Reordering groups should preserve the expanded aggregate',
  ).toHaveLength(matchingAlerts.length);
  expect(
    screen.queryByRole('link', { name: 'ServiceUnavailable' }),
    'Reordering groups should not expand another aggregate',
  ).toBeNull();
});

it('shows alert state descriptions on individual rows', () => {
  const alertName = 'ServiceUnavailable';
  const serviceAlert = testAlerts.find(({ labels }) => labels.alertname === alertName)!;
  render(
    table({
      aggregatedAlerts: groupAlerts(testAlerts, AlertGroupBy.None, false, defaultAlertSort)[0].rows,
      pageGroups: [],
      groupBy: AlertGroupBy.None,
      isAggregated: false,
    }),
  );

  expect(
    screen.getAllByText('Since'),
    'Each individual alert row should show its firing time',
  ).toHaveLength(testAlerts.length);
  const row = screen.getByText(alertName).closest('tr')!;
  expect(
    within(row).queryByRole('button', { name: 'Details' }),
    'Individual alert rows should not have aggregate detail controls',
  ).toBeNull();
  expect(
    within(row).getByRole('link', { name: alertName }).getAttribute('href'),
    'Individual alert names should link to their sidepanel selection',
  ).toContain(`alertRuleID=${serviceAlert.rule.id}&alertID=`);
  expect(row.cells, 'Each alert row should have one cell for every table column').toHaveLength(
    screen.getAllByRole('columnheader').length,
  );
  expect(
    screen
      .getByRole('columnheader', { name: 'Alert name' })
      .style.getPropertyValue('--pf-v6-c-table__sticky-cell--InsetInlineStart'),
    'The alert name header should have no offset when ungrouped',
  ).toBe('0');
  expect(
    screen.queryByRole('button', { name: 'Details' }),
    'Individual alert rows should not show aggregate detail controls',
  ).toBeNull();
  expect(
    screen.queryByRole('columnheader', { name: 'Total' }),
    'The total column should be hidden when alerts are not aggregated',
  ).toBeNull();
});

it('keeps the optional description column on a single line', () => {
  const alert = testAlerts.find(({ labels }) => labels.alertname === 'HighRequestLatency')!;
  render(
    table({
      aggregatedAlerts: aggregateAlerts([alert]),
      pageGroups: [],
      groupBy: AlertGroupBy.None,
      columns: [...defaultAlertColumns, 'description'],
    }),
  );

  const cell = screen.getByRole('cell', { name: alert.annotations.description });
  expect(
    cell.classList.contains('pf-m-wrap'),
    'The optional description cell should not wrap onto multiple lines',
  ).toBe(false);
});

it.each([AlertGroupBy.Severity, AlertGroupBy.Scope, AlertGroupBy.Component])(
  'groups individual rows by %s without aggregate controls',
  (groupBy) => {
    const pageGroups = groupAlerts(testAlerts, groupBy, false, defaultAlertSort);
    const ref = createRef<AlertsTableRef>();
    const onSort = vi.fn();
    const { container } = render(
      table({
        groupBy,
        isAggregated: false,
        aggregatedAlerts: pageGroups.flatMap((group) => group.rows),
        pageGroups,
        columns: ['name', 'severity'],
        ref,
        onSort,
      }),
    );
    act(() => ref.current?.expandAllGroups());
    expect(
      screen.queryByRole('columnheader', { name: 'Total' }),
      'The total column should be hidden for individual alert rows',
    ).toBeNull();
    const header = screen.getByRole('columnheader', { name: 'Alert name' });
    expect(
      header.style.getPropertyValue('--pf-v6-c-table__sticky-cell--InsetInlineStart'),
      'Grouped alert names should be offset past the group control',
    ).toBe('3rem');
    expect(
      screen.getByRole('columnheader', { name: /^Severity/ }).getAttribute('aria-sort'),
      'Sorting by severity should mark the severity header as ascending',
    ).toBe('ascending');
    fireEvent.click(screen.getByRole('button', { name: 'Alert name' }));
    expect(
      onSort,
      'Clicking the alert name header should request ascending name sorting',
    ).toHaveBeenCalledWith({ column: 'name', direction: 'asc' });
    const row = screen.getByText('ServiceUnavailable').closest('tr')!;
    expect(
      row.cells[0].textContent,
      'A collapsed individual alert row should leave the group-control cell empty',
    ).toBe('');
    expect(
      row.cells,
      'The individual alert row should contain all four visible columns',
    ).toHaveLength(4);
    expect(
      within(row).queryByRole('button', { name: 'Details' }),
      'Individual alerts should not have aggregate detail buttons',
    ).toBeNull();
    const ids = [...container.querySelectorAll('[id]')].map((element) => element.id);
    expect(new Set(ids).size, 'Every rendered control ID should be unique').toBe(ids.length);
  },
);
