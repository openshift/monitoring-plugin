import { DataTestIDs } from '@/shared/constants/data-test';

import { commonPages } from './common';
import { nav } from './nav';

// Keep in sync with OverviewPage
const OVERVIEW_INFO_ALERT_DISMISSED = 'monitoring/overview/info-alert-dismissed';
export const OVERVIEW_PAGE_TITLE = 'Observability services';

export type OverviewSummaryStatId = 'capabilities-enabled' | 'operators-installed';

/** Capabilities rendered in the "Capabilities" section. */
export type OverviewCapabilityId =
  | 'default-monitoring'
  | 'monitoring'
  | 'logging'
  | 'distributed-tracing'
  | 'dashboards'
  | 'network-observability'
  | 'signal-correlation'
  | 'incident-detection';

export const CAPABILITY_IDS: OverviewCapabilityId[] = [
  'default-monitoring',
  'monitoring',
  'logging',
  'distributed-tracing',
  'dashboards',
  'network-observability',
  'signal-correlation',
  'incident-detection',
];

export const CAPABILITY_CARD_PREFIX = DataTestIDs.OverviewPage.CapabilityCard;

/** The status label shown in the header of every capability card. */
const CAPABILITY_STATUS_LABELS = ['Ready', 'Partial setup', 'Installing', 'Failed', 'Not set up'];

