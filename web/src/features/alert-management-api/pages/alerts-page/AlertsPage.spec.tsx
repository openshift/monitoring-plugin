/** @vitest-environment jsdom */

import { AlertVariant } from '@patternfly/react-core';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ReactNode, useEffect } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import { AlertManagementAlertsPage } from '@/features/alert-management-api/pages/alerts-page/AlertsPage';
import { getAlertDetailsSearch } from '@/features/alert-management-api/utils/urls';
import { DataTestIDs } from '@/shared/constants/data-test';
import { createPrometheusAlerts } from '@/shared/test-utils/alert/fixtures/alerts';
import { createMockAlertManagementBackend } from '@/shared/test-utils/alert/mock-alert-management-backend';
import { mockManagementQueries } from '@/shared/test-utils/alert/utils/mock-management-queries';
import {
  daysOffset,
  fixtureTimeIso,
  fixtureTimeMs,
  toDate,
} from '@/shared/test-utils/fixture-time';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

const fixtureNames = new Set(createPrometheusAlerts().map(({ labels }) => labels.alertname));
const isAlertName = (text: string) => fixtureNames.has(text);

vi.mock('@/shared/hooks/agentic-runs/useAgenticRunCheck', () => ({
  useAgenticRunCheck: () => ({
    agenticRuns: [],
    hasAgenticRun: false,
    prefetch: vi.fn(),
    isFetching: false,
  }),
}));

vi.mock('@/shared/components/query-browser/QueryBrowser', () => ({ QueryBrowser: () => null }));
vi.mock('@/shared/hooks/useMonitoring', () => ({
  useMonitoring: () => ({
    useAlertsTenancy: false,
    accessCheckLoading: false,
  }),
}));

const addToast = vi.hoisted(() => vi.fn());
let queries: ReturnType<typeof mockManagementQueries>;
beforeEach(() => {
  queries = mockManagementQueries(createMockAlertManagementBackend());
});

vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  useToast: () => ({ addToast }),
  useAccessReview: () => [true, false],
  useActiveNamespace: () => ['#ALL_NS#', vi.fn()],
  ActionServiceProvider: ({ children }) => children({ actions: [], loaded: true }),
  AlertSeverity: { Critical: 'critical', Warning: 'warning', Info: 'info', None: 'none' },
  AlertStates: { Firing: 'firing', Pending: 'pending', Silenced: 'silenced' },
  RuleStates: { Inactive: 'inactive' },
  SilenceStates: { Active: 'active', Pending: 'pending', Expired: 'expired' },
  DocumentTitle: () => null,
  Timestamp: () => null,
  ListPageHeader: ({ title, children }: { title: string; children?: ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {children}
    </header>
  ),
  ResourceIcon: ({ kind }: { kind: string }) => <span>{kind}</span>,
  ResourceLink: ({ name }: { name: string }) => <span>{name}</span>,
}));

vi.mock('@/shared/clients/alert-management-api/generated/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/clients/alert-management-api/generated/api')>()),
  useGetRules: () => queries.rules,
  useGetAlerts: () => queries.alerts,
}));
vi.mock('@/features/alert-management-api/hooks/useSilencesQuery', () => ({
  useSilencesQuery: () => queries.silences,
}));

const Query = () => {
  const { search } = useLocation();
  return <output data-testid={DataTestIDs.AlertManagementAPI.QueryOutput}>{search}</output>;
};

const queryParams = () =>
  new URLSearchParams(screen.getByTestId(DataTestIDs.AlertManagementAPI.QueryOutput).textContent);

const alertNames = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getByText(isAlertName).textContent);

const AlertsPage = () => (
  <QueryParamProvider adapter={ReactRouter7Adapter}>
    <AlertManagementAlertsPage />
  </QueryParamProvider>
);

let navigateHistory: ReturnType<typeof useNavigate>;

const HistoryControls = () => {
  const navigate = useNavigate();
  useEffect(() => {
    navigateHistory = navigate;
  }, [navigate]);
  return null;
};

