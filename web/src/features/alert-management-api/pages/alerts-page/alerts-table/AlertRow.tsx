import { ResourceIcon, Timestamp } from '@openshift-console/dynamic-plugin-sdk';
import { Flex, FlexItem, Label } from '@patternfly/react-core';
import { Td, Tr } from '@patternfly/react-table';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

import {
  ColumnCell,
  SortedColumnCells,
} from '@/features/alert-management-api/components/table/SortedColumnCells';
import { AlertActions } from '@/features/alert-management-api/pages/alerts-page/alerts-table/AlertActions';
import type { StartColumnsConfiguration } from '@/features/alert-management-api/pages/alerts-page/alerts-table/row-types';
import type { AlertColumn } from '@/features/alert-management-api/pages/alerts-page/utils/alert-columns';
import type { ManagedAlert } from '@/features/alert-management-api/types/types';
import { getFiringSinceTimestamp } from '@/features/alert-management-api/utils/alert-values';
import { getAlertDetailsSearch } from '@/features/alert-management-api/utils/urls';
import { AlertRuleState } from '@/shared/components/AlertRuleState';
import { AlertStateDescription } from '@/shared/components/AlertState';
import { SeverityBadge } from '@/shared/components/SeverityBadge';
import { DataTestIDs } from '@/shared/constants/data-test';
import { getSourceKey } from '@/shared/utils/alerts/alert-source';
import { startCase } from '@/shared/utils/strings';
import { AlertResource } from '@/shared/utils/utils';

export function AlertName({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <Flex
      alignItems={{ default: 'alignItemsCenter' }}
      flexWrap={{ default: 'nowrap' }}
      spaceItems={{ default: 'spaceItemsSm' }}
    >
      <FlexItem data-test={DataTestIDs.AlertResourceIcon}>
        <ResourceIcon kind={AlertResource.kind} />
      </FlexItem>
      <FlexItem>{children ?? name}</FlexItem>
    </Flex>
  );
}

type AlertRowProps = {
  alert: ManagedAlert;
  hasExpandColumn: boolean;
  isAggregateChild?: boolean;
  startColumns: StartColumnsConfiguration;
  columns: AlertColumn[];
};

export function AlertRow({
  alert,
  hasExpandColumn,
  isAggregateChild = false,
  startColumns,
  columns,
}: AlertRowProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { pathname, search, hash } = useLocation();
  const name = alert.labels.alertname ?? alert.rule.name;
  const firingSince = getFiringSinceTimestamp([alert]);

  const cells: ColumnCell<AlertColumn>[] = [
    {
      column: 'name',
      component: (
        <Td {...startColumns.nameColumn}>
          <AlertName name={name}>
            <Link
              to={{
                pathname,
                search: getAlertDetailsSearch(search, alert.rule.id, alert.labels),
                hash,
              }}
            >
              {name}
            </Link>
          </AlertName>
        </Td>
      ),
    },
    {
      column: 'severity',
      component: (
        <Td>
          <SeverityBadge severity={alert.labels.severity} />
        </Td>
      ),
    },
    {
      column: 'total',
      component: (
        <Td>
          <span
            style={{
              display: 'inline-block',
              minWidth: 'var(--pf-t--global--spacer--xl)',
              textAlign: 'center',
            }}
          >
            1
          </span>
        </Td>
      ),
    },
    {
      column: 'state',
      component: (
        <Td>
          <AlertRuleState state={alert.state} count={1} />
          <AlertStateDescription alert={alert} />
        </Td>
      ),
    },
    {
      column: 'scope',
      component: (
        <Td>
          <Label color="grey">{t(alert.alertScope)}</Label>
        </Td>
      ),
    },
    {
      column: 'component',
      component: (
        <Td>
          <Label variant="outline">{alert.component}</Label>
        </Td>
      ),
    },
    { column: 'source', component: <Td>{getSourceKey(startCase(alert.source), t)}</Td> },
    {
      column: 'description',
      component: <Td>{alert.annotations.description ?? alert.annotations.summary}</Td>,
    },
    {
      column: 'firingSince',
      component: (
        <Td>
          {isAggregateChild ? (
            <Timestamp timestamp={alert.activeAt} />
          ) : firingSince !== 0 ? (
            <Timestamp timestamp={new Date(firingSince).toISOString()} />
          ) : (
            '-'
          )}
        </Td>
      ),
    },
    { column: 'runbookUrl', component: <Td>{alert.annotations.runbook_url}</Td> },
    { column: 'namespace', component: <Td>{alert.labels.namespace ?? ''}</Td> },
    { column: 'resource', component: <Td>{alert.labels.resource ?? ''}</Td> },
  ];

  return (
    <Tr>
      {hasExpandColumn && <Td {...startColumns.expandColumn} />}
      <SortedColumnCells columns={columns} cells={cells} />
      <Td hasAction>
        <AlertActions alert={alert} />
      </Td>
    </Tr>
  );
}