export const overview = {
  elements: {
    summarySection: () => cy.byTestID(DataTestIDs.OverviewPage.SummarySection),
    summaryStat: (statId: OverviewSummaryStatId) =>
      cy.byTestID(`${DataTestIDs.OverviewPage.SummaryStat}-${statId}`),
    summaryStatCount: (statId: OverviewSummaryStatId) =>
      cy.byTestID(`${DataTestIDs.OverviewPage.SummaryStatCount}-${statId}`),
    capabilitiesSection: () => cy.byTestID(DataTestIDs.OverviewPage.CapabilitiesSection),
    capabilitiesSearch: () =>
      cy.byTestID(DataTestIDs.OverviewPage.CapabilitiesSearch).find('input'),
    capabilitiesNoResults: () => cy.byTestID(DataTestIDs.OverviewPage.CapabilitiesNoResults),
    capabilityCard: (capabilityId: OverviewCapabilityId) =>
      cy.byTestID(`${CAPABILITY_CARD_PREFIX}-${capabilityId}`),
    capabilityCards: () => cy.get(`[data-test^="${CAPABILITY_CARD_PREFIX}-"]`),
    capabilitiesSectionCards: () =>
      overview.elements.capabilitiesSection().find(`[data-test^="${CAPABILITY_CARD_PREFIX}-"]`),
  },

  goTo: () => {
    cy.log('overview.goTo');
    nav.sidenav.clickNavLink(['Observe', OVERVIEW_PAGE_TITLE]);
    commonPages.titleShouldHaveText(OVERVIEW_PAGE_TITLE);
  },

  clearInfoAlertDismissed: () => {
    cy.log('overview.clearInfoAlertDismissed');
    cy.window().then((win) => {
      win.localStorage.removeItem(OVERVIEW_INFO_ALERT_DISMISSED);
    });
  },

  /**
   * Waits for every section to finish watching cluster resources. The summary cards
   * only mount once the watches resolve, so their presence is the readiness signal.
   */
  shouldBeLoaded: () => {
    cy.log('overview.shouldBeLoaded');
    commonPages.titleShouldHaveText(OVERVIEW_PAGE_TITLE);
    overview.elements.summarySection().scrollIntoView().should('be.visible');
    cy.waitUntil(
      () =>
        Cypress.$(`[data-test="${DataTestIDs.OverviewPage.InstalledLoading}"]`).length === 0 &&
        Cypress.$(`[data-test="${DataTestIDs.OverviewPage.SummaryStat}-capabilities-enabled"]`)
          .length > 0,
      {
        timeout: 60000,
        interval: 500,
        errorMsg: 'Observability services page should finish loading within 60 seconds',
      },
    );
  },

  /** Enabled count plus the breakdown must equal the number of capabilities. */
  assertCapabilitiesEnabledCard: () => {
    cy.log('overview.assertCapabilitiesEnabledCard');
    const total = CAPABILITY_IDS.length;
    overview.elements
      .summaryStat('capabilities-enabled')
      .scrollIntoView()
      .should('be.visible')
      .and('contain.text', 'Capabilities enabled')
      // Read count and breakdown from one DOM snapshot so a mid-check change can't skew the sum.
      .should((stat) => {
        const $stat = Cypress.$(stat);
        const enabled = Number(
          $stat
            .find(`[data-test="${DataTestIDs.OverviewPage.SummaryStatCount}-capabilities-enabled"]`)
            .text()
            .trim(),
        );
        const match = $stat
          .text()
          .match(/(\d+) in progress · (\d+) failed · (\d+) available to set up/);
        expect(match, 'capabilities enabled breakdown').to.not.equal(null);
        const [, inProgress, failed, notSetUp] = match.map(Number);
        expect(enabled + inProgress + failed + notSetUp).to.equal(total);
      });
  },

  assertOperatorsInstalledCard: () => {
    cy.log('overview.assertOperatorsInstalledCard');
    overview.elements
      .summaryStat('operators-installed')
      .scrollIntoView()
      .should('be.visible')
      .and('contain.text', 'Operator installations')
      .invoke('text')
      .should('match', /\d+/)
      .and('match', /\d+ installed · \d+ installing · \d+ failed|No operators installed/);
  },

  /** Status depends on cluster state, so only the card shape is asserted. */
  assertCapabilityCard: (capabilityId: OverviewCapabilityId, title: string) => {
    cy.log(`overview.assertCapabilityCard - ${capabilityId}`);
    overview.elements
      .capabilityCard(capabilityId)
      .scrollIntoView()
      .should('be.visible')
      .and('contain.text', title)
      .within(() => {
        cy.get('.pf-v6-c-label')
          .should('have.length', 1)
          .invoke('text')
          .then((labelText) => {
            expect(CAPABILITY_STATUS_LABELS, `status label of '${capabilityId}'`).to.include(
              labelText.trim(),
            );
          });
        cy.contains('a', 'Learn more').should('have.attr', 'href').and('include', 'http');
      });
  },

  assertNoActionLinks: (capabilityId: OverviewCapabilityId) => {
    cy.log(`overview.assertNoActionLinks - ${capabilityId}`);
    overview.elements.capabilityCard(capabilityId).within(() => {
      ['Install', 'Configure'].forEach((action) => {
        cy.contains('a', action).should('not.exist');
      });
    });
  },

  expandAllRequirements: () => {
    cy.log('overview.expandAllRequirements');
    cy.get('body').then(($body) => {
      const toggles = $body
        .find('button')
        .filter((_, el) => (el.textContent || '').trim() === 'Show requirements');
      if (toggles.length) {
        cy.wrap(toggles).click({ multiple: true });
      }
    });
  },

  clickFirstInstallLink: (): Cypress.Chainable<boolean> => {
    overview.expandAllRequirements();
    return cy.get('body').then(($body) => {
      const installLinks = $body
        .find('a')
        .filter((_, el) => (el.textContent || '').trim() === 'Install');
      if (!installLinks.length) {
        cy.log('Skipping install navigation - every required operator is installed');
        return cy.wrap(false);
      }
      return cy
        .wrap(installLinks.first())
        .click()
        .then(() => true);
    });
  },

  clickMonitoringFeatureConfigureLink: (): Cypress.Chainable<boolean> => {
    overview.expandAllRequirements();
    return cy.get('body').then(($body) => {
      const configureLinks = $body.find('a').filter((_, el) => {
        const text = (el.textContent || '').trim();
        const href = el.getAttribute('href') || '';
        return text === 'Configure' && href.endsWith('/UIPlugin/monitoring/yaml');
      });
      if (!configureLinks.length) {
        cy.log('Skipping enable navigation - every required feature is enabled');
        return cy.wrap(false);
      }
      return cy
        .wrap(configureLinks.first())
        .click()
        .then(() => true);
    });
  },
};
