/** @vitest-environment jsdom */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import { AlertRulesManagementPage } from '@/features/alert-management-api/pages/rules-page/RulesPage';
import {
  getMockAlertingRulesResponse,
  getMockRulesResponse,
} from '@/features/alert-management-api/tests/fixtures/mock-responses';
import type { BulkUpdateAlertRulesRequest } from '@/shared/clients/alert-management-api/generated/api';

const alertManagementFetch = vi.hoisted(() => vi.fn());
const addToast = vi.hoisted(() => vi.fn());

vi.mock('@/shared/clients/alert-management-api/transport', () => ({ alertManagementFetch }));
vi.mock('@/features/alert-management-api/hooks/useSilencesQuery', () => ({
  useSilencesQuery: () => ({ data: [], isPending: false, isError: false }),
}));

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  ResourceIcon: () => <span>AR</span>,
  useToast: () => ({ addToast }),
}));

function fixtureRule(name: string) {
  const rule = getMockAlertingRulesResponse().find((candidate) => candidate.name === name);
  if (!rule) {
    throw new Error(`Missing rule fixture: ${name}`);
  }
  return { name, id: rule.labels.openshift_io_alert_rule_id };
}

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

it('does not show an empty rules list while the initial requests are paused offline', () => {
  onlineManager.setOnline(false);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AlertRulesManagementPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  try {
    expect(screen.getByRole('progressbar')).toBeDefined();
    expect(screen.queryByText('No alert rules found')).toBeNull();
  } finally {
    unmount();
    queryClient.clear();
    onlineManager.setOnline(true);
  }
});

it('reviews a cross-page selection and refreshes the rules after confirming Disable', async () => {
  const firstRule = fixtureRule('AlertmanagerReceiversNotConfigured');
  const secondRule = fixtureRule('ClusterNotUpgradeable');
  const disabledIds = new Set<string>();
  const patchRequests = vi.fn<(patch: BulkUpdateAlertRulesRequest) => void>();

  alertManagementFetch.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path === '/rules') {
      if (options?.method === 'PATCH') {
        const patch = JSON.parse(String(options.body)) as BulkUpdateAlertRulesRequest;
        patchRequests(patch);
        if (patch.alertingRuleEnabled === false) {
          patch.ruleIds.forEach((id) => disabledIds.add(id));
        }
        return { rules: patch.ruleIds.map((id) => ({ id, statusCode: 204 })) };
      }
      const response = getMockRulesResponse();
      for (const rule of getMockAlertingRulesResponse(response)) {
        if (disabledIds.has(rule.labels.openshift_io_alert_rule_id)) {
          Object.assign(rule, { alertingRuleEnabled: false });
        }
      }
      return response;
    }
    if (path === '/alerts') {
      return { data: { alerts: [] } };
    }
    throw new Error(`Unexpected alert management request: ${path}`);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/monitoring/v2/management/alertrules?perPage=1']}>
        <AlertRulesManagementPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${firstRule.name}` }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Go to next page' })[0]);
  fireEvent.click(screen.getByRole('checkbox', { name: `Select ${secondRule.name}` }));
  const actions = screen.getByRole('button', { name: /^Actions\s*2$/ });
  const openReview = async () => {
    fireEvent.click(actions);
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getAllByRole('menuitem'), 'Disable is the only menu item').toHaveLength(1);
    const disable = menu.getByRole('menuitem', { name: /^Disable/ });
    expect(
      within(disable).getByText('Stop the rule from running and sending alerts.'),
      'The menu shows the requested description',
    ).toBeDefined();
    fireEvent.click(disable);
    return within(await screen.findByRole('dialog', { name: 'Disable alert rules?' }));
  };

  let dialog = await openReview();
  expect(
    dialog.getByText('Are you sure you want to disable 2 selected alert rules?'),
    'The review uses plural wording for the two checked rules',
  ).toBeDefined();
  const items = within(dialog.getByRole('region', { name: 'Alert rules to disable' }));
  expect(items.getAllByRole('listitem'), 'Only the two checked rules are reviewed').toHaveLength(2);
  expect(items.getByText(firstRule.name), 'The rule from the first page is reviewed').toBeDefined();
  expect(
    items.getByText(secondRule.name),
    'The rule from the second page is reviewed',
  ).toBeDefined();
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog'), 'Cancel dismisses the review').toBeNull();
  expect(patchRequests, 'Cancelling a cross-page review sends no PATCH').not.toHaveBeenCalled();

  dialog = await openReview();
  fireEvent.click(dialog.getByRole('button', { name: 'Disable 2 alert rules' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog'), 'Full success dismisses the dialog').toBeNull(),
  );
  expect(addToast, 'Full success is reported outside the dialog').toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: 'Disabled 2 alert rules.', variant: 'success' }),
  );
  expect(
    patchRequests,
    'The API receives exactly the reviewed rules and disable flag',
  ).toHaveBeenCalledExactlyOnceWith({
    ruleIds: [firstRule.id, secondRule.id],
    alertingRuleEnabled: false,
  });
  expect(
    alertManagementFetch.mock.calls.filter(([path]) => path === '/alerts'),
    'Active alerts are read again after disabling',
  ).toHaveLength(2);

  const expectRefreshedRule = async (name: string) => {
    const row = within(screen.getByRole('row', { name: new RegExp(name) }));
    expect(
      await row.findByText('Disabled'),
      `The refreshed row for ${name} is disabled`,
    ).toBeDefined();
    expect(
      row.getByRole<HTMLInputElement>('checkbox').checked,
      `${name} is deselected after success`,
    ).toBe(false);
  };

  await expectRefreshedRule(secondRule.name);
  fireEvent.click(screen.getAllByRole('button', { name: 'Go to previous page' })[0]);
  await expectRefreshedRule(firstRule.name);
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Actions' }).disabled,
    'The badge is gone and Actions is disabled once both rules are deselected',
  ).toBe(true);
});
