import { AlertStates } from '@openshift-console/dynamic-plugin-sdk';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';
import { t_global_spacer_md } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { TimelineTab } from '@/features/alert-management-api/components/timeline/TimelineTab';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { AlertState, StateTimestamp } from '@/shared/components/AlertState';
import { EmptyBox } from '@/shared/console/console-shared/src/components/empty-state/EmptyBox';
import { QueryParams } from '@/shared/constants/query-params';
import { computeAlertFingerprint } from '@/shared/utils/alerts/alert-fingerprint';
import { alertDescription } from '@/shared/utils/alerts/formatting';

const alertsPath = '/monitoring/v2/alerts';

export function RuleActiveAlertsTab({ rule }: { rule: ManagedRule }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const alerts = [...rule.alerts].sort((first, second) =>
    (alertDescription(first) ?? '').localeCompare(alertDescription(second) ?? ''),
  );

  return (
    <>
      <TimelineTab query={rule.query} ruleDuration={rule.duration} title={t('Alerts timeline')} />
      {alerts.length === 0 ? (
        <EmptyBox customMessage={t('No active alerts')} />
      ) : (
        <Table
          aria-label={t('Active alerts table')}
          role="table"
          variant="compact"
          style={{ marginTop: t_global_spacer_md.var }}
        >
          <Thead>
            <Tr>
              <Th>{t('Description')}</Th>
              <Th>{t('Active since')}</Th>
              <Th>{t('State')}</Th>
              <Th>{t('Value')}</Th>
            </Tr>
          </Thead>
          <Tbody>
            {alerts.map((alert, index) => {
              const params = new URLSearchParams();
              params.set(QueryParams.AlertRuleID, rule.id);
              params.set(QueryParams.AlertID, computeAlertFingerprint(alert.labels));

              return (
                <Tr key={`${computeAlertFingerprint(alert.labels)}-${index}`}>
                  <Td>
                    <Link to={`${alertsPath}?${params}`}>{alertDescription(alert)}</Link>
                  </Td>
                  <Td>
                    {alert.activeAt ? (
                      <StateTimestamp text={t('Since')} timestamp={alert.activeAt} />
                    ) : (
                      '-'
                    )}
                  </Td>
                  <Td>
                    <AlertState state={alert.state as AlertStates} />
                  </Td>
                  <Td modifier="truncate">{alert.value ?? '-'}</Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      )}
    </>
  );
}
