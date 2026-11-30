import { FormGroup, FormSelect, FormSelectOption } from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import { FieldNote } from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import {
  placementForSource,
  RULE_SOURCES,
  sourceOf,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  RuleDraft,
  RuleSource,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { DataTestIDs } from '@/shared/constants/data-test';

const SOURCE_LABELS: Record<RuleSource, string> = {
  platform: 'Platform',
  user: 'User',
};

export const SourceField = ({ draft, onChange }: { draft: RuleDraft; onChange: DraftUpdate }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <FormGroup label={t('Source')} isRequired fieldId="create-alert-rule-source">
      <FormSelect
        id="create-alert-rule-source"
        data-test={DataTestIDs.CreateAlertRuleWizard.SourceSelect}
        value={sourceOf(draft.placement)}
        onChange={(_event, source) => {
          onChange('placement', placementForSource(source as RuleSource));
          onChange('targetMode', 'existing');
        }}
      >
        {RULE_SOURCES.map((source) => (
          <FormSelectOption key={source} value={source} label={t(SOURCE_LABELS[source])} />
        ))}
      </FormSelect>
      <FieldNote>
        {t(
          'Platform alerts are managed in openshift-monitoring namespace as AlertingRules. User alerts are custom PrometheusRules.',
        )}
      </FieldNote>
    </FormGroup>
  );
};
