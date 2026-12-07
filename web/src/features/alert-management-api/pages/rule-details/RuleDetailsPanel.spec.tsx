/** @vitest-environment jsdom */
import { Rule } from '@openshift-console/dynamic-plugin-sdk';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import { RuleDetailsPanel } from '@/features/alert-management-api/pages/rule-details/RuleDetailsPanel';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

vi.mock('@/shared/components/AlertGraph', () => ({
  AlertGraph: () => <div>Rule expression graph</div>,
}));
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  ResourceIcon: () => <span>AR</span>,
  Timestamp: ({ timestamp }: { timestamp: string }) => <span>{timestamp}</span>,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const rule = makeManagedRule({
  id: 'rid_1',
  name: 'HighCPU',
  query: 'up == 0',
  duration: 60,
  source: 'user',
  groupName: 'user-defined-rules',
  labels: {
    alertname: 'HighCPU',
    severity: 'critical',
    team: 'platform',
    openshift_io_prometheus_rule_name: 'user-rules',
    openshift_io_prometheus_rule_namespace: 'production',
  },
  annotations: { description: 'The CPU usage is too high.' },
  alerts: [
    {
      activeAt: '2026-01-01T00:00:00Z',
      annotations: { description: 'Pod is hot' },
      labels: { alertname: 'HighCPU', pod: 'api-1' },
      state: 'firing' as Rule['alerts'][number]['state'],
      value: '1',
    },
  ],
});

function Location() {
  return <output data-testid="query">{useLocation().search}</output>;
}

function renderPanel(search = '', panelRule: ManagedRule = rule) {
  return render(
    <MemoryRouter initialEntries={[`/monitoring/v2/management/alertrules${search}`]}>
      <QueryParamProvider adapter={ReactRouter7Adapter}>
        <RuleDetailsPanel rule={panelRule} />
        <Location />
      </QueryParamProvider>
    </MemoryRouter>,
  );
}

it('selects the Details tab by default', () => {
  renderPanel('?alertRuleID=rid_1');

  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('tab', { name: 'Active alerts' })).toBeDefined();
  expect(screen.getByRole('tab', { name: 'YAML' })).toBeDefined();
  expect(screen.getByText('PrometheusRule')).toBeDefined();
});

it('switches to Active alerts and persists the tab without dropping the selection', () => {
  renderPanel('?alertRuleID=rid_1&severity=critical');

  fireEvent.click(screen.getByRole('tab', { name: 'Active alerts' }));

  expect(screen.getByText('Alerts timeline')).toBeDefined();
  expect(screen.getByText('Pod is hot')).toBeDefined();
  const params = new URLSearchParams(screen.getByTestId('query').textContent!);
  expect(params.get('tab')).toBe('1');
  expect(params.get('alertRuleID')).toBe('rid_1');
  expect(params.get('severity')).toBe('critical');
});

it('shows the generated YAML and restores the YAML tab from the URL', () => {
  const { unmount } = renderPanel('?alertRuleID=rid_1');

  fireEvent.click(screen.getByRole('tab', { name: 'YAML' }));

  expect(screen.getByRole('heading', { name: 'YAML' })).toBeDefined();
  const yaml = Array.from(document.querySelectorAll('code'))
    .map((code) => code.textContent ?? '')
    .find((text) => text.includes('apiVersion:'))!;
  expect(yaml).toContain('apiVersion: monitoring.coreos.com/v1');
  expect(yaml).toContain('kind: PrometheusRule');
  expect(yaml).toContain('alert: HighCPU');
  expect(new URLSearchParams(screen.getByTestId('query').textContent!).get('tab')).toBe('2');

  unmount();
  renderPanel('?alertRuleID=rid_1&tab=2');
  expect(screen.getByRole('tab', { name: 'YAML' }).getAttribute('aria-selected')).toBe('true');
  expect(
    Array.from(document.querySelectorAll('code')).some((code) =>
      code.textContent?.includes('alert: HighCPU'),
    ),
  ).toBe(true);
});

it('shows the YAML tab with an explicit warning when the owning PrometheusRule is unknown', () => {
  renderPanel(
    '?alertRuleID=rid_1&tab=2',
    makeManagedRule({ source: 'user', labels: { severity: 'critical' } }),
  );

  expect(screen.getByRole('tab', { name: 'YAML' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByText('Owning PrometheusRule unknown')).toBeDefined();
});

it('shows no warning for platform rules without an owning AlertingRule name', () => {
  renderPanel(
    '?alertRuleID=rid_1&tab=2',
    makeManagedRule({ source: 'platform', labels: { severity: 'critical' } }),
  );

  expect(screen.getByRole('tab', { name: 'YAML' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByText('Owning PrometheusRule unknown')).toBeNull();
});
