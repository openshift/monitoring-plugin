import { Button, Flex } from '@patternfly/react-core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { RuleActionsDropdown } from '@/features/alert-management-api/pages/rules-page/components/RuleActionsDropdown';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';
import {
  type BulkUpdateAlertRulesResponse,
  getGetAlertsQueryKey,
  getGetRulesQueryKey,
} from '@/shared/clients/alert-management-api/generated/api';
import { alertManagementFetch } from '@/shared/clients/alert-management-api/transport';
import { AlertSource } from '@/shared/types/types';

vi.mock('@/shared/clients/alert-management-api/transport', () => ({
  alertManagementFetch: vi.fn().mockRejectedValue(new Error('Unexpected request in browser test')),
}));

const ruleIds = ['a', 'b'].map((letter) => `rid_${letter.repeat(43)}`);

function renderActions(source: AlertSource, selectedCount = 1, queryClient = new QueryClient()) {
  const rules = ruleIds.map((id, index) =>
    makeManagedRule({
      id,
      name: `Alert rule ${index + 1}`,
      source,
      labels: { openshift_io_alert_rule_id: id },
    }),
  );
  return render(
    <QueryClientProvider client={queryClient}>
      <Flex>
        <RuleActionsDropdown
          selectedRuleIds={new Set(ruleIds.slice(0, selectedCount))}
          filteredRules={rules}
          onRulesDisabled={vi.fn()}
        />
        <Button>Create a new alert rule</Button>
      </Flex>
    </QueryClientProvider>,
  );
}

it('opens the menu and confirmation by keyboard, then returns focus after cancel', async () => {
  await renderActions(AlertSource.Platform);
  const actions = page.getByRole('button', { name: 'Actions 1' });
  actions.element().focus();
  await userEvent.keyboard('{Enter}');

  const disable = page.getByRole('menuitem', { name: /^Disable/ });
  await expect.element(disable, { message: 'Opening Actions focuses its only item' }).toHaveFocus();
  await userEvent.keyboard('{Enter}');

  const dialog = page.getByRole('dialog', { name: 'Disable alert rules?' });
  await expect.element(dialog, { message: 'Selecting Disable opens confirmation' }).toBeVisible();
  await expect
    .element(dialog, { message: 'The dialog uses the mockup subtitle' })
    .toHaveAccessibleDescription('Stop the rule from running altogether.');
  await expect
    .element(dialog.getByText('Are you sure you want to disable 1 selected alert rule?'), {
      message: 'A one-rule selection uses singular confirmation copy',
    })
    .toBeVisible();
  await expect
    .element(
      dialog.getByText(
        "Disabling an alert rule means you will no longer receive notifications when the conditions it monitors are met. This could lead to undetected issues that might impact your system's performance or availability.",
      ),
      { message: 'The dialog includes the mockup warning' },
    )
    .toBeVisible();
  await expect
    .element(disable, { message: 'The menu closes when the item is activated' })
    .not.toBeInTheDocument();
  await expect
    .poll(() => dialog.element().contains(document.activeElement), {
      message: 'Focus moves inside the dialog',
    })
    .toBe(true);
  await expect
    .element(dialog.getByRole('button', { name: 'Disable 1 alert rule' }), {
      message: 'The count is included in the confirm label',
    })
    .toBeVisible();

  await expect
    .element(dialog.getByRole('button', { name: 'Silence instead' }), {
      message: 'There is no silence action even for a single rule',
    })
    .not.toBeInTheDocument();

  await userEvent.keyboard('{Escape}');
  await expect
    .element(dialog, { message: 'Escape dismisses the confirmation' })
    .not.toBeInTheDocument();
  await expect
    .element(actions, { message: 'Dismissal restores focus to the Actions toggle' })
    .toHaveFocus();
});

it('keeps Tab inside the dialog after Escape during a request and allows dismissal after partial results', async () => {
  let resolveResponse!: (response: BulkUpdateAlertRulesResponse) => void;
  vi.mocked(alertManagementFetch).mockReturnValueOnce(
    new Promise<BulkUpdateAlertRulesResponse>((resolve) => {
      resolveResponse = resolve;
    }),
  );
  await renderActions(AlertSource.Platform, 2);
  await page.getByRole('button', { name: 'Actions 2' }).click();
  await page.getByRole('menuitem', { name: /^Disable/ }).click();

  const dialog = page.getByRole('dialog', { name: 'Disable alert rules?' });
  await dialog.getByRole('button', { name: /^Disable 2 alert rule/ }).click();
  await expect
    .element(dialog.getByRole('button', { name: 'Cancel' }), { message: 'The request is pending' })
    .toBeDisabled();

  const headerClose = dialog.getByRole('button', { name: 'Close', exact: true });
  headerClose.element().focus();
  await userEvent.keyboard('{Escape}');
  await expect
    .element(dialog, { message: 'Escape cannot dismiss a pending request' })
    .toBeVisible();
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
  expect(
    dialog.element().contains(document.activeElement),
    'Shift+Tab from the first button still wraps inside the dialog after Escape',
  ).toBe(true);

  resolveResponse({
    rules: [
      { id: ruleIds[0], statusCode: 204 },
      { id: ruleIds[1], statusCode: 403, message: 'Forbidden to update this rule' },
    ],
  });
  await expect
    .element(
      dialog.getByRole('heading', { name: /Some alert rules were not confirmed disabled/ }),
      { message: 'Partial results stay open for review' },
    )
    .toBeVisible();

  const [resultHeaderClose, footerClose] = dialog
    .getByRole('button', { name: 'Close', exact: true })
    .all();
  resultHeaderClose.element().focus();
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
  await expect
    .element(footerClose, { message: 'Shift+Tab still wraps inside the results dialog' })
    .toHaveFocus();

  await userEvent.keyboard('{Escape}');
  await expect
    .element(dialog, { message: 'Escape dismisses the dialog after the request settles' })
    .not.toBeInTheDocument();
});

