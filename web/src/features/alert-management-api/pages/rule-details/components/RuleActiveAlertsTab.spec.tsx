/** @vitest-environment jsdom */
import { Rule } from '@openshift-console/dynamic-plugin-sdk';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import { RuleActiveAlertsTab } from '@/features/alert-management-api/pages/rule-details/components/RuleActiveAlertsTab';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/managed-object-factories';
import { fixtureTimeIso } from '@/shared/test-utils/fixture-time';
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
  activeAt: fixtureTimeIso,
  annotations: { description },
  labels: { alertname: description, ...labels },
  state: state as Rule['alerts'][number]['state'],
  value,
});

const zulu = alert('Zulu alert', { pod: 'zulu' }, 'firing', '2');
const alpha = alert('Alpha alert', { pod: 'alpha', resource: 'node-alpha' }, 'pending', '1');

const rule = makeManagedRule({
  id: 'rid_1',
  name: 'Example',
  query: 'up == 0',
  duration: 600,
  alerts: [zulu, alpha],
});

const activeAlertDetailsLink = (href: string) => {
  const url = new URL(href, 'http://localhost');
  return { path: url.pathname, params: url.searchParams };
};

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

it('lists alerts sorted by description with every alert collapsed', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={rule} />
    </MemoryRouter>,
  );

  const items = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(items[0]!.textContent).toContain('Alpha alert');
  expect(items[1]!.textContent).toContain('Zulu alert');
  expect(items[0]!.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('link', { name: 'View alert details' })).toBeNull();
});

it('expands an alert with its details and a link to the alerts page', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={rule} />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Alpha alert' }));

  const item = within(screen.getByRole('list')).getAllByRole('listitem')[0]!;
  expect(item.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
  expect(within(item).getByText('Name')).toBeDefined();
  expect(within(item).getByText('Example')).toBeDefined();
  expect(within(item).getByText('Pending')).toBeDefined();
  expect(within(item).getByText('1')).toBeDefined();
  expect(within(item).getByText('Resource')).toBeDefined();
  expect(within(item).getByText('node-alpha')).toBeDefined();

  const link = within(item).getByRole('link', { name: 'View alert details' });
  const { path, params } = activeAlertDetailsLink(link.getAttribute('href')!);
  expect(path).toBe('/monitoring/v2/alerts');
  expect(params.get('alertRuleID')).toBe('rid_1');
  expect(params.get('alertID')).toBe(computeAlertFingerprint(alpha.labels));
});

it('keeps expanded alerts independent and collapses them again', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={rule} />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Alpha alert' }));
  fireEvent.click(screen.getByRole('button', { name: 'Zulu alert' }));
  expect(screen.getAllByRole('link', { name: 'View alert details' })).toHaveLength(2);

  fireEvent.click(screen.getByRole('button', { name: 'Alpha alert' }));
  const items = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(items[0]!.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
  expect(items[1]!.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getAllByRole('link', { name: 'View alert details' })).toHaveLength(1);
});

it('hides the Resource field when the alert does not report one', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={rule} />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Zulu alert' }));

  const item = within(screen.getByRole('list')).getAllByRole('listitem')[1]!;
  expect(within(item).queryByText('Resource')).toBeNull();
  expect(within(item).getByText('Firing')).toBeDefined();
  expect(within(item).getByText('2')).toBeDefined();
});

it('shows an empty state instead of the list when the rule has no active alerts', () => {
  render(
    <MemoryRouter>
      <RuleActiveAlertsTab rule={makeManagedRule({ alerts: [] })} />
    </MemoryRouter>,
  );

  expect(screen.getByText('No active alerts')).toBeDefined();
  expect(screen.queryByRole('list')).toBeNull();
});
