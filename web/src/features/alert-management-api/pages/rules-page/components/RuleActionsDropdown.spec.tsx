/** @vitest-environment jsdom */
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';

import { RuleActionsDropdown } from '@/features/alert-management-api/pages/rules-page/components/RuleActionsDropdown';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';
import {
  getGetAlertsQueryKey,
  getGetRulesQueryKey,
} from '@/shared/clients/alert-management-api/generated/api';
import { AlertSource } from '@/shared/types/types';

const alertManagementFetch = vi.hoisted(() => vi.fn());
vi.mock('@/shared/clients/alert-management-api/transport', () => ({ alertManagementFetch }));
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  useToast: () => ({ addToast: vi.fn() }),
}));
const cpuId = `rid_${'a'.repeat(43)}`;
const memoryId = `rid_${'b'.repeat(43)}`;
const cpu = makeManagedRule({
  id: cpuId,
  name: 'High CPU',
  source: AlertSource.Platform,
  labels: { openshift_io_alert_rule_id: cpuId },
});
const memory = makeManagedRule({
  id: memoryId,
  name: 'High Memory',
  source: AlertSource.Platform,
  labels: { openshift_io_alert_rule_id: memoryId },
});
const dialogName = 'Disable alert rules?';

function renderActions(props: ComponentProps<typeof RuleActionsDropdown>) {
  const queryClient = new QueryClient();
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { ...render(<RuleActionsDropdown {...props} />, { wrapper: Wrapper }), queryClient };
}

async function openActions() {
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Actions/ })));
  return screen.getByRole('menuitem', { name: /^Disable/ });
}

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  alertManagementFetch.mockReset();
});

it('closes Actions when selection is cleared and re-enables it without reopening', async () => {
  const props = {
    selectedRuleIds: new Set([cpuId]),
    filteredRules: [cpu],
    onRulesDisabled: vi.fn(),
  };
  const { rerender } = renderActions(props);
  await openActions();
  const actions = screen.getByRole<HTMLButtonElement>('button', { name: /^Actions\s*1$/ });

  rerender(<RuleActionsDropdown {...props} selectedRuleIds={new Set([cpuId, memoryId])} />);
  expect(screen.getByRole('button', { name: /^Actions\s*2$/ }), 'The count follows selection').toBe(
    actions,
  );

  rerender(<RuleActionsDropdown {...props} selectedRuleIds={new Set()} />);
  expect(screen.getByRole('button', { name: 'Actions' }), 'No count is shown at zero').toBe(
    actions,
  );
  expect(actions.disabled, 'Clearing selection disables the toggle').toBe(true);
  await waitFor(() =>
    expect(screen.queryByRole('menu'), 'Clearing selection dismisses the open menu').toBeNull(),
  );

  rerender(<RuleActionsDropdown {...props} />);
  expect(actions.disabled, 'Selecting a rule enables the toggle again').toBe(false);
  expect(screen.queryByRole('menu'), 'Selecting a rule does not reopen the menu').toBeNull();
});

it('includes the selection limit in the Disable tooltip', async () => {
  renderActions({
    selectedRuleIds: new Set(Array.from({ length: 101 }, (_, i) => `rule-${i}`)),
    filteredRules: [],
    onRulesDisabled: vi.fn(),
  });
  await openActions();
  expect(
    (await screen.findByRole('tooltip')).textContent,
    'The tooltip gives the numeric limit',
  ).toBe('Select no more than 100 alert rules.');
});

