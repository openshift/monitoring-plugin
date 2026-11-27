export const topLevelTabs = {
  alerts: {
    href: '/monitoring/v2/alerts',
    // t('Alerts')
    name: 'Alerts',
  },
  incidents: {
    href: '/monitoring/v2/incidents',
    // t('Incidents')
    name: 'Incidents',
  },
  management: {
    href: '/monitoring/v2/management/alertrules',
    // t('Management')
    name: 'Management',
  },
};

export const managementTabs = [
  {
    href: '/monitoring/v2/management/alertrules',
    // t('Alert rules')
    name: 'Alert rules',
  },
  {
    href: '/monitoring/v2/management/silences',
    // t('Silences')
    name: 'Silences',
  },
];

import { CREATE_ALERT_RULE_PATH } from '@/features/alert-management-api/utils/alert-management-paths';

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
