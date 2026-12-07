import { CodeBlock, CodeBlockCode, Content, Title } from '@patternfly/react-core';
import { t_global_spacer_lg, t_global_spacer_md } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import { toRuleYaml } from '@/features/alert-management-api/pages/rule-details/utils/rule-yaml';
import type { ManagedRule } from '@/features/alert-management-api/types/types';

export function RuleYamlTab({ rule }: { rule: ManagedRule }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Content style={{ marginTop: t_global_spacer_lg.var }}>
      <Title headingLevel="h3" size="md" style={{ marginBottom: t_global_spacer_md.var }}>
        {t('YAML')}
      </Title>
      <CodeBlock>
        <CodeBlockCode>{toRuleYaml(rule)}</CodeBlockCode>
      </CodeBlock>
    </Content>
  );
}
