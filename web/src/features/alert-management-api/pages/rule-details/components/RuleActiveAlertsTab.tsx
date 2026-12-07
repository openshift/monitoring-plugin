import { AlertStates } from '@openshift-console/dynamic-plugin-sdk';
import {
  DataList,
  DataListCell,
  DataListContent,
  DataListItem,
  DataListItemCells,
  DataListItemRow,
  DataListToggle,
  DescriptionList,
} from '@patternfly/react-core';
import { t_global_spacer_md } from '@patternfly/react-tokens';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { DetailsField } from '@/features/alert-management-api/components/details/DetailsField';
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
  const [expandedAlerts, setExpandedAlerts] = useState<Set<string>>(new Set());
  const alerts = [...rule.alerts].sort((first, second) =>
    (alertDescription(first) ?? '').localeCompare(alertDescription(second) ?? ''),
  );

  const toggleAlert = (alertKey: string) =>
    setExpandedAlerts((current) => {
      const next = new Set(current);
      if (next.has(alertKey)) {
        next.delete(alertKey);
      } else {
        next.add(alertKey);
      }
      return next;
    });

  return (
    <>
      <TimelineTab query={rule.query} ruleDuration={rule.duration} title={t('Alerts timeline')} />
      {alerts.length === 0 ? (
        <EmptyBox customMessage={t('No active alerts')} />
      ) : (
        <DataList aria-label={t('Active alerts')} style={{ marginTop: t_global_spacer_md.var }}>
          {alerts.map((alert, index) => {
            const alertKey = `${computeAlertFingerprint(alert.labels)}-${index}`;
            const rowId = `active-alert-${alertKey}`;
            const contentId = `${rowId}-content`;
            const description = alertDescription(alert) ?? '';
            const isExpanded = expandedAlerts.has(alertKey);
            const params = new URLSearchParams();
            params.set(QueryParams.AlertRuleID, rule.id);
            params.set(QueryParams.AlertID, computeAlertFingerprint(alert.labels));

            return (
              <DataListItem
                key={alertKey}
                id={rowId}
                aria-labelledby={`${rowId}-toggle`}
                isExpanded={isExpanded}
              >
                <DataListItemRow>
                  <DataListItemCells
                    dataListCells={[<DataListCell key="description">{description}</DataListCell>]}
                  />
                  <DataListToggle
                    id={`${rowId}-toggle`}
                    aria-controls={contentId}
                    aria-label={description}
                    isExpanded={isExpanded}
                    onClick={() => toggleAlert(alertKey)}
                  />
                </DataListItemRow>
                <DataListContent
                  aria-label={t('Alert details')}
                  id={contentId}
                  isHidden={!isExpanded}
                >
                  <DescriptionList>
                    <DetailsField name={t('Name')} description={<>{rule.name}</>} />
                    <DetailsField
                      name={t('Active since')}
                      description={
                        alert.activeAt ? (
                          <StateTimestamp text={t('Since')} timestamp={alert.activeAt} />
                        ) : (
                          '-'
                        )
                      }
                    />
                    <DetailsField
                      name={t('State')}
                      description={<AlertState state={alert.state as AlertStates} />}
                    />
                    <DetailsField name={t('Value')} description={<>{alert.value ?? '-'}</>} />
                    {alert.labels?.resource && (
                      <DetailsField
                        name={t('Resource')}
                        description={<>{alert.labels.resource}</>}
                      />
                    )}
                  </DescriptionList>
                  <Link
                    to={`${alertsPath}?${params}`}
                    style={{ display: 'inline-block', marginTop: t_global_spacer_md.var }}
                  >
                    {t('View alert details')}
                  </Link>
                </DataListContent>
              </DataListItem>
            );
          })}
        </DataList>
      )}
    </>
  );
}
