import { DocumentTitle, ResourceIcon, Timestamp } from '@openshift-console/dynamic-plugin-sdk';
import {
  Breadcrumb,
  BreadcrumbItem,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Divider,
  Flex,
  FlexItem,
  Grid,
  GridItem,
  PageBreadcrumb,
  PageGroup,
  PageSection,
  Split,
  SplitItem,
  Title,
} from '@patternfly/react-core';
import * as _ from 'lodash-es';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { SilenceDropdown } from '@/features/alerts/components/SilencesUtils';
import { SeverityCounts } from '@/shared/components/SeverityCounts';
import { SilencedAlertsList } from '@/shared/components/silences/SilencedAlertsList';
import { SilenceMatchersList } from '@/shared/components/silences/SilenceMatchersList';
import { SilenceState } from '@/shared/components/SilenceState';
import withFallback from '@/shared/console/console-shared/error/fallbacks/WithFallback';
import { LoadingInline } from '@/shared/console/console-shared/src/components/loading/LoadingInline';
import { StatusBox } from '@/shared/console/console-shared/src/components/status/StatusBox';
import { DataTestIDs } from '@/shared/constants/data-test';
import { MonitoringProvider } from '@/shared/contexts/MonitoringContext';
import { useAlerts } from '@/shared/hooks/useAlerts';
import { useMonitoringNamespace } from '@/shared/hooks/useMonitoringNamespace';
import {
  getAlertUrl,
  getRuleUrl,
  getSilencesUrl,
  usePerspective,
} from '@/shared/hooks/usePerspective';
import { SilenceResource } from '@/shared/utils/utils';

const SilencesDetailsPage_: FC = () => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  const params = useParams<{ id: string }>();
  const { namespace } = useMonitoringNamespace();

  const id = params.id;

  const { silences, rulesAlertLoading } = useAlerts();

  const { perspective } = usePerspective();

  const silence = _.find(silences?.data, { id });

  return (
    <>
      <DocumentTitle>
        {t('{{name}} details', { name: silence?.name || SilenceResource.label })}
      </DocumentTitle>
      <StatusBox
        data={silence}
        label={SilenceResource.label}
        loaded={silences?.loaded}
        loadError={silences?.loadError}
      >
        <PageGroup>
          <PageBreadcrumb hasBodyWrapper={false}>
            <Breadcrumb>
              <BreadcrumbItem>
                <Link
                  to={getSilencesUrl(perspective, namespace)}
                  data-test={DataTestIDs.Breadcrumb}
                >
                  {t('Silences')}
                </Link>
              </BreadcrumbItem>
              <BreadcrumbItem isActive>{t('Silence details')}</BreadcrumbItem>
            </Breadcrumb>
          </PageBreadcrumb>
          <PageSection hasBodyWrapper={false}>
            <Split>
              <SplitItem>
                <Flex>
                  <FlexItem
                    alignSelf={{ default: 'alignSelfCenter' }}
                    spacer={{ default: 'spacerNone' }}
                    data-test={DataTestIDs.SilenceResourceIcon}
                  >
                    <ResourceIcon kind={SilenceResource.kind} />
                  </FlexItem>
                  <FlexItem>
                    <Title headingLevel="h1">{silence?.name}</Title>
                  </FlexItem>
                </Flex>
              </SplitItem>
              <SplitItem isFilled />
              <SplitItem>
                {silence && <SilenceDropdown silence={silence} toggleText={t('Actions')} />}
              </SplitItem>
            </Split>
          </PageSection>
          <Divider />
          <PageSection hasBodyWrapper={false}>
            <Title headingLevel="h2">{t('Silence details')}</Title>
            <Grid sm={12} md={6}>
              <GridItem>
                <DescriptionList>
                  {silence?.name && (
                    <DescriptionListGroup>
                      <DescriptionListTerm>{t('Name')}</DescriptionListTerm>
                      <DescriptionListDescription>{silence?.name}</DescriptionListDescription>
                    </DescriptionListGroup>
                  )}
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Matchers')}</DescriptionListTerm>
                    <DescriptionListDescription data-test="label-list">
                      <SilenceMatchersList matchers={silence?.matchers} />
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('State')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      <SilenceState silence={silence} />
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Last updated at')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      <Timestamp timestamp={silence?.updatedAt} />
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                </DescriptionList>
              </GridItem>
              <GridItem>
                <DescriptionList>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Starts at')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      <Timestamp timestamp={silence?.startsAt} />
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Ends at')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      <Timestamp timestamp={silence?.endsAt} />
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Created by')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      {silence?.createdBy || '-'}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Comment')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      {silence?.comment || '-'}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Firing alerts')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      {rulesAlertLoading?.loaded ? (
                        <SeverityCounts alerts={silence?.firingAlerts} />
                      ) : (
                        <LoadingInline />
                      )}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                </DescriptionList>
              </GridItem>
            </Grid>
          </PageSection>
          <Divider />
          <PageSection hasBodyWrapper={false}>
            <Title headingLevel="h2">{t('Firing alerts')}</Title>
            <SilencedAlertsList
              alerts={silence?.firingAlerts}
              alertsLoading={!rulesAlertLoading?.loaded}
              getAlertUrl={(alert) => getAlertUrl(perspective, alert, alert.rule.id, namespace)}
              getRuleUrl={(rule) => getRuleUrl(perspective, rule, namespace)}
            />
          </PageSection>
        </PageGroup>
      </StatusBox>
    </>
  );
};
const SilencesDetailsPageWithFallback = withFallback(SilencesDetailsPage_);

export const MpCmoSilencesDetailsPage = () => {
  return (
    <MonitoringProvider monitoringContext={{ plugin: 'monitoring-plugin', prometheus: 'cmo' }}>
      <SilencesDetailsPageWithFallback />
    </MonitoringProvider>
  );
};

export const McpAcmSilencesDetailsPage = () => {
  return (
    <MonitoringProvider
      monitoringContext={{ plugin: 'monitoring-console-plugin', prometheus: 'acm' }}
    >
      <SilencesDetailsPageWithFallback />
    </MonitoringProvider>
  );
};
