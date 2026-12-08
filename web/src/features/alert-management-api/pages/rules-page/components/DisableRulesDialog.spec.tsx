/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { DisableRulesDialog } from '@/features/alert-management-api/pages/rules-page/components/DisableRulesDialog';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import type { BulkUpdateAlertRulesResponse } from '@/shared/clients/alert-management-api/generated/api';

const alertManagementFetch = vi.hoisted(() => vi.fn());
const addToast = vi.hoisted(() => vi.fn());
vi.mock('@/shared/clients/alert-management-api/transport', () => ({ alertManagementFetch }));
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  useToast: () => ({ addToast }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      String(
        values?.[values.count === 1 ? 'defaultValue_one' : 'defaultValue_other'] ?? key,
      ).replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name] ?? name)),
  }),
}));

const cpu = makeManagedRule({ id: `rid_${'a'.repeat(43)}`, name: 'High CPU' });
const memory = makeManagedRule({ id: `rid_${'b'.repeat(43)}`, name: 'High Memory' });
const disk = makeManagedRule({ id: `rid_${'c'.repeat(43)}`, name: 'High Disk' });

function renderDialog(rules: readonly ManagedRule[]) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: 2, retryDelay: 0 } },
  });
  const onClose = vi.fn();
  const onRulesDisabled = vi.fn();
  const onRefreshRequired = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <DisableRulesDialog
        rules={rules}
        isSelectionCurrent
        onClose={onClose}
        onRulesDisabled={onRulesDisabled}
        onRefreshRequired={onRefreshRequired}
      />
    </QueryClientProvider>,
  );
  const dialog = within(screen.getByRole('dialog', { name: 'Disable alert rules?' }));
  return { dialog, queryClient, onClose, onRulesDisabled, onRefreshRequired };
}

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  alertManagementFetch.mockReset();
  addToast.mockClear();
});

it('reviews the supplied rules and cancels without sending a request', () => {
  const { dialog, onClose, onRulesDisabled } = renderDialog([cpu, memory]);
  expect(
    dialog.getByText('Are you sure you want to disable 2 selected alert rules?'),
    'Multi-rule confirmation uses plural wording',
  ).toBeDefined();

  const items = within(dialog.getByRole('region', { name: 'Alert rules to disable' }));
  expect(items.getAllByRole('listitem'), 'Both reviewed rules are listed').toHaveLength(2);
  expect(items.getByText(memory.name), 'The second rule is included in the review').toBeDefined();

  fireEvent.click(items.getByRole('button', { name: /High CPU/ }));
  expect(
    within(items.getByRole('region', { name: /High CPU/ })).getByText('PrometheusRule'),
    'Rule details can be expanded',
  ).toBeDefined();
  expect(
    dialog.queryByRole('button', { name: 'Silence instead' }),
    'Bulk disable does not offer a silence alternative',
  ).toBeNull();

  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(onClose, 'Cancel dismisses the review').toHaveBeenCalledTimes(1);
  expect(alertManagementFetch, 'Review and cancellation never send a PATCH').not.toHaveBeenCalled();
  expect(onRulesDisabled, 'Cancellation does not report any changed rules').not.toHaveBeenCalled();
});

