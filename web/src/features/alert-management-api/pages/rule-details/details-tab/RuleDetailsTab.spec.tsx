/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';

import { RuleDetailsTab } from '@/features/alert-management-api/pages/rule-details/details-tab/RuleDetailsTab';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  ResourceIcon: () => <span>AR</span>,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const fullRule = makeManagedRule({
  name: 'HighCPU',
  query: 'up == 0',
  duration: 60,
  source: 'user',
  scope: 'Cluster',
  component: 'etcd',
  labels: {
    alertname: 'HighCPU',
    severity: 'critical',
    team: 'platform',
    openshift_io_alert_rule_component: 'etcd',
    openshift_io_prometheus_rule_name: 'user-rules',
  },
  annotations: {
    description: 'The CPU usage is too high.',
    summary: 'High CPU usage',
    runbook_url: 'https://example.com/runbook',
  },
});

it('renders every field for a rule with annotations, labels, and a PrometheusRule', () => {
  render(<RuleDetailsTab rule={fullRule} />);

  expect(screen.getByText('HighCPU')).toBeDefined();
  expect(screen.getByText('The CPU usage is too high.')).toBeDefined();
  expect(screen.getByText('High CPU usage')).toBeDefined();
  expect(screen.getByText('User')).toBeDefined();
  expect(screen.getByText('Cluster')).toBeDefined();
  expect(screen.getByText('Component')).toBeDefined();
  expect(screen.getByText('etcd')).toBeDefined();
  expect(screen.getByText('team')).toBeDefined();
  expect(screen.getByText('platform')).toBeDefined();
  expect(screen.queryByText('alertname')).toBeNull();
  expect(screen.queryByText('openshift_io_alert_rule_component')).toBeNull();
  expect(screen.getByText('Critical')).toBeDefined();
  expect(screen.getByText('up == 0')).toBeDefined();
  expect(screen.getByText('1m')).toBeDefined();
  expect(screen.getByRole('link', { name: /example\.com\/runbook/ })).toBeDefined();
  expect(screen.getByText('PrometheusRule')).toBeDefined();
  expect(screen.getByText('user-rules')).toBeDefined();
});

it('hides absent annotations and PrometheusRule while rendering the remaining fields', () => {
  render(
    <RuleDetailsTab
      rule={makeManagedRule({
        name: 'BareRule',
        duration: 0,
        labels: { team: 'platform' },
        annotations: {},
      })}
    />,
  );

  expect(screen.getByText('BareRule')).toBeDefined();
  expect(screen.queryByText('Description')).toBeNull();
  expect(screen.queryByText('Summary')).toBeNull();
  expect(screen.queryByText('Runbook')).toBeNull();
  expect(screen.queryByText('PrometheusRule')).toBeNull();
  expect(screen.getByText('team')).toBeDefined();
  expect(screen.getByText('-')).toBeDefined();
});