it('replaces history when typing or clearing the alert-name search', () => {
  const path = '/monitoring/v2/alerts';
  render(
    <MemoryRouter
      initialEntries={[
        `${path}?name=Watchdog`,
        `${path}?aggregate=0&page=2&perPage=2&sort=name&sortDirection=desc&refreshInterval=30000`,
      ]}
    >
      <AlertsPage />
      <HistoryControls />
      <Query />
    </MemoryRouter>,
  );
  const search = screen.getByRole('textbox', { name: 'Search alert name' });

  for (const name of ['W', 'Work', 'Workload']) {
    fireEvent.change(search, { target: { value: name } });
    expect(queryParams().get('name')).toBe(name);
  }
  expect(
    screen.getAllByRole('link', { name: /^Workload/ }).map((link) => link.textContent),
  ).toEqual(['WorkloadUnavailable', 'WorkloadStorageLatency']);
  expect(queryParams().get('page')).toBe('1');
  expect(queryParams().get('perPage')).toBe('2');
  expect(queryParams().get('sortDirection')).toBe('desc');
  expect(queryParams().get('refreshInterval')).toBe('30000');

  fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
  expect(queryParams().has('name')).toBe(false);
  expect((search as HTMLInputElement).value).toBe('');

  act(() => navigateHistory(-1));
  expect(queryParams().get('name')).toBe('Watchdog');
  expect((search as HTMLInputElement).value).toBe('Watchdog');

  act(() => navigateHistory(1));
  expect(queryParams().has('name')).toBe(false);
  expect((search as HTMLInputElement).value).toBe('');
});

it('still creates history entries for discrete alert-filter changes', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?severity=critical']}>
      <AlertsPage />
      <HistoryControls />
      <Query />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(queryParams().has('severity')).toBe(false);

  act(() => navigateHistory(-1));
  expect(queryParams().get('severity')).toBe('critical');
});

it('opens an individual alert while preserving the list and its query parameters', () => {
  const search =
    '?aggregate=0&severity=critical&severity=warning&page=2&perPage=2&refreshInterval=30s&tab=0';
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts' + search]}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );
  const table = screen.getByRole('grid');
  const link = within(table).getAllByRole('link', { name: isAlertName })[0];
  const instance = queries.alerts.data.data.alerts.find(
    ({ labels }) => labels.alertname === link.textContent,
  )!;
  fireEvent.click(link);

  const panel = screen.getByTestId(DataTestIDs.PageWithSidepanel.Panel);
  expect(within(panel).getByRole('heading', { name: instance.labels.alertname })).toBeDefined();
  expect(within(panel).getByRole('tab', { name: 'Details' })).toBeDefined();
  expect(within(panel).getByRole('tab', { name: 'Alert timeline' })).toBeDefined();
  expect(within(panel).getByText('Affected component')).toBeDefined();
  expect(screen.getByRole('grid')).toBe(table);
  const params = queryParams();
  expect(params.get('alertRuleID')).toBe(instance.alertRuleId);
  expect(params.get('alertID')).toHaveLength(16);
  for (const [key] of new URLSearchParams(search)) {
    expect(params.getAll(key)).toEqual(new URLSearchParams(search).getAll(key));
  }

  fireEvent.click(within(panel).getByRole('button', { name: 'Close panel' }));
  expect(screen.queryByRole('tab', { name: 'Details' })).toBeNull();
  expect(screen.getByRole('grid')).toBe(table);
  expect(queryParams().has('alertRuleID')).toBe(false);
  expect(queryParams().has('alertID')).toBe(false);
  expect(queryParams().has('tab')).toBe(false);
});

