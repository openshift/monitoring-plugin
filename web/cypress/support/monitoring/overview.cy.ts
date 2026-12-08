import {
  CAPABILITY_CARD_PREFIX,
  CAPABILITY_IDS,
  overview,
  OVERVIEW_PAGE_TITLE,
} from '../../views/overview';

export interface PerspectiveConfig {
  name: string;
  beforeEach?: () => void;
}

const CAPABILITY_TITLES: Record<string, string> = {
  'default-monitoring': 'Default Monitoring',
  monitoring: 'User defined monitoring',
  logging: 'Logging',
  'distributed-tracing': 'Distributed tracing',
  dashboards: 'Dashboards',
  'network-observability': 'Network observability',
  'signal-correlation': 'Signal correlation',
  'incident-detection': 'Incident detection',
};

export function runAllOverviewTests(perspective: PerspectiveConfig) {
  testOverviewPageChrome(perspective);
  testOverviewStackSummary(perspective);
  testOverviewCapabilityCatalog(perspective);
  testOverviewCapabilitySearch(perspective);
}

export function testOverviewPageChrome(perspective: PerspectiveConfig) {
  it(`${perspective.name} perspective - Observability services page chrome`, () => {
    cy.log('1.1 Navigate to Observability services and verify the page header');
    overview.goTo();
    overview.shouldBeLoaded();
    cy.contains(
      'Manage observability capabilities and access cluster tools for metrics, logs, and traces.',
    )
      .scrollIntoView()
      .should('be.visible');

    cy.log('1.2 Verify the header summary indicators and the capabilities section are present');
    overview.elements.summarySection().scrollIntoView().should('be.visible');
    overview.elements.capabilitiesSection().scrollIntoView().should('be.visible');
    cy.contains('h2', 'Capabilities').scrollIntoView().should('be.visible');

    cy.log(`Verified: ${OVERVIEW_PAGE_TITLE} page loads with summary and capabilities`);
  });
}

export function testOverviewStackSummary(perspective: PerspectiveConfig) {
  it(`${perspective.name} perspective - Observability services stack summary`, () => {
    cy.log('3.1 Navigate and wait for the resource watches to resolve');
    overview.goTo();
    overview.shouldBeLoaded();

    cy.log('3.2 Verify the capabilities enabled card counts against the full catalog');
    overview.assertCapabilitiesEnabledCard();

    cy.log('3.3 Verify the operator installations card reports a count and an install breakdown');
    overview.assertOperatorsInstalledCard();

    cy.log('Verified: stack summary cards render counts for the whole capability catalog');
  });
}

export function testOverviewCapabilityCatalog(perspective: PerspectiveConfig) {
  it(`${perspective.name} perspective - Observability services capability catalog`, () => {
    cy.log('4.1 Navigate and wait for the resource watches to resolve');
    overview.goTo();
    overview.shouldBeLoaded();

    cy.log('4.2 Verify every capability renders exactly once in the capabilities section');
    CAPABILITY_IDS.forEach((capabilityId) => {
      overview.elements.capabilityCard(capabilityId).should('have.length', 1);
      overview.assertCapabilityCard(capabilityId, CAPABILITY_TITLES[capabilityId]);
    });
    overview.elements.capabilitiesSectionCards().should('have.length', CAPABILITY_IDS.length);

    cy.log('4.3 Verify a Ready capability offers no remediation links');
    overview.elements.capabilityCards().each(($card) => {
      const capabilityId = ($card.attr('data-test') || '').replace(
        `${CAPABILITY_CARD_PREFIX}-`,
        '',
      );
      if ($card.find('.pf-v6-c-label').text().trim() === 'Ready') {
        overview.assertNoActionLinks(
          capabilityId as Parameters<typeof overview.assertNoActionLinks>[0],
        );
      }
    });

    cy.log('4.4 Follow an Install link into the OperatorHub catalog when one is offered');
    overview.clickFirstInstallLink().then((navigated) => {
      if (navigated) {
        cy.url().should('include', '/catalog');
      }
    });

    cy.log('4.5 Follow a Configure link to the monitoring UIPlugin YAML when one is offered');
    overview.goTo();
    overview.shouldBeLoaded();
    overview.clickMonitoringFeatureConfigureLink().then((navigated) => {
      if (navigated) {
        cy.url().should('match', /UIPlugin\/monitoring\/yaml$/);
      }
    });

    cy.log('Verified: capability catalog, status labels, and remediation links');
  });
}

export function testOverviewCapabilitySearch(perspective: PerspectiveConfig) {
  it(`${perspective.name} perspective - Observability services capability search`, () => {
    cy.log('5.1 Navigate and wait for the resource watches to resolve');
    overview.goTo();
    overview.shouldBeLoaded();

    cy.log('5.2 Search by title and verify only the matching card stays visible');
    overview.elements.capabilitiesSearch().scrollIntoView().type('Network observability');
    overview.elements.capabilitiesSectionCards().should('have.length', 1);
    overview.elements.capabilityCard('network-observability').should('be.visible');

    cy.log('5.3 Search for a term with no match and verify the empty state');
    overview.elements.capabilitiesSearch().clear().type('no-such-capability');
    overview.elements.capabilitiesSectionCards().should('not.exist');
    overview.elements.capabilitiesNoResults().should('be.visible');

    cy.log('5.4 Clear the search and verify every card is back');
    cy.contains('button', 'Clear search').click();
    overview.elements.capabilitiesSectionCards().should('have.length', CAPABILITY_IDS.length);

    cy.log('Verified: capability search filters cards and recovers from no results');
  });
}
