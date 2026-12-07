import { Alert, CodeBlock, CodeBlockCode, Content, Title } from '@patternfly/react-core';
import { t_global_spacer_lg, t_global_spacer_md } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import {
  isRuleResourceKnown,
  toRuleYaml,
} from '@/features/alert-management-api/pages/rule-details/utils/rule-yaml';
import type { ManagedRule } from '@/features/alert-management-api/types/types';

export function RuleYamlTab({ rule }: { rule: ManagedRule }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Content style={{ marginTop: t_global_spacer_lg.var }}>
      <Title headingLevel="h3" size="md" style={{ marginBottom: t_global_spacer_md.var }}>
        {t('YAML')}
      </Title>
      {!isRuleResourceKnown(rule) && (
        <Alert
          isInline
          variant="warning"
          title={t('Owning PrometheusRule unknown')}
          style={{ marginBottom: t_global_spacer_md.var }}
        >
          {t(
            'The owning PrometheusRule for this alert rule could not be determined; the YAML below has no metadata name.',
          )}
        </Alert>
      )}
      <CodeBlock>
        <CodeBlockCode>{toRuleYaml(rule)}</CodeBlockCode>
      </CodeBlock>
    </Content>
  );
}