it('restores focus to Actions after dismissal without allowing activation during reconciliation', async () => {
  vi.mocked(alertManagementFetch).mockResolvedValueOnce({ rules: [] });
  const queryClient = new QueryClient();
  queryClient.setQueryData(getGetRulesQueryKey(), { data: { groups: [] } });
  queryClient.setQueryData(getGetAlertsQueryKey(), { data: { alerts: [] } });
  let finishRefresh!: () => void;
  const refresh = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  vi.spyOn(queryClient, 'invalidateQueries').mockReturnValue(refresh);
  await renderActions(AlertSource.Platform, 1, queryClient);

  const actions = page.getByRole('button', { name: 'Actions 1' });
  await actions.click();
  await page.getByRole('menuitem', { name: /^Disable/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Disable alert rules?' });
  await dialog.getByRole('button', { name: 'Disable 1 alert rule' }).click();
  await expect
    .element(dialog.getByRole('heading', { name: /No alert rules were confirmed disabled/ }), {
      message: 'The result is available before reconciliation completes',
    })
    .toBeVisible();
  await userEvent.keyboard('{Escape}');
  await expect
    .element(actions, { message: 'Focus returns to Actions while it is blocked' })
    .toHaveFocus();
  await expect
    .element(actions, { message: 'Actions is announced as unavailable while refreshing' })
    .toHaveAttribute('aria-disabled', 'true');
  await userEvent.keyboard('{Enter}');
  await expect
    .element(page.getByRole('menu'), { message: 'Enter does not open Actions while refreshing' })
    .not.toBeInTheDocument();

  finishRefresh();
  await expect
    .element(actions, { message: 'Actions is available after reconciliation' })
    .not.toHaveAttribute('aria-disabled');
  await userEvent.keyboard('{Enter}');
  await expect
    .element(page.getByRole('menu'), { message: 'Enter opens Actions after reconciliation' })
    .toBeVisible();
});

it('disables the Actions toggle when nothing is selected', async () => {
  await renderActions(AlertSource.Platform, 0);
  const actions = page.getByRole('button', { name: 'Actions' });
  await expect.element(actions, { message: 'An empty selection disables Actions' }).toBeDisabled();
  await expect
    .element(actions, { message: 'The toggle explains how to enable Actions' })
    .toHaveAccessibleDescription('Select at least one alert rule.');
  await expect
    .element(page.getByRole('menu'), { message: 'The disabled toggle has no open menu' })
    .not.toBeInTheDocument();
});

it('aligns the single described item with the toggle and dismisses the menu without opening the dialog', async () => {
  await renderActions(AlertSource.Platform);
  const actions = page.getByRole('button', { name: 'Actions 1' });
  await actions.click();

  const menu = page.getByRole('menu');
  await expect.element(menu, { message: 'The menu opens on click' }).toBeVisible();
  expect(menu.getByRole('menuitem').all(), 'Only Disable is offered').toHaveLength(1);
  const disable = menu.getByRole('menuitem', { name: /^Disable/ });
  const label = disable.getByText('Disable', { exact: true });
  const description = disable.getByText('Stop the rule from running and sending alerts.');
  await expect
    .element(description, { message: 'Disable has the mockup description' })
    .toBeVisible();
  expect(
    Number(getComputedStyle(label.element()).fontWeight),
    'Disable has a bold label',
  ).toBeGreaterThanOrEqual(600);
  expect(
    parseFloat(getComputedStyle(description.element()).fontSize),
    'The description is smaller than the label',
  ).toBeLessThan(parseFloat(getComputedStyle(label.element()).fontSize));
  expect(
    description.element().getBoundingClientRect().top,
    'The description is below the label',
  ).toBeGreaterThan(label.element().getBoundingClientRect().top);
  await expect
    .poll(
      () =>
        Math.abs(
          menu.element().closest('.pf-v6-c-menu')!.getBoundingClientRect().left -
            actions.element().getBoundingClientRect().left,
        ),
      { message: 'The menu and toggle have the same leading edge' },
    )
    .toBeLessThan(1);

  await userEvent.keyboard('{Escape}');
  await expect.element(menu, { message: 'Escape dismisses the menu' }).not.toBeInTheDocument();
  await actions.click();
  await page.getByRole('button', { name: 'Create a new alert rule' }).click();
  await expect
    .element(menu, { message: 'Clicking outside dismisses the menu' })
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole('dialog'), { message: 'Dismissal does not open confirmation' })
    .not.toBeInTheDocument();
});

it.each(['pointer', 'keyboard'] as const)(
  'explains why Disable is unavailable to %s users',
  async (input) => {
    await renderActions(AlertSource.User);
    const actions = page.getByRole('button', { name: 'Actions 1' });
    const disable = page.getByRole('menuitem', { name: /^Disable/ });
    if (input === 'pointer') {
      await actions.click();
      await disable.hover();
    } else {
      actions.element().focus();
      await userEvent.keyboard('{Enter}');
      await expect
        .element(disable, { message: 'The unavailable action can receive focus' })
        .toHaveFocus();
    }
    await expect
      .element(page.getByRole('tooltip'), {
        message: 'The selection restriction is discoverable',
      })
      .toHaveTextContent('Only platform alert rules can be disabled.');
    await userEvent.keyboard('{Enter}');
    await expect
      .element(page.getByRole('dialog', { name: 'Disable alert rules?' }), {
        message: 'Keyboard activation cannot bypass ineligibility',
      })
      .not.toBeInTheDocument();
  },
);
