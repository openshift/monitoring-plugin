import { Stack, StackItem, Tab, Tabs, TabTitleText } from '@patternfly/react-core';
import { t_global_spacer_lg } from '@patternfly/react-tokens';
import { useTranslation } from 'react-i18next';

import { useDetailsTabState } from '@/features/alert-management-api/hooks/useDetailsTabState';
import { SilenceDetailsTab } from '@/features/alert-management-api/pages/silence-details/components/SilenceDetailsTab';
import type { ManagedSilence } from '@/features/alert-management-api/types/types';
import {
  getAlertDetails,
  getAlertRuleDetailsUrl,
} from '@/features/alert-management-api/utils/urls';
import { SilencedAlertsList } from '@/shared/components/silences/SilencedAlertsList';

export function SilenceDetailsPanel({
  silence,
  alertsLoading,
}: {
  silence: ManagedSilence;
  alertsLoading: boolean;
}) {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { activeTab, setActiveTab } = useDetailsTabState(2);

  return (
    <Stack hasGutter style={{ paddingBottom: t_global_spacer_lg.var }}>
      <StackItem>
        <Tabs
          activeKey={activeTab}
          onSelect={(_event, key) => setActiveTab(Number(key))}
          aria-label={t('Silence details')}
        >
          <Tab eventKey={0} title={<TabTitleText>{t('Details')}</TabTitleText>}>
            <SilenceDetailsTab silence={silence} alertsLoading={alertsLoading} />
          </Tab>
          <Tab eventKey={1} title={<TabTitleText>{t('Active alerts')}</TabTitleText>}>
            {activeTab === 1 && (
              <SilencedAlertsList
                alerts={silence.firingAlerts}
                alertsLoading={alertsLoading}
                getAlertUrl={getAlertDetails}
                getRuleUrl={getAlertRuleDetailsUrl}
              />
            )}
          </Tab>
        </Tabs>
      </StackItem>
    </Stack>
  );
}
