import { DocumentTitle, ListPageHeader } from '@openshift-console/dynamic-plugin-sdk';
import { PageSection, Tab, Tabs, TabTitleText } from '@patternfly/react-core';
import { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

import '@/features/alert-management-api/assets/alerts-list.css';
import { AlertManagementBreadcrumb } from '@/features/alert-management-api/components/layout/AlertManagementBreadcrumb';
import {
  RefreshControl,
  RefreshControlProps,
} from '@/features/alert-management-api/components/layout/RefreshControl';
import {
  getActivePrimaryTab,
  managementTabs,
  topLevelTabs,
} from '@/features/alert-management-api/utils/alert-management-navigation';
import { useFeatures } from '@/shared/hooks/useFeatures';

export function AlertManagementHeader({
  children,
  refresh,
}: {
  children: ReactNode;
  refresh?: RefreshControlProps;
}) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { features } = useFeatures();

  const isManagementTab = managementTabs.some((tab) => tab.href === pathname);

  const showIncidents =
    !!features['monitoring-console-plugin']?.['cluster-health-analyzer'] ||
    pathname === topLevelTabs.incidents.href;

  const activePrimaryTab = getActivePrimaryTab(pathname);

  const onSelect = (event: React.MouseEvent<HTMLElement>, path: string | number) => {
    event.preventDefault();
    navigate(String(path));
  };

  return (
    <>
      <DocumentTitle>{t('Alerts (management)')}</DocumentTitle>
      <AlertManagementBreadcrumb />
      <div className="alert-management-api__alert-management-header__page-title">
        <ListPageHeader title={t('Alerting')}>
          {/* incidents page doesn't support polling currently, can be
            added as a feature to that page at a later time */}
          {refresh && pathname !== topLevelTabs.incidents.href && (
            <RefreshControl pageKey={pathname} {...refresh} />
          )}
        </ListPageHeader>
      </div>
      <PageSection hasBodyWrapper={false} style={{ paddingBlockStart: 0 }} type="subnav">
        <Tabs
          component="nav"
          aria-label={t('Alerting pages')}
          activeKey={activePrimaryTab?.href}
          onSelect={onSelect}
        >
          {Object.values(topLevelTabs).map(({ href, name }) => {
            if (!showIncidents && name === 'Incidents') {
              return;
            }
            return (
              <Tab
                key={href}
                eventKey={href}
                href={href}
                title={<TabTitleText>{t(name)}</TabTitleText>}
              />
            );
          })}
        </Tabs>
        {isManagementTab && (
          <Tabs
            component="nav"
            isSubtab
            aria-label={t('Management pages')}
            activeKey={pathname}
            onSelect={onSelect}
          >
            {managementTabs.map(({ href, name }) => (
              <Tab
                key={href}
                eventKey={href}
                href={href}
                title={<TabTitleText>{t(name)}</TabTitleText>}
              />
            ))}
          </Tabs>
        )}
      </PageSection>
      {children}
    </>
  );
}
