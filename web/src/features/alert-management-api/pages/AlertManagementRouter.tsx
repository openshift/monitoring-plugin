import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { matchPath, Navigate, useLocation } from 'react-router';

import {
  AlertManagementChrome,
  AlertManagementLayout,
} from '@/features/alert-management-api/components/layout/AlertManagementLayout';
import { AlertManagementAlertsPage } from '@/features/alert-management-api/pages/alerts-page/AlertsPage';
import { CreateAlertRulePage } from '@/features/alert-management-api/pages/create-alert-rule-page/CreateAlertRulePage';
import { AlertRulesManagementPage } from '@/features/alert-management-api/pages/rules-page/RulesPage';
import {
  SilenceManagementCreatePage,
  SilenceManagementEditPage,
} from '@/features/alert-management-api/pages/silence-modify/SilenceModifyPages';
import { SilencesManagementPage } from '@/features/alert-management-api/pages/silences-page/SilencesManagementPage';
import {
  ALERT_RULES_PATH,
  ALERTS_PATH,
  CREATE_ALERT_RULE_PATH,
  INCIDENTS_PATH,
  SILENCES_PATH,
} from '@/features/alert-management-api/utils/urls';
import { McpCmoAlertingPage } from '@/features/incidents/pages/IncidentsPage';
import { MonitoringProvider } from '@/shared/contexts/MonitoringContext';
import type { MonitoringPlugins, Prometheus } from '@/shared/utils/utils';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: false },
  },
});

export function AlertManagementProvider({
  children,
  monitoringContext = { plugin: 'monitoring-plugin', prometheus: 'cmo' },
}: {
  children: ReactNode;
  monitoringContext?: { plugin: MonitoringPlugins; prometheus: Prometheus };
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <MonitoringProvider monitoringContext={monitoringContext}>{children}</MonitoringProvider>
    </QueryClientProvider>
  );
}

export function AlertManagementRouter() {
  const { pathname } = useLocation();
  if (matchPath(`${SILENCES_PATH}/~new`, pathname)) {
    return <SilenceManagementCreatePage />;
  }
  const editMatch = matchPath(`${SILENCES_PATH}/:id/edit`, pathname);
  if (editMatch) {
    return <SilenceManagementEditPage id={editMatch.params.id} />;
  }

  let children: ReactNode;
  switch (pathname) {
    case ALERTS_PATH:
      children = <AlertManagementAlertsPage />;
      break;
    case ALERT_RULES_PATH:
      children = <AlertRulesManagementPage />;
      break;
    case CREATE_ALERT_RULE_PATH:
      children = <CreateAlertRulePage />;
      break;
    case SILENCES_PATH:
      children = <SilencesManagementPage />;
      break;
    case INCIDENTS_PATH:
      children = <McpCmoAlertingPage />;
      break;
    default:
      children = <Navigate to={ALERTS_PATH} replace />;
  }

  // The wizard brings its own data, so it must not trigger the list queries.
  const Layout =
    pathname === CREATE_ALERT_RULE_PATH ? AlertManagementChrome : AlertManagementLayout;

  return <Layout>{children}</Layout>;
}

export function MpCmoAlertManagementRouter() {
  return (
    <AlertManagementProvider>
      <AlertManagementRouter />
    </AlertManagementProvider>
  );
}
