import { Breadcrumb, BreadcrumbItem, PageBreadcrumb } from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

import {
  findNestedPage,
  getActivePrimaryTab,
  topLevelTabs,
} from '@/features/alert-management-api/utils/alert-management-navigation';

export function AlertManagementBreadcrumb() {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { pathname } = useLocation();

  const activePrimaryTab = getActivePrimaryTab(pathname);
  const nestedPage = findNestedPage(pathname);

  // Kept as a flat array: Breadcrumb assigns dividers by child index, and a
  // fragment would count as a single child and swallow them.
  const trailingCrumbs = nestedPage
    ? [
        <BreadcrumbItem key="section">
          <Link to={nestedPage.sectionHref}>{t(nestedPage.section)}</Link>
        </BreadcrumbItem>,
        <BreadcrumbItem key="leaf" isActive>
          {t(nestedPage.leaf)}
        </BreadcrumbItem>,
      ]
    : [
        <BreadcrumbItem key="active" isActive>
          {t(activePrimaryTab?.name)}
        </BreadcrumbItem>,
      ];

  return (
    <PageBreadcrumb hasBodyWrapper={false}>
      <Breadcrumb aria-label={t('Breadcrumb')}>
        <BreadcrumbItem>{t('Observe')}</BreadcrumbItem>
        <BreadcrumbItem>
          <Link to={topLevelTabs.alerts.href}>{t('Alerting')}</Link>
        </BreadcrumbItem>
        {trailingCrumbs}
      </Breadcrumb>
    </PageBreadcrumb>
  );
}
