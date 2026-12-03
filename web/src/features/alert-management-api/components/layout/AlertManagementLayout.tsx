import { DocumentTitle } from '@openshift-console/dynamic-plugin-sdk';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryParam } from 'use-query-params';

import { AlertManagementBreadcrumb } from '@/features/alert-management-api/components/layout/AlertManagementBreadcrumb';
import { AlertManagementHeader } from '@/features/alert-management-api/components/layout/AlertManagementHeader';
import { RefreshControlProps } from '@/features/alert-management-api/components/layout/RefreshControl';
import { useAlertManagementData } from '@/features/alert-management-api/hooks/useAlertManagementData';
import { QueryParams } from '@/shared/constants/query-params';
import { RefreshIntervalParam } from '@/shared/constants/timespan';

type LayoutProps = {
  children: ReactNode;
};

/**
 * Breadcrumb only — for pages that bring their own chrome and data, such as the
 * create alert rule wizard, which owns its heading and step navigation.
 */
export function AlertManagementChrome({ children }: LayoutProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <>
      <DocumentTitle>{t('Alerts (management)')}</DocumentTitle>
      <AlertManagementBreadcrumb />
      {children}
    </>
  );
}

/** The list pages' layout: chrome plus the shared rules/alerts/silences queries. */
export function AlertManagementLayout({ children }: LayoutProps) {
  const [intervalMs, onIntervalChange] = useQueryParam(
    QueryParams.RefreshInterval,
    RefreshIntervalParam,
  );
  const { rulesQuery, alertsQuery, silencesQuery } = useAlertManagementData(intervalMs);
  const lastRefreshedAt = Math.max(
    rulesQuery.dataUpdatedAt,
    alertsQuery.dataUpdatedAt,
    silencesQuery.dataUpdatedAt,
  );
  const refresh: RefreshControlProps = { intervalMs, onIntervalChange, lastRefreshedAt };

  return <AlertManagementHeader refresh={refresh}>{children}</AlertManagementHeader>;
}
