/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';

import { useRuleDetailsSidebar } from '@/features/alert-management-api/pages/rules-page/hooks/useRuleDetailsSidebar';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/managed-object-factories';
import type { ManagedRule } from '@/features/alert-management-api/types/types';

const addToast = vi.hoisted(() => vi.fn());
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  useToast: () => ({ addToast }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const rules: ManagedRule[] = [
  makeManagedRule({ id: 'rid_match', name: 'MatchingRule' }),
  makeManagedRule({ id: 'rid_other', name: 'OtherRule' }),
];

function setup(rulesInList: ManagedRule[] | undefined, search: string) {
  return renderHook(
    () => ({ ...useRuleDetailsSidebar(rulesInList), search: useLocation().search }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={[`/monitoring/v2/management/alertrules${search}`]}>
          {children}
        </MemoryRouter>
      ),
    },
  );
}

beforeEach(() => addToast.mockReset());

it('selects the rule and preserves the list query state', () => {
  const { result } = setup(rules, '?alertRuleID=rid_match&severity=warning&page=2');

  expect(result.current.selectedRule?.name).toBe('MatchingRule');
  expect(addToast).not.toHaveBeenCalled();
  expect(new URLSearchParams(result.current.search).get('alertRuleID')).toBe('rid_match');
});

it('suppresses the missing-rule warning while rules are loading', () => {
  const { result } = setup(undefined, '?alertRuleID=missing&tab=1');

  expect(result.current.selectedRule).toBeUndefined();
  expect(addToast).not.toHaveBeenCalled();
  const params = new URLSearchParams(result.current.search);
  expect(params.get('alertRuleID')).toBe('missing');
  expect(params.get('tab')).toBe('1');
});

it('warns and clears rule selection parameters when the ID does not match', () => {
  const { result } = setup(rules, '?alertRuleID=missing&alertID=abc&tab=1&severity=warning');

  expect(result.current.selectedRule).toBeUndefined();
  expect(addToast).toHaveBeenCalledTimes(1);
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Alert rule not found' }));
  const params = new URLSearchParams(result.current.search);
  expect(params.has('alertRuleID')).toBe(false);
  expect(params.has('alertID')).toBe(false);
  expect(params.has('tab')).toBe(false);
  expect(params.get('severity')).toBe('warning');
});

it('clears the rule selection on close and keeps filters and sort', () => {
  const { result } = setup(rules, '?alertRuleID=rid_match&severity=warning&sort=name');

  act(() => result.current.closeRuleDetails());

  const params = new URLSearchParams(result.current.search);
  expect(params.has('alertRuleID')).toBe(false);
  expect(params.has('alertID')).toBe(false);
  expect(params.has('tab')).toBe(false);
  expect(params.get('severity')).toBe('warning');
  expect(params.get('sort')).toBe('name');
});
