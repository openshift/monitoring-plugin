import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { AlertRulesManagementPage } from '@/features/alert-management-api/pages/rules-page/RulesPage';
import { SilenceManagementCreatePage } from '@/features/alert-management-api/pages/silence-modify/SilenceModifyPages';
import { makeRule } from '@/features/alert-management-api/tests/utils/object-factories';
import { ALERT_RULES_PATH, SILENCES_PATH } from '@/features/alert-management-api/utils/urls';

const consoleFetchJSON = vi.hoisted(() => vi.fn());

const namespace = 'team-a';
const rules = Array.from({ length: 21 }, (_, index) => {
  const name = `Rule${String(index + 1).padStart(2, '0')}`;
  return makeRule({ id: name, name, labels: { service: 'api & worker', region: '' } });
});

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@openshift-console/dynamic-plugin-sdk/lib/api/common-types')),
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  consoleFetchJSON,
  DocumentTitle: () => null,
  k8sListItems: vi.fn(),
  ResourceIcon: () => null,
  Timestamp: () => null,
  useAccessReview: () => [true, false],
  useActiveNamespace: () => [namespace, vi.fn()],
}));

vi.mock('react-i18next', () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values?.[name] ?? name),
  }),
}));

vi.mock('react-redux', () => ({ useSelector: () => ({ username: 'admin' }) }));

vi.mock('@/shared/hooks/useMonitoring', () => ({
  useMonitoring: () => ({ prometheus: 'cmo', useAlertsTenancy: false, accessCheckLoading: false }),
}));

vi.mock('@/features/alert-management-api/hooks/useAlertManagementData', () => ({
  useAlertManagementData: () => ({
    data: { rules },
    rulesQuery: {},
    alertsQuery: {},
    silencesQuery: {},
  }),
}));

it('opens a prefilled silence without a page reload and returns to the same rules URL on Cancel', async () => {
  const search = '?name=rule&page=2&sort=name&sortDirection=desc';
  const router = createMemoryRouter(
    [
      { path: ALERT_RULES_PATH, element: <AlertRulesManagementPage /> },
      { path: `${SILENCES_PATH}/~new`, element: <SilenceManagementCreatePage /> },
    ],
    { initialEntries: [`${ALERT_RULES_PATH}${search}`] },
  );
  const result = await render(
    <QueryClientProvider client={new QueryClient()}>
      <div data-test="app-shell">
        <RouterProvider router={router} />
      </div>
    </QueryClientProvider>,
  );
  const shell = page.getByTestId('app-shell').element();
  const timeOriginMs = performance.timeOrigin;
  const ruleActions = page.getByRole('button', { name: 'Actions for Rule01' });

  await ruleActions.click();
  await page.getByRole('menuitem', { name: 'Silence alert rule' }).click();
  await expect.element(page.getByRole('heading', { name: 'Silence alert' })).toBeVisible();
  expect(router.state.location.pathname, 'The router should open the silence form').toBe(
    `${SILENCES_PATH}/~new`,
  );
  expect(
    page.getByTestId('app-shell').element(),
    'The original app shell should stay mounted',
  ).toBe(shell);
  expect(performance.timeOrigin, 'Opening the form must not reload the document').toBe(
    timeOriginMs,
  );

  await expect
    .element(page.getByRole('textbox', { name: 'Label value' }).first(), {
      message: 'Prefilling should preserve the literal service label',
    })
    .toHaveValue('api & worker');
  await expect
    .element(page.getByRole('textbox', { name: 'Label value' }).nth(2), {
      message: 'Only the service and rule name should appear; the empty region should be omitted',
    })
    .not.toBeInTheDocument();
  expect(consoleFetchJSON, 'Opening the form should not save a silence').not.toHaveBeenCalled();

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect
    .element(ruleActions, { message: 'Cancel should restore the same rule page' })
    .toBeVisible();
  expect(
    router.state.location,
    'Cancel should restore the original filters, sort, and page',
  ).toMatchObject({
    pathname: ALERT_RULES_PATH,
    search,
  });
  await result.unmount();
});
