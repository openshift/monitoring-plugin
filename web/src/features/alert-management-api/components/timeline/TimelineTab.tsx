import type { PrometheusLabels } from '@openshift-console/dynamic-plugin-sdk';
import { Content, Title } from '@patternfly/react-core';
import { t_global_spacer_lg, t_global_spacer_md } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import { AlertGraph } from '@/shared/components/AlertGraph';

type TimelineTabProps = {
  query: string;
  ruleDuration: number;
  filterLabels?: PrometheusLabels;
  title?: string;
};

export function TimelineTab({ filterLabels, query, ruleDuration, title }: TimelineTabProps) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Content style={{ marginTop: t_global_spacer_lg.var }}>
      <Title headingLevel="h3" size="md" style={{ marginBottom: t_global_spacer_md.var }}>
        {title ?? t('Alert timeline')}
      </Title>
      <AlertGraph filterLabels={filterLabels} query={query} ruleDuration={ruleDuration} />
    </Content>
  );
}
