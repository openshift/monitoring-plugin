import type { Alert, Rule } from '@openshift-console/dynamic-plugin-sdk';
import { Bullseye, DropdownItem, Spinner } from '@patternfly/react-core';
import { Table, TableVariant, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';
import { t_global_spacer_lg } from '@patternfly/react-tokens';
import { sortBy } from 'lodash-es';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';

import KebabDropdown from '@/shared/components/KebabDropdown';
import { SeverityBadge } from '@/shared/components/SeverityBadge';
import { DataTestIDs } from '@/shared/constants/data-test';
import { alertDescription } from '@/shared/utils/alerts/formatting';

export function SilencedAlertsList({
  alerts,
  alertsLoading,
  getAlertUrl,
  getRuleUrl,
}: {
  alerts: Alert[];
  alertsLoading: boolean;
  getAlertUrl: (alert: Alert) => string;
  getRuleUrl: (rule: Rule) => string;
}) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const navigate = useNavigate();

  if (alertsLoading) {
    return (
      <Bullseye style={{ padding: t_global_spacer_lg.var }}>
        <Spinner size="lg" aria-label={t('Loading firing alerts')} />
      </Bullseye>
    );
  }

  if (!alerts?.length) {
    return <div>{t('No Alerts found')}</div>;
  }

  return (
    <Table variant={TableVariant.compact} aria-label={t('Firing alerts')}>
      <Thead>
        <Tr>
          <Th width={80}>{t('Name')}</Th>
          <Th width={20}>{t('Severity')}</Th>
          <Th screenReaderText={t('Actions')} />
        </Tr>
      </Thead>
      <Tbody>
        {sortBy<Alert>(alerts, alertDescription).map((alert) => {
          const url = getAlertUrl(alert);

          return (
            <Tr key={url}>
              <Td dataLabel={t('Name')}>
                <Link data-test={DataTestIDs.AlertResourceLink} to={url}>
                  {alert.labels.alertname}
                </Link>
                <div>{alertDescription(alert)}</div>
              </Td>
              <Td dataLabel={t('Severity')}>
                <SeverityBadge severity={alert.labels.severity} />
              </Td>
              <Td isActionCell>
                <KebabDropdown
                  ariaLabel={t('Actions for {{name}}', { name: alert.labels.alertname })}
                  dropdownItems={
                    <DropdownItem onClick={() => navigate(getRuleUrl(alert.rule))}>
                      {t('View alerting rule')}
                    </DropdownItem>
                  }
                />
              </Td>
            </Tr>
          );
        })}
      </Tbody>
    </Table>
  );
}
