import { DataTestIDs } from '@/shared/constants/data-test';

describe('Alert rule details panel', { tags: ['@alerting'] }, () => {
  before(() => {
    // The local development console runs with auth disabled, so there is no login to restore.
    if (`${Cypress.env('AUTH_DISABLED')}` === 'true') {
      return;
    }
    cy.ensureMonitoringPlugin();
  });

  beforeEach(() => {
    cy.visit('/monitoring/v2/management/alertrules');
  });

  it('opens from the rules table, switches tabs, and closes', () => {
    const panel = () => cy.get(`[data-testid="${DataTestIDs.PageWithSidepanel.Panel}"]`);

    cy.get('table tbody tr a').first().click();
    panel().within(() => {
      cy.contains('h2', 'Alert rule details').should('be.visible');
      cy.contains('button[role="tab"]', 'Details').should('have.attr', 'aria-selected', 'true');
      cy.contains('Alert scope').should('be.visible');
    });
    cy.location('search').should('include', 'alertRuleID=');

    panel().within(() => cy.contains('button[role="tab"]', 'Active alerts').click());
    cy.location('search').should('include', 'tab=1');
    panel().within(() => cy.contains('Alerts timeline').should('be.visible'));

    // The selected rule may have no active alerts; in that case only the empty state is shown.
    cy.get('body').then(($body) => {
      const alertItems = `.pf-v6-c-data-list__item`;
      if (
        $body.find(`[data-testid="${DataTestIDs.PageWithSidepanel.Panel}"] ${alertItems}`)
          .length === 0
      ) {
        cy.log('Selected rule has no active alerts; skipping expandable list assertions');
        return;
      }

      const firstAlert = () =>
        cy.get(`[data-testid="${DataTestIDs.PageWithSidepanel.Panel}"] ${alertItems}`).first();
      firstAlert().find('button[aria-expanded]').should('have.attr', 'aria-expanded', 'false');
      firstAlert().find('button[aria-expanded]').click();
      firstAlert().find('button[aria-expanded]').should('have.attr', 'aria-expanded', 'true');
      firstAlert().contains('Name').should('be.visible');
      firstAlert()
        .contains('a', 'View alert details')
        .should('have.attr', 'href')
        .and('include', 'alertRuleID=');
    });

    panel().within(() => cy.contains('button[role="tab"]', 'YAML').click());
    cy.location('search').should('include', 'tab=2');
    panel().within(() => cy.contains('code', 'apiVersion:').should('be.visible'));

    panel().within(() => cy.get('button[aria-label="Close panel"]').click());
    cy.location('search').should('not.include', 'alertRuleID=');
    cy.get('table').should('be.visible');
  });
});