it('submits one disable-only PATCH for the reviewed rules and invalidates the rule and alert reads', async () => {
  let resolveResponse!: (response: BulkUpdateAlertRulesResponse) => void;
  alertManagementFetch.mockReturnValue(
    new Promise<BulkUpdateAlertRulesResponse>((resolve) => {
      resolveResponse = resolve;
    }),
  );
  const { dialog, queryClient, onRulesDisabled, onClose } = renderDialog([cpu, memory]);
  const cachedRules = { rules: [cpu, memory] };
  queryClient.setQueryData(['/rules'], cachedRules);
  queryClient.setQueryData(['/alerts'], { alerts: [] });
  expect(alertManagementFetch, 'Opening the review is not confirmation').not.toHaveBeenCalled();

  const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Disable 2 alert rules' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(confirm.disabled, 'Confirm is disabled until the mutation settles').toBe(true),
  );

  expect(
    dialog.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled,
    'The dialog cannot be cancelled while the request is pending',
  ).toBe(true);

  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
  expect(onClose, 'The close icon also cannot dismiss a pending request').not.toHaveBeenCalled();
  expect(
    alertManagementFetch,
    'Repeated activation sends only one PATCH',
  ).toHaveBeenCalledExactlyOnceWith(
    '/rules',
    expect.objectContaining({ method: 'PATCH', body: expect.any(String) }),
  );

  const ruleIds = [cpu.id, memory.id];
  expect(
    JSON.parse(alertManagementFetch.mock.calls[0][1].body),
    'Only reviewed IDs and the disable flag are sent',
  ).toEqual({
    ruleIds,
    alertingRuleEnabled: false,
  });

  resolveResponse({ rules: ruleIds.map((id) => ({ id, statusCode: 204 })) });
  await waitFor(() => expect(onClose, 'Full success closes the dialog').toHaveBeenCalledTimes(1));
  expect(addToast, 'The confirmed count is announced once').toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: 'Disabled 2 alert rules.', variant: 'success' }),
  );
  expect(onRulesDisabled, 'The parent receives the confirmed IDs').toHaveBeenCalledExactlyOnceWith(
    new Set(ruleIds),
  );

  for (const queryKey of [['/rules'], ['/alerts']]) {
    expect(
      queryClient.getQueryState(queryKey)?.isInvalidated,
      `${queryKey[0]} is invalidated`,
    ).toBe(true);
  }
  expect(
    queryClient.getQueryData(['/rules']),
    'The dialog does not optimistically rewrite rules',
  ).toBe(cachedRules);
});

it('reports partial results by ID and passes only confirmed successes to the parent', async () => {
  alertManagementFetch.mockResolvedValue({
    rules: [
      { id: memory.id, statusCode: 403, message: 'Forbidden to update this rule' },
      { id: cpu.id, statusCode: 204 },
      { id: 'unrequested', statusCode: 204 },
    ],
  });
  const { dialog, onRulesDisabled, onClose } = renderDialog([cpu, memory, disk]);
  fireEvent.click(dialog.getByRole('button', { name: 'Disable 3 alert rules' }));

  await dialog.findByText('1 disabled, 1 failed, 1 unconfirmed');
  expect(onClose, 'Partial results stay open for review').not.toHaveBeenCalled();
  expect(addToast, 'Partial results do not show a success toast').not.toHaveBeenCalled();
  expect(
    dialog.getByText('High Memory: Forbidden to update this rule'),
    'The error is attributed by ID rather than response order',
  ).toBeDefined();
  expect(
    dialog.getByText('High Disk: No result was returned.'),
    'Missing results are unconfirmed',
  ).toBeDefined();
  expect(
    onRulesDisabled,
    'Failed, unconfirmed and unrequested IDs are excluded',
  ).toHaveBeenCalledExactlyOnceWith(new Set([cpu.id]));
});

it('does not replay a transport failure and requires a refresh if the follow-up reads fail', async () => {
  alertManagementFetch.mockRejectedValue(new Error('Connection lost'));
  const { dialog, queryClient, onRulesDisabled, onRefreshRequired } = renderDialog([cpu]);
  const invalidate = vi
    .spyOn(queryClient, 'invalidateQueries')
    .mockRejectedValue(new Error('Refresh failed'));
  fireEvent.click(dialog.getByRole('button', { name: 'Disable 1 alert rule' }));

  await dialog.findByText('Could not confirm alert rule changes');
  expect(addToast, 'Request errors do not show a success toast').not.toHaveBeenCalled();
  expect(dialog.getByText('Connection lost'), 'The transport error is shown').toBeDefined();
  expect(alertManagementFetch, 'A failed mutation is never retried').toHaveBeenCalledTimes(1);
  expect(onRulesDisabled, 'A transport failure confirms no changes').not.toHaveBeenCalled();
  expect(invalidate, 'An uncertain result refreshes both reads').toHaveBeenCalledTimes(2);
  expect(onRefreshRequired, 'Failed follow-up reads notify the parent').toHaveBeenCalledTimes(1);
});
