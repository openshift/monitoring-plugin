import { ResourceIcon, Timestamp } from '@openshift-console/dynamic-plugin-sdk';
import { DescriptionList, Flex, Skeleton } from '@patternfly/react-core';
import { t_global_spacer_lg } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import { DetailsField } from '@/features/alert-management-api/components/details/DetailsField';
import type { ManagedSilence } from '@/features/alert-management-api/types/types';
import { SeverityCounts } from '@/shared/components/SeverityCounts';
import { SilenceMatchersList } from '@/shared/components/silences/SilenceMatchersList';
import { SilenceState } from '@/shared/components/SilenceState';
import { SilenceResource } from '@/shared/utils/utils';

function formatTimestamp(timestamp?: string) {
  return Number.isFinite(Date.parse(timestamp)) ? <Timestamp timestamp={timestamp} /> : '—';
}

export function SilenceDetailsTab({
  silence,
  alertsLoading,
}: {
  silence: ManagedSilence;
  alertsLoading: boolean;
}) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <DescriptionList style={{ marginTop: t_global_spacer_lg.var }}>
      <DetailsField
        name={t('Name')}
        description={
          <Flex alignItems={{ default: 'alignItemsCenter' }}>
            <ResourceIcon kind={SilenceResource.kind} />
            {silence.name || silence.id}
          </Flex>
        }
      />
      <DetailsField
        name={t('Matchers')}
        description={<SilenceMatchersList matchers={silence.matchers} />}
      />
      <DetailsField
        name={t('State')}
        description={silence.status?.state ? <SilenceState silence={silence} /> : '—'}
      />
      <DetailsField name={t('Last updated at')} description={formatTimestamp(silence.updatedAt)} />
      <DetailsField name={t('Starts at')} description={formatTimestamp(silence.startsAt)} />
      <DetailsField name={t('Ends at')} description={formatTimestamp(silence.endsAt)} />
      <DetailsField name={t('Created by')} description={silence.createdBy || '—'} />
      <DetailsField name={t('Comment')} description={silence.comment || '—'} />
      <DetailsField
        name={t('Firing alerts')}
        description={
          alertsLoading ? (
            <Skeleton role="status" width="4rem" screenreaderText={t('Loading firing alerts')} />
          ) : (
            <SeverityCounts alerts={silence.firingAlerts} />
          )
        }
      />
    </DescriptionList>
  );
}