it.each([
  [false, false, false],
  [false, false, true],
  [false, true, false],
  [false, true, true],
  [true, false, false],
  [true, false, true],
  [true, true, false],
  [true, true, true],
])(
  'waits for all endpoints to settle (rules loading: %s, alerts loading: %s, silences loading: %s)',
  (rulesLoading, alertsLoading, silencesLoading) => {
    for (const [query, loading] of [
      [queries.rules, rulesLoading],
      [queries.alerts, alertsLoading],
      [queries.silences, silencesLoading],
    ] as const) {
      if (loading) {
        Object.assign(query, { data: undefined, isLoading: true });
      }
    }
    render(
      <MemoryRouter>
        <AlertsPage />
      </MemoryRouter>,
    );
    if (rulesLoading || alertsLoading || silencesLoading) {
      expect(screen.queryByRole('grid')).toBeNull();
    } else {
      expect(screen.getByRole('grid')).toBeDefined();
    }
  },
);

it('surfaces an alerts endpoint failure instead of rendering an empty alert list', () => {
  Object.assign(queries.alerts, {
    data: undefined,
    isError: true,
    error: new Error('Alerts forbidden'),
  });
  render(
    <MemoryRouter>
      <AlertsPage />
    </MemoryRouter>,
  );
  expect(screen.getByText('Alerts forbidden')).toBeDefined();
  expect(screen.queryByRole('grid')).toBeNull();
});

it('shows a warning and keeps the alert list when silences cannot be loaded', () => {
  Object.assign(queries.silences, { data: undefined, isError: true });
  render(
    <MemoryRouter>
      <AlertsPage />
    </MemoryRouter>,
  );
  expect(screen.getByText('Silences could not be loaded')).toBeDefined();
  expect(screen.getByRole('grid')).toBeDefined();
});

it('resolves direct links independently of list filters and supports history navigation', () => {
  const instance = queries.alerts.data.data.alerts[0];
  const search = getAlertDetailsSearch(
    '?name=Watchdog&aggregate=0',
    instance.alertRuleId,
    instance.labels,
  );
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts' + search]}>
      <AlertsPage />
      <HistoryControls />
      <Query />
    </MemoryRouter>,
  );
  const panel = screen.getByTestId(DataTestIDs.PageWithSidepanel.Panel);
  expect(within(panel).getByRole('heading', { name: instance.labels.alertname })).toBeDefined();
  expect(screen.getByRole('link', { name: 'Watchdog' })).toBeDefined();
  fireEvent.click(within(panel).getByRole('button', { name: 'Close panel' }));
  expect(screen.queryByRole('tab', { name: 'Details' })).toBeNull();
  expect(queryParams().get('name')).toBe('Watchdog');

  act(() => navigateHistory(-1));
  expect(
    within(screen.getByTestId(DataTestIDs.PageWithSidepanel.Panel)).getByRole('heading', {
      name: instance.labels.alertname,
    }),
  ).toBeDefined();
  act(() => navigateHistory(1));
  expect(screen.queryByRole('tab', { name: 'Details' })).toBeNull();
});

it('preserves aggregate expansion when opening and closing a child alert', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts']}>
      <AlertsPage />
    </MemoryRouter>,
  );
  const expand = within(screen.getByText('HighRequestLatency').closest('tr')).getByRole('button', {
    name: 'Details',
  });
  fireEvent.click(expand);
  const link = screen.getAllByRole('link', { name: 'HighRequestLatency' })[0];
  fireEvent.click(link);
  fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
  expect(expand.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getAllByRole('link', { name: 'HighRequestLatency' })[0]).toBe(link);
});

it.each(['alertRuleID=missing', 'alertID=missing', 'alertRuleID=missing&alertID=missing'])(
  'clears invalid selection %s and shows an alert-not-found warning toast',
  (selection) => {
    addToast.mockClear();
    render(
      <MemoryRouter
        initialEntries={['/monitoring/v2/alerts?refreshInterval=30s&tab=1&' + selection]}
      >
        <AlertsPage />
        <Query />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('tab', { name: 'Details' })).toBeNull();
    expect(addToast).toHaveBeenCalledExactlyOnceWith({
      title: 'Alert Not Found',
      variant: AlertVariant.warning,
      content: 'No alert found with specified rule ID and label set',
      dismissible: true,
    });
    expect(queryParams().has('alertRuleID')).toBe(false);
    expect(queryParams().has('alertID')).toBe(false);
    expect(queryParams().has('tab')).toBe(false);
    expect(queryParams().get('refreshInterval')).toBe('30s');
  },
);

