/** @vitest-environment jsdom */
import { Rule } from '@openshift-console/dynamic-plugin-sdk';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import { RuleActiveAlertsTab } from '@/features/alert-management-api/pages/rule-details/active-alerts-tab/RuleActiveAlertsTab';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/object-factories';
import { computeAlertFingerprint } from '@/shared/utils/alerts/alert-fingerprint';

const graph = vi.hoisted(() => vi.fn());
vi.mock('@/shared/components/AlertGraph', () => ({ AlertGraph: graph }));
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  Timestamp: ({ timestamp }: { timestamp: string }) => <span>{timestamp}</span>,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const alert = (
  description: string,
  labels: Record<string, string>,
  state: 'firing' | 'pending',
  value: string,
): Rule['alerts'][number] => ({
  activeAt: '2026-01-01T00:00:00Z',
  annotations: { description },
  labels: { alertname: description, ...labels },
  state: state as Rule['alerts'][number]['state'],
  value,
});

const zulu = alert('Zulu alert', { pod: 'zulu' }, 'firing', '2');
const alpha = alert('Alpha alert', { pod: 'alpha' }, 'pending', '1');

const rule = makeManagedRule({
  id: 'rid_1',
  query: 'up == 0',
  duration: 600,
  alerts: [zulu, alpha],
});

beforeEach(() => {
  graph.mockReset();
  graph.mockReturnValue(<div>Rule expression graph</div>);
});

it('passes the rule expression and duration to the timeline', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={rule} />
    </MemoryRouter>,
  );

  expect(screen.getByText('Alerts timeline')).toBeDefined();
  expect(graph.mock.calls.at(-1)?.[0]).toEqual(
    expect.objectContaining({ query: 'up == 0', ruleDuration: 600, filterLabels: undefined }),
  );
});

it('lists active alerts sorted by description with links to their details', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={rule} />
    </MemoryRouter>,
  );

  const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
  expect(rows[0]!.textContent).toContain('Alpha alert');
  expect(rows[1]!.textContent).toContain('Zulu alert');

  const params = new URL(rows[0]!.querySelector('a')!.href, 'http://localhost').searchParams;
  expect(params.get('alertRuleID')).toBe('rid_1');
  expect(params.get('alertID')).toBe(computeAlertFingerprint(alpha.labels));
});

it('shows an empty state instead of the table when the rule has no active alerts', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={makeManagedRule({ alerts: [] })} />
    </MemoryRouter>,
  );

  expect(screen.getByText('No active alerts')).toBeDefined();
  expect(screen.queryByRole('table')).toBeNull();
});