it('reviews only selected rules and does not change selection on cancel', async () => {
  const onRulesDisabled = vi.fn();
  renderActions({
    selectedRuleIds: new Set([cpuId]),
    filteredRules: [cpu, memory],
    onRulesDisabled,
  });
  const disable = await openActions();
  expect(screen.queryByRole('dialog'), 'Opening Actions alone does not open the review').toBeNull();
  fireEvent.click(disable);

  const dialog = within(screen.getByRole('dialog', { name: dialogName }));
  const items = within(dialog.getByRole('region', { name: 'Alert rules to disable' }));
  expect(items.getAllByRole('listitem'), 'Only the selected rule is reviewed').toHaveLength(1);
  expect(items.getByText(cpu.name), 'The selected rule is present').toBeDefined();
  expect(items.queryByText(memory.name), 'An unchecked rule is not reviewed').toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog'), 'Cancel closes the review').toBeNull();
  expect(
    onRulesDisabled,
    'Cancel does not tell the parent to change selection',
  ).not.toHaveBeenCalled();
});

it('blocks confirmation rather than silently narrowing the review when a rule disappears', async () => {
  const props = {
    selectedRuleIds: new Set([cpuId, memoryId]),
    filteredRules: [cpu, memory],
    onRulesDisabled: vi.fn(),
  };
  const { rerender } = renderActions(props);
  fireEvent.click(await openActions());
  rerender(<RuleActionsDropdown {...props} filteredRules={[memory]} />);

  const dialog = within(screen.getByRole('dialog', { name: dialogName }));
  expect(
    dialog.getByText(/The selection changed/),
    'The dialog explains the stale review',
  ).toBeDefined();
  expect(dialog.getByText(cpu.name), 'The missing rule is still shown in the review').toBeDefined();
  const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: /Disable 2 alert rule/ });
  expect(confirm.disabled, 'The stale review cannot be submitted').toBe(true);
  fireEvent.click(confirm);
  expect(alertManagementFetch, 'A stale review cannot send a PATCH').not.toHaveBeenCalled();
});

it.each(['succeeds', 'fails'])(
  'keeps Actions blocked while paused, then the refresh %s after reconnect',
  async (outcome) => {
    let finishRules!: (data: string) => void;
    let finishAlerts!: () => void;
    const rules = new Promise<string>((resolve) => {
      finishRules = resolve;
    });
    const alerts = new Promise<string>((resolve, reject) => {
      finishAlerts = () => {
        if (outcome === 'fails') {
          reject(new Error('Alerts refresh failed'));
        } else {
          resolve('new alerts');
        }
      };
    });
    alertManagementFetch.mockImplementationOnce(async () => {
      onlineManager.setOnline(false);
      return { rules: [] };
    });
    const { queryClient, unmount } = renderActions({
      selectedRuleIds: new Set([cpuId]),
      filteredRules: [cpu],
      onRulesDisabled: vi.fn(),
    });
    const rulesKey = getGetRulesQueryKey();
    const alertsKey = getGetAlertsQueryKey();
    const unsubscribe = [
      new QueryObserver(queryClient, {
        queryKey: rulesKey,
        initialData: 'old rules',
        staleTime: Infinity,
        queryFn: () => rules,
      }).subscribe(() => {}),
      new QueryObserver(queryClient, {
        queryKey: alertsKey,
        initialData: 'old alerts',
        staleTime: Infinity,
        retry: false,
        queryFn: () => alerts,
      }).subscribe(() => {}),
    ];

    try {
      fireEvent.click(await openActions());
      fireEvent.click(screen.getByRole('button', { name: 'Disable 1 alert rule' }));
      await screen.findByText('No alert rules were confirmed disabled');
      fireEvent.click(screen.getByText('Close'));
      expect(queryClient.getQueryState(rulesKey)?.fetchStatus).toBe('paused');
      expect(queryClient.getQueryState(alertsKey)?.fetchStatus).toBe('paused');
      const actions = screen.getByRole('button', { name: /^Actions/ });
      expect(actions.getAttribute('aria-disabled')).toBe('true');

      await act(async () => {
        onlineManager.setOnline(true);
        finishRules('new rules');
      });
      expect(queryClient.getQueryData(rulesKey)).toBe('new rules');
      expect(actions.getAttribute('aria-disabled')).toBe('true');

      await act(async () => finishAlerts());
      if (outcome === 'fails') {
        expect(queryClient.getQueryData(alertsKey)).toBe('old alerts');
        expect(actions.getAttribute('aria-disabled')).toBe('true');
        expect(
          screen.getByText('Refresh this page before using alert rule actions again.'),
        ).toBeDefined();
      } else {
        expect(queryClient.getQueryData(alertsKey)).toBe('new alerts');
        expect(actions.getAttribute('aria-disabled')).toBeNull();
      }
    } finally {
      unsubscribe.forEach((stop) => stop());
      unmount();
      queryClient.clear();
      onlineManager.setOnline(true);
    }
  },
);

