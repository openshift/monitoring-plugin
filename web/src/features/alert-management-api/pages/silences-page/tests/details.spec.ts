/** @vitest-environment jsdom */
import { act, fireEvent, screen, within } from '@testing-library/react';

import {
  addToast,
  currentParams,
  managementQueries,
  mount,
  navigate,
  query,
  rerenderPage,
  resetPageQueries,
  silenceById,
} from '@/features/alert-management-api/pages/silences-page/tests/SilencesManagementPageTestUtils';
import { DataTestIDs } from '@/shared/constants/data-test';
import { computeAlertFingerprint } from '@/shared/utils/alerts/alert-fingerprint';

const panel = () => within(screen.getByTestId(DataTestIDs.PageWithSidepanel.Panel));
const field = (label: string) =>
  panel().getByText(label).closest('dt')?.nextElementSibling?.textContent;

beforeEach(resetPageQueries);

it('opens a row, preserves the table state, and restores the selected tab on Back', () => {
  const silence = silenceById('seed-ServiceUnavailable');
  const search = 'name=ServiceUnavailable&state=active&state=pending&refreshInterval=30000';
  mount(`?${search}`);
  const table = screen.getByRole('table');
  fireEvent.click(within(table).getByRole('link', { name: 'ServiceUnavailable' }));

  expect(currentParams().get('silenceID'), 'The link should select the silence by ID').toBe(
    silence.id,
  );
  expect(field('Name'), 'The name should match the selected row').toContain('ServiceUnavailable');
  expect(field('Matchers'), 'Negative matchers should retain their operator').toContain(
    'environment!=dev',
  );
  expect(field('State'), 'The lifecycle state should be visible').toContain('Active');
  expect(field('Starts at'), 'Start time should come from the silence').toBe(silence.startsAt);
  expect(field('Ends at'), 'End time should come from the silence').toBe(silence.endsAt);
  expect(field('Last updated at'), 'The last update is distinct from the start time').toBe(
    silence.updatedAt,
  );
  expect(field('Created by'), 'The creator should be visible').toBe(silence.createdBy);
  expect(field('Comment'), 'The maintenance comment should be visible').toBe(silence.comment);
  expect(field('Firing alerts'), 'Summary should use the combined firing-alert count').toBe('1');

  fireEvent.click(panel().getByRole('tab', { name: 'Active alerts' }));
  expect(currentParams().get('tab'), 'Active alerts should set the shareable tab').toBe('1');
  const alert = managementQueries.alerts.data.data.alerts.find(
    ({ labels }) => labels.alertname === 'ServiceUnavailable',
  )!;
  const fingerprint = computeAlertFingerprint(alert.labels);
  const alertLink = panel().getByRole('link', { name: alert.labels.alertname });
  expect(
    alertLink.getAttribute('href'),
    'The alert link should select the exact v2 alert instance',
  ).toBe(`/monitoring/v2/alerts?alertRuleID=${alert.alertRuleId}&alertID=${fingerprint}`);
  expect(panel().getByText('Critical'), 'Severity should accompany the firing alert').toBeDefined();

  fireEvent.click(
    within(alertLink.closest('tr')).getByRole('button', {
      name: `Actions for ${alert.labels.alertname}`,
    }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'View alerting rule' }));
  expect(screen.getByTestId('query').dataset.pathname, 'Rule action should stay in v2').toBe(
    '/monitoring/v2/management/alertrules',
  );
  expect(currentParams().get('alertRuleID'), 'Rule action should select the firing rule').toBe(
    alert.alertRuleId,
  );
  act(() => navigate(-1));

  fireEvent.click(panel().getByRole('button', { name: 'Close panel' }));
  expect(currentParams().toString(), 'Closing should remove only the panel selection and tab').toBe(
    search,
  );
  expect(
    screen.getByRole('table'),
    'The table should not remount when opening or closing details',
  ).toBe(table);

  act(() => navigate(-1));
  expect(
    panel().getByRole('tab', { name: 'Active alerts' }).getAttribute('aria-selected'),
    'Back should reopen the same tab',
  ).toBe('true');
});

