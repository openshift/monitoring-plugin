import { FormGroup, TextInput } from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import {
  FieldHelp,
  FieldNote,
} from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import { PrometheusRulePicker } from '@/features/alert-management-api/pages/create-alert-rule-page/components/PrometheusRulePicker';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import { PLATFORM_ALERTING_RULE } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type { RuleDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { DataTestIDs } from '@/shared/constants/data-test';

export const AppendToField = ({ draft, onChange }: { draft: RuleDraft; onChange: DraftUpdate }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { placement } = draft;
  const kind = placement.kind === 'platform' ? 'AlertingRule' : 'PrometheusRule';

  return (
    <>
      {placement.kind === 'platform' && (
        <FormGroup
          label={t('Append to')}
          labelHelp={
            <FieldHelp field={t('Append to')}>
              {t('Select which {{kind}} Custom Resource will contain this alert definition.', {
                kind,
              })}
            </FieldHelp>
          }
          fieldId="create-alert-rule-append-to"
        >
          <TextInput
            id="create-alert-rule-append-to"
            data-test={DataTestIDs.CreateAlertRuleWizard.PlatformTargetInput}
            value={PLATFORM_ALERTING_RULE.name}
            readOnlyVariant="default"
          />
        </FormGroup>
      )}
      {placement.kind === 'prometheus-rule' && (
        <PrometheusRulePicker placement={placement} onChange={onChange} />
      )}
      <FieldNote>
        {t(
          'This selection determines which Kubernetes {{kind}} Custom Resource will contain this alert definition.',
          { kind },
        )}
      </FieldNote>
    </>
  );
};