it('sorts from each column header and saves column and direction in the URL', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?refreshInterval=30s']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  const defaultOrder = alertNames();
  const severityOrder = ['Critical', 'Warning', 'Info', 'None'];
  const severities = within(screen.getByRole('grid'))
    .getAllByText(/^(Critical|Warning|Info|None)$/)
    .map((cell) => cell.textContent.trim());
  expect(severities, 'Alerts should start in descending severity order').toEqual(
    [...severities].sort((a, b) => severityOrder.indexOf(a) - severityOrder.indexOf(b)),
  );
  const byName = [...defaultOrder].sort((a, b) => a.localeCompare(b));
  for (const heading of [
    'Alert name',
    'Severity',
    'Total',
    'State',
    'Alert scope',
    'Affected component',
    'Source',
  ]) {
    expect(
      screen.getByRole('button', { name: heading }),
      `${heading} should be sortable`,
    ).toBeDefined();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Alert name' }));
  expect(alertNames(), 'First name sort should order alerts ascending').toEqual(byName);
  fireEvent.click(screen.getByRole('button', { name: 'Alert name' }));
  expect(alertNames(), 'Second name sort should order alerts descending').toEqual(
    [...byName].reverse(),
  );
  expect(
    screen.getByRole('columnheader', { name: 'Alert name' }).getAttribute('aria-sort'),
    'Descending name sort should be exposed to assistive technology',
  ).toBe('descending');
  const params = queryParams();
  expect(params.get('sort'), 'The URL should retain the selected sort column').toBe('name');
  expect(params.get('sortDirection'), 'The URL should record descending sort direction').toBe(
    'desc',
  );
  expect(
    params.get('refreshInterval'),
    'Sorting should preserve the refresh interval URL parameter',
  ).toBe('30s');
  fireEvent.click(screen.getByRole('button', { name: 'Severity' }));
  expect(alertNames(), 'Selecting another sortable column should sort by severity').toEqual(
    defaultOrder,
  );
  expect(
    queryParams().has('sort'),
    'The URL should clear sorting when severity uses its default order',
  ).toBe(false);
});

it.each(['Manage columns', 'Export as CSV'])('shows the %s tooltip', async (label) => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts']}>
      <AlertsPage />
    </MemoryRouter>,
  );

  fireEvent.mouseEnter(screen.getByRole('button', { name: label }));
  expect((await screen.findByRole('tooltip')).textContent).toBe(label);
});

