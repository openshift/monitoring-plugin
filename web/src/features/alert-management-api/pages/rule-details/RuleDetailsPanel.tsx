import { K8sResourceKind, useK8sWatchResource } from '@openshift-console/dynamic-plugin-sdk';
import { Stack, StackItem, Tab, Tabs, TabTitleText } from '@patternfly/react-core';
import { t_global_spacer_lg } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import { useDetailsTabState } from '@/features/alert-management-api/hooks/useDetailsTabState';
import { RuleActiveAlertsTab } from '@/features/alert-management-api/pages/rule-details/components/RuleActiveAlertsTab';
import { RuleDetailsTab } from '@/features/alert-management-api/pages/rule-details/components/RuleDetailsTab';
import { RuleYamlTab } from '@/features/alert-management-api/pages/rule-details/components/RuleYamlTab';
import { getRuleResourceWatch } from '@/features/alert-management-api/pages/rule-details/utils/rule-yaml';
import type { ManagedRule } from '@/features/alert-management-api/types/types';

export function RuleDetailsPanel({ rule }: { rule: ManagedRule }) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [resource, resourceLoaded, resourceError] = useK8sWatchResource<K8sResourceKind>(
    getRuleResourceWatch(rule),
  );
  const ruleResource = resourceLoaded && !resourceError && resource?.metadata ? resource : null;
  const { activeTab, setActiveTab } = useDetailsTabState(ruleResource ? 3 : 2);

  return (
    <Stack hasGutter style={{ paddingBottom: t_global_spacer_lg.var }}>
      <StackItem>
        <Tabs
          activeKey={activeTab}
          onSelect={(_event, key) => setActiveTab(Number(key))}
          aria-label={t('Alert rule details')}
        >
          <Tab eventKey={0} title={<TabTitleText>{t('Details')}</TabTitleText>}>
            <RuleDetailsTab rule={rule} />
          </Tab>
          <Tab eventKey={1} title={<TabTitleText>{t('Active alerts')}</TabTitleText>}>
            {activeTab === 1 && <RuleActiveAlertsTab rule={rule} />}
          </Tab>
          {ruleResource && (
            <Tab eventKey={2} title={<TabTitleText>{t('YAML')}</TabTitleText>}>
              {activeTab === 2 && <RuleYamlTab resource={ruleResource} />}
            </Tab>
          )}
        </Tabs>
      </StackItem>
    </Stack>
  );
}
