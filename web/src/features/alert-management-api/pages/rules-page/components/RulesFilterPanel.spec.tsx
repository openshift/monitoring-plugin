/** @vitest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import { RulesFilterPanel } from '@/features/alert-management-api/pages/rules-page/components/RulesFilterPanel';
import * as ruleFilterOptions from '@/features/alert-management-api/pages/rules-page/utils/rule-filter-options';
import { defaultRuleFilters } from '@/features/alert-management-api/pages/rules-page/utils/rules';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/managed-object-factories';
import { createTestI18n } from '@/shared/test-utils/create-test-i18n';

it('updates severity using rule-specific controls and preserves other filters', () => {
  const onChange = vi.fn();
  const filters = { ...defaultRuleFilters, namespace: ['payments'] };
  render(
    <RulesFilterPanel
      rules={[makeManagedRule({ severity: 'critical' })]}
      filters={filters}
      onChange={onChange}
      onClose={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Filter critical rules' }));

  expect(onChange).toHaveBeenCalledWith({ ...filters, severity: ['critical'] });
});

it('keeps a selected scope active until another scope or All is chosen', () => {
  const onChange = vi.fn();
  const filters = { ...defaultRuleFilters, scope: ['Cluster'], severity: ['critical'] };
  render(
    <RulesFilterPanel
      rules={[makeManagedRule()]}
      filters={filters}
      onChange={onChange}
      onClose={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Cluster' }));

  expect(onChange).toHaveBeenLastCalledWith(filters);

  fireEvent.click(screen.getByRole('button', { name: 'Namespace' }));

  expect(onChange).toHaveBeenLastCalledWith({ ...filters, scope: ['Namespace'] });

  fireEvent.click(screen.getByRole('button', { name: 'All' }));

  expect(onChange).toHaveBeenLastCalledWith({ ...filters, scope: [] });
});

it('reuses options for filter changes and recomputes them for rules or translation changes', async () => {
  const i18n = await createTestI18n();
  i18n.addResource('fr', String(i18n.options.defaultNS), 'Filter rules', 'Filtrer les règles');
  const getOptions = vi.spyOn(ruleFilterOptions, 'getRuleFilterOptions');
  const props = {
    rules: [makeManagedRule()],
    filters: defaultRuleFilters,
    onChange: vi.fn(),
    onClose: vi.fn(),
  };
  const { rerender } = render(<RulesFilterPanel {...props} />, {
    wrapper: ({ children }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>,
  });
  expect(getOptions).toHaveBeenCalledTimes(1);

  rerender(
    <RulesFilterPanel {...props} filters={{ ...defaultRuleFilters, enablement: ['Enabled'] }} />,
  );
  expect(getOptions).toHaveBeenCalledTimes(1);

  const rules = [...props.rules, makeManagedRule({ namespace: 'payments' })];
  rerender(<RulesFilterPanel {...props} rules={rules} />);
  expect(getOptions).toHaveBeenCalledTimes(2);

  await act(async () => {
    await i18n.changeLanguage('fr');
  });
  expect(
    screen.queryByRole('heading', { name: 'Filtrer les règles' }),
    'The heading updates to French',
  ).not.toBeNull();
  expect(getOptions, 'Changing the language recomputes the filter options').toHaveBeenCalledTimes(
    3,
  );
  getOptions.mockRestore();
});
