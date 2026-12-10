import type { K8sResourceKind } from '@openshift-console/dynamic-plugin-sdk';
import { CodeBlock, CodeBlockCode, Content, Title } from '@patternfly/react-core';
import { t_global_spacer_lg, t_global_spacer_md } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import { toResourceYaml } from '@/features/alert-management-api/pages/rule-details/utils/rule-yaml';

export function RuleYamlTab({ resource }: { resource: K8sResourceKind }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Content style={{ marginTop: t_global_spacer_lg.var }}>
      <Title headingLevel="h3" size="md" style={{ marginBottom: t_global_spacer_md.var }}>
        {t('YAML')}
      </Title>
      <CodeBlock>
        <CodeBlockCode>{toResourceYaml(resource)}</CodeBlockCode>
      </CodeBlock>
    </Content>
  );
}