it('shows the empty matcher list in silence details', () => {
  const silence = silenceById('seed-ServiceUnavailable');
  silence.matchers = [];
  mount(`?silenceID=${silence.id}`);
  expect(field('Matchers'), 'An empty matcher list should have an explicit label').toBe(
    'No matchers',
  );
});

it('deep-links to a filtered-out expired silence and offers recreation', () => {
  mount('?silenceID=expired&tab=1');
  expect(
    panel().getByText('No Alerts found'),
    'A loaded empty alert list should show the empty state',
  ).toBeDefined();

  const actions = panel().getByRole('button', { name: 'Actions for ExpiredAlert' });
  fireEvent.click(panel().getByRole('tab', { name: 'Details' }));
  expect(
    panel().getByRole('button', { name: 'Actions for ExpiredAlert' }),
    'Both tabs should share the same drawer actions button',
  ).toBe(actions);
  expect(
    field('State'),
    'Filtering expired silences out of the table must not hide details',
  ).toContain('Expired');

  fireEvent.click(actions);
  expect(
    screen.getByRole('menuitem', { name: 'Recreate silence' }).getAttribute('href'),
    'An expired silence should open the v2 recreate form',
  ).toBe('/monitoring/v2/management/silences/expired/edit');
  expect(
    screen.queryByRole('menuitem', { name: 'Expire silence' }),
    'Expired silences cannot be expired again',
  ).toBeNull();
});

it.each(['', 'not-found'])(
  'warns and clears an invalid silenceID=%s without resetting filters',
  (id) => {
    mount(`?state=pending&silenceID=${id}&tab=1`);
    expect(
      addToast,
      'Invalid selections should show one not-found warning',
    ).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: 'Silence not found', variant: 'warning' }),
    );
    expect(currentParams().toString(), 'Invalid selections should clear the ID and tab only').toBe(
      'state=pending',
    );
  },
);

it('waits for the invalidated silence list before declaring a newly saved ID missing', () => {
  const saved = silenceById('seed-ServiceUnavailable');
  query.data = [];
  query.isFetching = true;
  const view = mount(`?silenceID=${saved.id}`);
  expect(currentParams().get('silenceID'), 'Keep the deep link while refreshing stale data').toBe(
    saved.id,
  );
  query.data = [saved];
  query.isFetching = false;
  rerenderPage(view);
  expect(field('Name'), 'The refreshed result should open without another click').toContain(
    'ServiceUnavailable',
  );
  expect(addToast, 'The cached list was not authoritative').not.toHaveBeenCalled();
});

it.each(['alerts', 'rules'] as const)(
  'shows a count skeleton and a list spinner until %s load, then updates the open panel',
  (endpoint) => {
    const silence = silenceById('seed-ServiceUnavailable');
    const loadedData = managementQueries[endpoint].data;
    Object.assign(managementQueries[endpoint], { data: undefined, isLoading: true });
    const view = mount(`?silenceID=${silence.id}`);
    expect(field('Name'), 'Metadata should not wait for unrelated requests').toContain(
      'ServiceUnavailable',
    );
    expect(field('Firing alerts'), 'Pending counts should show the loading skeleton').toBe(
      'Loading firing alerts',
    );

    fireEvent.click(panel().getByRole('tab', { name: 'Active alerts' }));
    expect(
      panel().getByRole('progressbar', { name: 'Loading firing alerts' }),
      'The active alerts tab should show a labeled spinner',
    ).toBeDefined();
    expect(
      panel().queryByText('No Alerts found'),
      'Do not show an empty result while loading',
    ).toBeNull();

    Object.assign(managementQueries[endpoint], { data: loadedData, isLoading: false });
    rerenderPage(view);
    expect(
      panel().queryByRole('progressbar'),
      'The spinner should disappear when loading completes',
    ).toBeNull();
    expect(
      panel().getByRole('link', { name: 'ServiceUnavailable' }),
      'The active alerts tab should update without reopening the panel',
    ).toBeDefined();

    fireEvent.click(panel().getByRole('tab', { name: 'Details' }));
    expect(field('Firing alerts'), 'Counts should appear once the alert data is ready').toBe('1');
  },
);