it.each(['succeeds', 'fails'])(
  'blocks the Actions menu until an uncertain-result refresh %s',
  async (outcome) => {
    alertManagementFetch.mockResolvedValue({ rules: [] });
    const { queryClient } = renderActions({
      selectedRuleIds: new Set([cpuId]),
      filteredRules: [cpu],
      onRulesDisabled: vi.fn(),
    });
    let resolveRules!: () => void;
    let settleAlerts!: () => void;
    const rulesRefresh = new Promise<void>((resolve) => {
      resolveRules = resolve;
    });
    const alertsRefresh = new Promise<void>((resolve, reject) => {
      settleAlerts = () => {
        if (outcome === 'fails') {
          reject(new Error('Alerts refresh failed'));
        } else {
          resolve();
        }
      };
    });
    queryClient.setQueryData(getGetRulesQueryKey(), 'old rules');
    queryClient.setQueryData(getGetAlertsQueryKey(), 'old alerts');
    const invalidate = vi
      .spyOn(queryClient, 'invalidateQueries')
      .mockReturnValueOnce(rulesRefresh)
      .mockReturnValueOnce(alertsRefresh);

    fireEvent.click(await openActions());
    fireEvent.click(screen.getByRole('button', { name: 'Disable 1 alert rule' }));
    await screen.findByText('No alert rules were confirmed disabled');
    fireEvent.click(screen.getByText('Close'));
    expect(
      screen.queryByRole('dialog'),
      'The result can be dismissed while reads are pending',
    ).toBeNull();
    expect(invalidate, 'An uncertain result refreshes both reads').toHaveBeenCalledTimes(2);

    const actions = screen.getByRole<HTMLButtonElement>('button', { name: /^Actions/ });
    expect(actions.getAttribute('aria-disabled'), 'Actions is blocked while refreshing').toBe(
      'true',
    );
    const pendingMessage = 'Wait for alert rules to refresh.';
    expect(screen.getByText(pendingMessage), 'The refresh message is rendered').toBeDefined();
    expect(
      screen.queryByRole('button', { name: /^Actions/, description: pendingMessage }),
      'The refresh message also describes the toggle',
    ).toBe(actions);
    fireEvent.click(actions);
    expect(screen.queryByRole('menu'), 'The Actions menu cannot open during refresh').toBeNull();
    expect(alertManagementFetch, 'No second PATCH is sent during refresh').toHaveBeenCalledTimes(1);

    await act(async () => resolveRules());
    expect(
      actions.getAttribute('aria-disabled'),
      'A single successful read does not unblock Actions',
    ).toBe('true');

    await act(async () => settleAlerts());
    if (outcome === 'fails') {
      expect(actions.getAttribute('aria-disabled'), 'Actions stays blocked when a read fails').toBe(
        'true',
      );
      expect(
        screen.getByText('Refresh this page before using alert rule actions again.'),
        'The failure message explains how to proceed',
      ).toBeDefined();
    } else {
      expect(
        actions.getAttribute('aria-disabled'),
        'Actions is available after both reads succeed',
      ).toBeNull();
      expect(
        actions.getAttribute('aria-describedby'),
        'The refresh description is gone',
      ).toBeNull();
      fireEvent.click(await openActions());
      expect(
        screen.getByRole('dialog', { name: dialogName }),
        'The current selection can be reviewed again',
      ).toBeDefined();
    }
  },
);
