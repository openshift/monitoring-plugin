import { ResourceIcon } from '@openshift-console/dynamic-plugin-sdk';
import { CodeBlock, CodeBlockCode, DescriptionList, Flex, FlexItem } from '@patternfly/react-core';
import { t_global_spacer_lg } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import { DetailsField } from '@/features/alert-management-api/components/details/DetailsField';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { getRuleDisplayLabels } from '@/features/alert-management-api/utils/rule-labels';
import { Labels } from '@/shared/components/Labels';
import { SeverityBadge } from '@/shared/components/SeverityBadge';
import { formatPrometheusDuration } from '@/shared/console/console-shared/src/datetime/prometheus';
import { ExternalLink, LinkifyExternal } from '@/shared/console/utils/Link';
import { getSourceKey } from '@/shared/utils/alerts/alert-source';
import { startCase } from '@/shared/utils/strings';
import { RuleResource } from '@/shared/utils/utils';

export function RuleDetailsTab({ rule }: { rule: ManagedRule }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const annotations = rule.annotations ?? {};

  return (
    <DescriptionList style={{ marginTop: t_global_spacer_lg.var }}>
      <DetailsField
        name={t('Name')}
        description={
          <Flex
            alignItems={{ default: 'alignItemsCenter' }}
            flexWrap={{ default: 'nowrap' }}
            spaceItems={{ default: 'spaceItemsSm' }}
          >
            <FlexItem>
              <ResourceIcon kind={RuleResource.kind} />
            </FlexItem>
            <FlexItem>{rule.name}</FlexItem>
          </Flex>
        }
      />
      {annotations.description && (
        <DetailsField
          name={t('Description')}
          description={<LinkifyExternal>{annotations.description}</LinkifyExternal>}
        />
      )}
      {annotations.summary && (
        <DetailsField
          name={t('Summary')}
          description={<LinkifyExternal>{annotations.summary}</LinkifyExternal>}
        />
      )}
      <DetailsField
        name={t('Source')}
        description={<>{getSourceKey(startCase(rule.source), t)}</>}
      />
      <DetailsField name={t('Alert scope')} description={<>{t(startCase(rule.scope))}</>} />
      <DetailsField name={t('Component')} description={<>{rule.component || '–'}</>} />
      <DetailsField
        name={t('Labels')}
        description={<Labels labels={getRuleDisplayLabels(rule.labels)} />}
      />
      <DetailsField name={t('Severity')} description={<SeverityBadge severity={rule.severity} />} />
      <DetailsField
        name={t('Expression')}
        description={
          <CodeBlock>
            <CodeBlockCode>{rule.query}</CodeBlockCode>
          </CodeBlock>
        }
      />
      <DetailsField
        name={t('For')}
        helpText={t('Duration the alert must be firing before it is considered active')}
        description={
          <>{rule.duration === 0 ? '-' : formatPrometheusDuration(rule.duration * 1000)}</>
        }
      />
      {rule.prometheusRuleName && (
        <DetailsField
          name={t('PrometheusRule')}
          helpText={t('The Prometheus rule resource that contains this alert')}
          description={
            <>
              {rule.namespace
                ? t('{{name}} (namespace: {{namespace}})', {
                    name: rule.prometheusRuleName,
                    namespace: rule.namespace,
                  })
                : rule.prometheusRuleName}
            </>
          }
        />
      )}
      {annotations.runbook_url && (
        <DetailsField
          name={t('Runbook')}
          description={
            <ExternalLink href={annotations.runbook_url} text={annotations.runbook_url} />
          }
        />
      )}
      {annotations.dashboard_url && (
        <DetailsField
          name={t('Dashboards')}
          helpText={t('Related dashboards for this alert')}
          description={
            <ExternalLink href={annotations.dashboard_url} text={annotations.dashboard_url} />
          }
        />
      )}
    </DescriptionList>
  );
}
