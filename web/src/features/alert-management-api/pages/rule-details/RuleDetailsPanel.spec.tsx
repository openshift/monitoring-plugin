/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { load } from 'js-yaml';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import { RuleDetailsPanel } from '@/features/alert-management-api/pages/rule-details/RuleDetailsPanel';
import { toManagedRule } from '@/features/alert-management-api/pages/rules-page/utils/rules';
import { getMockAlertingRulesResponse } from '@/features/alert-management-api/tests/fixtures/mock-responses';
import { testRules } from '@/features/alert-management-api/tests/fixtures/rules-test-data';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

vi.mock('@/shared/components/AlertGraph', () => ({
  AlertGraph: () => <div>Rule expression graph</div>,
}));
const watch = vi.hoisted(() => vi.fn());
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  ResourceIcon: () => <span>AR</span>,
  Timestamp: ({ timestamp }: { timestamp: string }) => <span>{timestamp}</span>,
  useK8sWatchResource: watch,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const rule = toManagedRule(testRules.find(({ name }) => name === 'ServiceUnavailable')!);

const prometheusRule = {
  apiVersion: 'monitoring.coreos.com/v1',
  kind: 'PrometheusRule',
  metadata: {
    name: rule.prometheusRuleName,
    namespace: rule.namespace,
    resourceVersion: '42',
    managedFields: [{ manager: 'kubectl' }],
  },
  spec: {
    groups: [
      {
        name: rule.prometheusRuleName,
        rules: getMockAlertingRulesResponse()
          .filter(
            ({ labels }) =>
              labels.openshift_io_prometheus_rule_name === rule.prometheusRuleName &&
              labels.openshift_io_prometheus_rule_namespace === rule.namespace,
          )
          .map(({ name, query }) => ({ alert: name, expr: query })),
      },
    ],
  },
};

beforeEach(() => watch.mockReturnValue([prometheusRule, true, undefined]));

function Location() {
  return <output data-testid="query">{useLocation().search}</output>;
}

function renderPanel(search = '') {
  return render(
    <MemoryRouter initialEntries={[`/monitoring/v2/management/alertrules${search}`]}>
      <QueryParamProvider adapter={ReactRouter7Adapter}>
        <RuleDetailsPanel rule={rule} />
        <Location />
      </QueryParamProvider>
    </MemoryRouter>,
  );
}

it('selects the Details tab by default', () => {
  renderPanel(`?alertRuleID=${rule.id}`);

  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('tab', { name: 'Active alerts' })).toBeDefined();
  expect(screen.getByRole('tab', { name: 'YAML' })).toBeDefined();
  expect(screen.getByText('PrometheusRule')).toBeDefined();
});

it('switches to Active alerts and persists the tab without dropping the selection', () => {
  renderPanel(`?alertRuleID=${rule.id}&severity=critical`);

  fireEvent.click(screen.getByRole('tab', { name: 'Active alerts' }));

  expect(screen.getByText('Alerts timeline')).toBeDefined();
  expect(screen.getByRole('button', { name: rule.alerts[0]!.labels.alertname })).toBeDefined();
  const params = new URLSearchParams(screen.getByTestId('query').textContent!);
  expect(params.get('tab')).toBe('1');
  expect(params.get('alertRuleID')).toBe(rule.id);
  expect(params.get('severity')).toBe('critical');
});

const yamlText = () =>
  Array.from(document.querySelectorAll('code'))
    .map((code) => code.textContent ?? '')
    .find((text) => text.includes('apiVersion:'));

it('shows the fetched owning resource as YAML and restores the YAML tab from the URL', () => {
  const { unmount } = renderPanel(`?alertRuleID=${rule.id}`);

  fireEvent.click(screen.getByRole('tab', { name: 'YAML' }));

  expect(screen.getByRole('heading', { name: 'YAML' })).toBeDefined();
  expect(load(yamlText()!)).toEqual({
    ...prometheusRule,
    metadata: { name: rule.prometheusRuleName, namespace: rule.namespace, resourceVersion: '42' },
  });
  expect(new URLSearchParams(screen.getByTestId('query').textContent!).get('tab')).toBe('2');

  unmount();
  renderPanel(`?alertRuleID=${rule.id}&tab=2`);
  expect(screen.getByRole('tab', { name: 'YAML' }).getAttribute('aria-selected')).toBe('true');
  expect(yamlText()).toContain(`alert: ${rule.name}`);
});

it.each([
  ['the owning resource is unknown', [undefined, true, undefined]],
  ['the owning resource is still loading', [{}, false, undefined]],
  ['the owning resource cannot be fetched', [{}, true, new Error('Forbidden')]],
])('hides the YAML tab and falls back to Details when %s', (_case, result) => {
  watch.mockReturnValue(result);

  renderPanel(`?alertRuleID=${rule.id}&tab=2`);

  expect(screen.queryByRole('tab', { name: 'YAML' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('true');
  expect(yamlText()).toBeUndefined();
});
