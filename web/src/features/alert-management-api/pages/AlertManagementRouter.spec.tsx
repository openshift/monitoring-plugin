/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import { MpCmoAlertManagementRouter } from '@/features/alert-management-api/pages/AlertManagementRouter';
import { CREATE_ALERT_RULE_PATH, SILENCES_PATH } from '@/features/alert-management-api/utils/urls';

// The router's default branch redirects to the alerts page, so an unhandled
// path looks like "the button does nothing" rather than a 404. These tests pin
// the routing table without dragging in the layout's data queries.
vi.mock('@/features/alert-management-api/components/layout/AlertManagementLayout', () => ({
  AlertManagementLayout: ({ children }: { children: React.ReactNode }) => (
    <div data-test="layout">{children}</div>
  ),
  AlertManagementChrome: ({ children }: { children: React.ReactNode }) => (
    <div data-test="chrome">{children}</div>
  ),
}));

vi.mock('@/shared/contexts/MonitoringContext', () => ({
  MonitoringProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/features/alert-management-api/pages/alerts-page/AlertsPage', () => ({
  AlertManagementAlertsPage: () => <h1>alerts page</h1>,
}));

vi.mock('@/features/alert-management-api/pages/rules-page/RulesPage', () => ({
  AlertRulesManagementPage: () => <h1>rules page</h1>,
}));

vi.mock('@/features/alert-management-api/pages/silences-page/SilencesManagementPage', () => ({
  SilencesManagementPage: () => <h1>silences page</h1>,
}));

vi.mock('@/features/incidents/pages/IncidentsPage', () => ({
  McpCmoAlertingPage: () => <h1>incidents page</h1>,
}));

vi.mock('@/features/alert-management-api/pages/create-alert-rule-page/CreateAlertRulePage', () => ({
  CreateAlertRulePage: () => <h1>create alert rule page</h1>,
}));

const renderAt = (pathname: string) =>
  render(
    <MemoryRouter initialEntries={[pathname]}>
      <MpCmoAlertManagementRouter />
    </MemoryRouter>,
  );

describe('AlertManagementRouter', () => {
  it('renders the create wizard at the ~new path', () => {
    renderAt(CREATE_ALERT_RULE_PATH);

    expect(screen.getByText('create alert rule page')).toBeDefined();
  });

  it('still renders the rules page at its own path', () => {
    renderAt('/monitoring/v2/management/alertrules');

    expect(screen.getByText('rules page')).toBeDefined();
  });

  it('renders the wizard without the list-data layout', () => {
    renderAt(CREATE_ALERT_RULE_PATH);

    expect(document.querySelector('[data-test="chrome"]')).not.toBeNull();
    expect(document.querySelector('[data-test="layout"]')).toBeNull();
  });

  it('renders the silences page at its own path', () => {
    renderAt(SILENCES_PATH);

    expect(
      screen.getByRole('heading', { name: 'silences page' }),
      'the silences route should render the silences list',
    ).toBeDefined();
  });

  it('keeps the list layout for the list pages', () => {
    renderAt('/monitoring/v2/management/alertrules');

    expect(document.querySelector('[data-test="layout"]')).not.toBeNull();
    expect(document.querySelector('[data-test="chrome"]')).toBeNull();
  });
});
