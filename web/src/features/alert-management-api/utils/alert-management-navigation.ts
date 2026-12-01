import {
  ALERT_RULES_PATH,
  ALERTS_PATH,
  CREATE_ALERT_RULE_PATH,
  INCIDENTS_PATH,
  SILENCES_PATH,
} from '@/features/alert-management-api/utils/urls';

export const topLevelTabs = {
  alerts: {
    href: ALERTS_PATH,
    // t('Alerts')
    name: 'Alerts',
  },
  incidents: {
    href: INCIDENTS_PATH,
    // t('Incidents')
    name: 'Incidents',
  },
  management: {
    href: ALERT_RULES_PATH,
    // t('Management')
    name: 'Management',
  },
};

export const managementTabs = [
  {
    href: ALERT_RULES_PATH,
    // t('Alert rules')
    name: 'Alert rules',
  },
  {
    href: SILENCES_PATH,
    // t('Silences')
    name: 'Silences',
  },
];

// Nested pages get a section crumb plus their own leaf, matching the prototype's
// "Observe > ... > Management > Create alert rule" trail.
export const nestedPages = [
  {
    pathname: CREATE_ALERT_RULE_PATH,
    section: 'Management',
    sectionHref: managementTabs[0].href,
    leaf: 'Create alert rule',
  },
];

export const findNestedPage = (pathname: string) =>
  nestedPages.find((page) => page.pathname === pathname);

export const getActivePrimaryTab = (pathname: string) => {
  switch (pathname) {
    case topLevelTabs.alerts.href:
      return topLevelTabs.alerts;
    case topLevelTabs.incidents.href:
      return topLevelTabs.incidents;
    default:
      break;
  }
  // Prefix match keeps sub-routes highlighted under their section instead of
  // falling back to Alerts.
  if (pathname.startsWith(managementTabs[0].href)) {
    return managementTabs[0];
  }
  if (pathname.startsWith(managementTabs[1].href)) {
    return managementTabs[1];
  }
  return topLevelTabs.alerts;
};
