import {
  Card,
  CardBody,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  ExpandableSection,
  Flex,
} from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import { ruleLabel } from '@/features/alert-management-api/pages/rules-page/utils/rules';
import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { SeverityBadge } from '@/shared/components/SeverityBadge';

export function DisableRuleReviewItem({ rule }: { rule: ManagedRule }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <ExpandableSection
      toggleContent={
        <Flex component="span" alignItems={{ default: 'alignItemsCenter' }}>
          <span>{rule.name}</span>
          <SeverityBadge severity={rule.severity} />
        </Flex>
      }
    >
      <Card isCompact variant="secondary">
        <CardBody>
          <DescriptionList isCompact isHorizontal>
            <DescriptionListGroup>
              <DescriptionListTerm>{t('Source')}</DescriptionListTerm>
              <DescriptionListDescription>{ruleLabel(rule.source, t)}</DescriptionListDescription>
            </DescriptionListGroup>
            <DescriptionListGroup>
              <DescriptionListTerm>{t('Namespace')}</DescriptionListTerm>
              <DescriptionListDescription>
                {rule.namespace || t('Unknown')}
              </DescriptionListDescription>
            </DescriptionListGroup>
            <DescriptionListGroup>
              <DescriptionListTerm>{t('PrometheusRule')}</DescriptionListTerm>
              <DescriptionListDescription>
                {rule.labels?.openshift_io_prometheus_rule_name || t('Unknown')}
              </DescriptionListDescription>
            </DescriptionListGroup>
            <DescriptionListGroup>
              <DescriptionListTerm>{t('Expression')}</DescriptionListTerm>
              <DescriptionListDescription>
                <code>{rule.query}</code>
              </DescriptionListDescription>
            </DescriptionListGroup>
          </DescriptionList>
        </CardBody>
      </Card>
    </ExpandableSection>
  );
}
