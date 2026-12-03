import { DataTestIDs } from '@/shared/constants/data-test';

describe('Alert rule details panel', { tags: ['@alerting'] }, () => {
  before(() => {
    // The local auth-disabled console has no login page.
    if (`${Cypress.env('AUTH_DISABLED')}` !== 'true') {
      cy.login();
    }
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

    panel().within(() => cy.contains('button[role="tab"]', 'YAML').click());
    cy.location('search').should('include', 'tab=2');
    panel().within(() => cy.contains('code', 'apiVersion:').should('be.visible'));

    panel().within(() => cy.get('button[aria-label="Close panel"]').click());
    cy.location('search').should('not.include', 'alertRuleID=');
    cy.get('table').should('be.visible');
  });
});