it('manages optional table columns while keeping alert name and severity visible', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts']}>
      <AlertsPage />
    </MemoryRouter>,
  );

  expect(
    screen.getByRole('button', { name: 'Export as CSV' }),
    'CSV export should be available',
  ).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Manage columns' }));
  expect(
    screen.getByRole('heading', { name: 'Manage columns' }),
    'The column manager should open',
  ).toBeDefined();
  expect(
    (screen.getByTestId('column-check-name') as HTMLInputElement).disabled,
    'Alert name should remain a required column',
  ).toBe(true);
  expect(
    (screen.getByTestId('column-check-severity') as HTMLInputElement).disabled,
    'Severity should remain a required column',
  ).toBe(true);
  fireEvent.click(screen.getByTestId('column-check-source'));
  fireEvent.click(screen.getByTestId('column-check-description'));
  fireEvent.click(screen.getByTestId('column-check-namespace'));
  fireEvent.click(screen.getByTestId('column-check-resource'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  expect(
    screen.getByRole('columnheader', { name: 'Alert name' }),
    'Alert name should remain visible',
  ).toBeDefined();
  expect(
    screen.getByRole('columnheader', { name: 'Severity' }),
    'Severity should remain visible',
  ).toBeDefined();
  expect(
    screen.getByRole('columnheader', { name: 'Description (in alert)' }),
    'The selected description column should be visible',
  ).toBeDefined();
  expect(screen.getByRole('columnheader', { name: 'Namespace (in alert)' })).toBeDefined();
  expect(screen.getByRole('columnheader', { name: 'Resource (in alert)' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Namespace (in alert)' }));
  expect(
    screen.getByRole('columnheader', { name: 'Namespace (in alert)' }).getAttribute('aria-sort'),
  ).toBe('ascending');
  expect(
    screen.queryByRole('columnheader', { name: 'Source' }),
    'The deselected source column should be hidden',
  ).toBeNull();
});

it('restores aggregation from the URL and removes the parameter when re-enabled', () => {
  const { unmount } = render(
    <MemoryRouter
      initialEntries={[
        '/monitoring/v2/alerts?page=2&perPage=2&refreshInterval=30s&sort=total&sortDirection=desc',
      ]}
    >
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  const aggregationSwitch = screen.getByRole('switch', { name: 'Aggregate identical alerts' });
  expect((aggregationSwitch as HTMLInputElement).checked).toBe(true);
  fireEvent.click(aggregationSwitch);
  expect((aggregationSwitch as HTMLInputElement).checked).toBe(false);
  expect(queryParams().get('aggregate')).toBe('0');
  expect(queryParams().get('page')).toBe('1');
  expect(queryParams().get('refreshInterval')).toBe('30s');
  expect(queryParams().has('sort')).toBe(false);
  expect(queryParams().has('sortDirection')).toBe(false);
  const search = screen.getByTestId(DataTestIDs.AlertManagementAPI.QueryOutput).textContent;

  unmount();
  render(
    <MemoryRouter initialEntries={[`/monitoring/v2/alerts${search}`]}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  const restoredSwitch = screen.getByRole('switch', { name: 'Aggregate identical alerts' });
  expect((restoredSwitch as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole('columnheader', { name: 'Total' })).toBeNull();
  expect(alertNames()).toHaveLength(2);
  fireEvent.click(restoredSwitch);
  expect((restoredSwitch as HTMLInputElement).checked).toBe(true);
  expect(queryParams().has('aggregate')).toBe(false);
  expect(screen.getByRole('columnheader', { name: 'Total' })).toBeDefined();
});

it('restores ordered columns from shared links and browser history', () => {
  const columns = ['severity', 'total', 'source', 'name'];
  const columnsParam = encodeURIComponent(JSON.stringify(columns));
  const History = () => {
    const navigate = useNavigate();
    return <button onClick={() => navigate(-1)}>Back</button>;
  };
  render(
    <MemoryRouter initialEntries={[`/monitoring/v2/alerts?name=Workload&columns=${columnsParam}`]}>
      <AlertsPage />
      <Query />
      <History />
    </MemoryRouter>,
  );
  const headers = () =>
    screen
      .getAllByRole('columnheader')
      .slice(1, -1)
      .map((header) => header.textContent);
  expect(headers()).toEqual(['Severity', 'Total', 'Source', 'Alert name']);
  fireEvent.click(screen.getByRole('switch', { name: 'Aggregate identical alerts' }));
  expect(JSON.parse(queryParams().get('columns')!)).toEqual(columns);
  expect(screen.queryByRole('columnheader', { name: 'Total' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Manage columns' }));
  fireEvent.click(screen.getByTestId('column-check-source'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(JSON.parse(queryParams().get('columns')!)).toEqual(['severity', 'total', 'name']);
  expect(queryParams().get('name')).toBe('Workload');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('columnheader', { name: 'Source' })).toBeDefined();
  fireEvent.click(screen.getByRole('switch', { name: 'Aggregate identical alerts' }));
  expect(headers()).toEqual(['Severity', 'Total', 'Source', 'Alert name']);
});

it('cancels column changes and resets sorting when the sorted column is hidden', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?sort=source&sortDirection=desc']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Manage columns' }));
  fireEvent.click(screen.getByTestId('column-check-source'));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(queryParams().has('columns')).toBe(false);
  expect(queryParams().get('sort')).toBe('source');
  fireEvent.click(screen.getByRole('button', { name: 'Manage columns' }));
  fireEvent.click(screen.getByTestId('column-check-source'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(queryParams().has('sort')).toBe(false);
  expect(queryParams().has('sortDirection')).toBe(false);
});

it('displays selected filter chips and clears them individually', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Filter critical alerts' }));
  expect(
    within(screen.getByRole('list', { name: 'Severity' })).getByText('Critical'),
    'The selected severity should appear in its filter chip',
  ).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Remove filter' }));
  expect(
    screen.queryByRole('list', { name: 'Severity' }),
    'Removing the chip should clear the severity filter display',
  ).toBeNull();
  expect(
    queryParams().has('severity'),
    'Removing the chip should clear the severity URL parameter',
  ).toBe(false);
});

it('uses the translated source label in filter chips without changing its value', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?source=user']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  expect(within(screen.getByRole('list', { name: 'Source' })).getByText('User')).toBeDefined();
  expect(queryParams().get('source')).toBe('user');
});

it('resets pagination when filters change without dropping other URL state', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?page=2&perPage=2&refreshInterval=30s']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  expect(alertNames(), 'The initial second page should show its two alerts').toEqual([
    'ServiceUnavailable',
    'WorkloadErrorRate',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Filter critical alerts' }));

  expect(
    alertNames(),
    'Applying the filter should reset pagination and show matching alerts',
  ).toEqual(['WorkloadStorageLatency', 'RepeatedRequestLatency']);
  expect(
    Object.fromEntries(queryParams()),
    'Filtering should reset page while preserving other URL state',
  ).toEqual({
    page: '1',
    perPage: '2',
    refreshInterval: '30s',
    severity: 'critical',
  });
});

it('clears selected filters and firing-time query state', () => {
  const filters = new URLSearchParams({
    severity: 'critical',
    name: 'HighRequestLatency',
    timeRange: '3600000',
    endTime: String(fixtureTimeMs),
  });
  render(
    <MemoryRouter initialEntries={[`/monitoring/v2/alerts?${filters}`]}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

  expect(
    queryParams().has('severity'),
    'Clearing filters should remove the severity URL parameter',
  ).toBe(false);
  expect(queryParams().has('name'), 'Clearing filters should remove the name URL parameter').toBe(
    false,
  );
  expect(
    queryParams().has('timeRange'),
    'Clearing filters should remove the firing-time range',
  ).toBe(false);
  expect(queryParams().has('endTime'), 'Clearing filters should remove the firing-time end').toBe(
    false,
  );
});

it.each([
  ['severity', 'Severity', 'Severity: Critical (2 alerts)'],
  ['scope', 'Alert scope', 'Alert scope: Namespace (9 alerts)'],
  ['component', 'Component', 'Component: Storage (2 alerts)'],
])(
  'restores %s grouping from the URL with groups closed and aggregates collapsed',
  (value, label, summary) => {
    render(
      <MemoryRouter initialEntries={[`/monitoring/v2/alerts?groupBy=${value}&name=Latency`]}>
        <AlertsPage />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole('button', { name: 'Group by' }).textContent,
      'The grouping should be restored from the URL',
    ).toContain(label);
    const groupRow = screen.getByRole('cell', { name: summary }).closest('tr')!;
    expect(
      within(groupRow).getByRole('button').getAttribute('aria-expanded'),
      'Restored groups should start collapsed',
    ).toBe('false');
    expect(
      screen.queryByText(isAlertName),
      'Restored collapsed groups should hide alert rows',
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all groups on this page' }));
    expect(
      screen.getAllByText(isAlertName),
      'Expanding restored groups should reveal all latency aggregates',
    ).toHaveLength(4);
    expect(
      screen.queryByRole('link', { name: isAlertName }),
      'Expanded aggregate rows should remain collapsed individually',
    ).toBeNull();
  },
);

it('falls back to a flat table for an invalid URL grouping', () => {
  render(
    <MemoryRouter
      initialEntries={['/monitoring/v2/alerts?groupBy=invalid&sort=name&sortDirection=desc']}
    >
      <AlertsPage />
    </MemoryRouter>,
  );

  expect(
    screen.getByRole('button', { name: 'Group by' }).textContent,
    'An invalid groupBy value should fall back to no grouping',
  ).toContain('None');
  const names = alertNames();
  expect(names, 'The fallback should render individual aggregates').not.toHaveLength(0);
  expect(names, 'Invalid grouping should preserve the requested descending sort').toEqual(
    [...names].sort((a, b) => b.localeCompare(a)),
  );
  expect(
    screen.queryByRole('button', { name: 'Expand all groups on this page' }),
    'Ungrouped fallback should hide expand-all controls',
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Collapse all groups on this page' }),
    'Ungrouped fallback should hide collapse-all controls',
  ).toBeNull();
});

it('limits group collapse and expansion to the current page', () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?groupBy=scope&perPage=3']}>
      <AlertsPage />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Expand all groups on this page' }));
  fireEvent.click(screen.getByRole('button', { name: 'Collapse all groups on this page' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Go to next page' })[0]);
  expect(
    screen.queryByText(isAlertName),
    'A newly selected page should start with its groups collapsed',
  ).toBeNull();
  screen.getAllByRole('button', { name: /^Toggle group:/ }).forEach((button) => {
    expect(
      button.getAttribute('aria-expanded'),
      'Groups on the new page should remain collapsed',
    ).toBe('false');
  });
  fireEvent.click(screen.getByRole('button', { name: 'Expand all groups on this page' }));
  const pageNames = () => screen.getAllByText(isAlertName).map((cell) => cell.textContent);
  const secondPage = pageNames();
  expect(secondPage, 'Expanding the second page should show namespace alerts').toEqual([
    'WorkloadStorageLatency',
    'RepeatedRequestLatency',
    'ServiceUnavailable',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse all groups on this page' }));
  fireEvent.click(screen.getByRole('button', { name: 'Expand all groups on this page' }));
  expect(pageNames(), 'Repeated group toggles should keep current-page groups available').toEqual(
    secondPage,
  );

  fireEvent.click(screen.getAllByRole('button', { name: 'Go to previous page' })[0]);
  expect(
    screen.queryByText(isAlertName),
    'Returning to the previous page should start with its groups collapsed',
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Expand all groups on this page' }));
  expect(pageNames(), 'Expanding the first page should show cluster alerts').toEqual([
    'AlertmanagerReceiversNotConfigured',
    'ClusterNotUpgradeable',
    'Watchdog',
  ]);
});

it('exports all filtered aggregates across pages and collapsed groups without group summaries', async () => {
  const createObjectURL = vi.fn<(blob: Blob) => string>().mockReturnValue('blob:alerts');
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = vi.fn();
    },
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  try {
    render(
      <MemoryRouter
        initialEntries={['/monitoring/v2/alerts?groupBy=scope&perPage=2&state=firing&name=Latency']}
      >
        <AlertsPage />
      </MemoryRouter>,
    );

    expect(
      screen.getAllByRole('button', { name: /^Toggle group:/ }),
      'The current page should show its single group control',
    ).toHaveLength(1);
    screen.getAllByRole('button', { name: /^Toggle group:/ }).forEach((button) => {
      expect(button.getAttribute('aria-expanded'), 'Groups should be collapsed before export').toBe(
        'false',
      );
    });
    expect(
      screen.queryByText(isAlertName),
      'Collapsed groups should hide alert rows before export',
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Export as CSV' }));

    expect(
      createObjectURL,
      'CSV export should create one downloadable object URL',
    ).toHaveBeenCalledTimes(1);
    expect(click, 'CSV export should click its download link once').toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0];
    expect(blob.type, 'The export blob should use the CSV content type').toBe('text/csv');
    let csv = '';
    await act(async () => {
      csv = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
    });
    const rows = csv.trim().split('\n');
    expect(rows[0]).toContain(`"'Namespace (in alert)"`);
    expect(rows[0]).toContain(`"'Resource (in alert)"`);
    expect(csv).toContain(`"'payments"`);
    expect(
      rows,
      'The CSV should contain a header and all filtered latency aggregates',
    ).toHaveLength(5);
    expect(
      rows
        .slice(1)
        .map((row) => row.split(',')[0])
        .sort(),
      'The CSV should export every filtered aggregate across pages',
    ).toEqual([
      `"'HighRequestLatency"`,
      `"'RepeatedRequestLatency"`,
      `"'RepeatedRequestLatency"`,
      `"'WorkloadStorageLatency"`,
    ]);
    expect(
      rows
        .filter((row) => row.startsWith(`"'RepeatedRequestLatency",`))
        .map((row) => row.split(',')[2]),
      'The CSV should preserve the individual totals for duplicate alert aggregates',
    ).toEqual([`"'1"`, `"'2"`]);
    expect(csv, 'The CSV should not include group summary rows').not.toContain('Alert scope:');
    expect(csv, 'The CSV should not include group alert-count summaries').not.toMatch(
      /\(\d+ alerts?\)/,
    );
  } finally {
    click.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('clears firing-time URL state and restores alerts when Any time is selected', async () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?refreshInterval=30s']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  const initialNames = alertNames();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Any time' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Last 6 hours' })));
  expect(
    queryParams().get('timeRange'),
    'Selecting Last 6 hours should set the millisecond range URL parameter',
  ).toBe(String(6 * 60 * 60 * 1000));

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Last 6 hours' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Any time' })));
  expect(
    queryParams().has('timeRange'),
    'Selecting Any time should clear the range URL parameter',
  ).toBe(false);
  expect(
    queryParams().has('endTime'),
    'Selecting Any time should clear the range end URL parameter',
  ).toBe(false);
  expect(alertNames(), 'Selecting Any time should restore the original alerts').toEqual(
    initialNames,
  );
});

it('resets pagination when the time range changes', async () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?page=2&perPage=2']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Any time' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Last 6 hours' })));

  expect(
    queryParams().get('page'),
    'Changing the time range should reset pagination to the first page',
  ).toBe('1');
  expect(
    queryParams().get('perPage'),
    'Changing the time range should preserve the page size',
  ).toBe('2');
  expect(
    queryParams().get('timeRange'),
    'Changing the time range should update the URL range',
  ).toBe(String(6 * 60 * 60 * 1000));
});

it('selects a firing-time preset and a validated custom range from the toolbar', async () => {
  render(
    <MemoryRouter initialEntries={['/monitoring/v2/alerts?refreshInterval=30s']}>
      <AlertsPage />
      <Query />
    </MemoryRouter>,
  );

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Any time' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Last 6 hours' })));
  expect(
    queryParams().get('timeRange'),
    'Selecting the preset should set its millisecond URL range',
  ).toBe(String(6 * 60 * 60 * 1000));

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Last 6 hours' })));
  await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Custom time range' })));
  const from = document.getElementById(
    DataTestIDs.TimeRangeSelect.CustomRangeFromInput,
  ) as HTMLInputElement;
  const to = document.getElementById(
    DataTestIDs.TimeRangeSelect.CustomRangeToInput,
  ) as HTMLInputElement;
  fireEvent.change(from, { target: { value: toDate(fixtureTimeIso) } });
  fireEvent.change(to, { target: { value: toDate(daysOffset(-1)) } });
  expect(
    screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled'),
    'A custom range ending before it starts should not be saveable',
  ).toBe('true');
  fireEvent.change(to, { target: { value: toDate(daysOffset(1)) } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  const params = queryParams();
  expect(
    Number(params.get('timeRange')),
    'Saving a valid custom range should store a positive duration',
  ).toBeGreaterThan(0);
  expect(
    Number(params.get('endTime')),
    'Saving a valid custom range should store its end timestamp',
  ).toBeGreaterThan(0);
  expect(
    params.has('firingTime'),
    'The custom range URL should not retain the legacy firingTime parameter',
  ).toBe(false);
  expect(
    params.get('refreshInterval'),
    'Selecting a custom range should preserve the refresh interval',
  ).toBe('30s');
});
