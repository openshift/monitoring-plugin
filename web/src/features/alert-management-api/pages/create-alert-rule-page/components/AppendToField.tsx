import { FormGroup, FormSelect, FormSelectOption, TextInput } from '@patternfly/react-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  FieldError,
  FieldHelp,
  FieldNote,
} from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import { useNamespaceOptions } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useNamespaceOptions';
import { usePrometheusRuleTargets } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/usePrometheusRuleTargets';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import { PLATFORM_ALERTING_RULE } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  PrometheusRulePlacement,
  RuleDraft,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { validatePlacement } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { DataTestIDs } from '@/shared/constants/data-test';

const CREATE_NEW = 'create-new';

const UserTargetFields = ({
  placement,
  onChange,
}: {
  placement: PrometheusRulePlacement;
  onChange: DraftUpdate;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { namespaces } = useNamespaceOptions();
  const { rules } = usePrometheusRuleTargets(placement.namespace);
  const [isNew, setIsNew] = useState(false);

  const update = (next: Partial<PrometheusRulePlacement>) =>
    onChange('placement', { ...placement, ...next });

  const error = validatePlacement(placement, t);

  return (
    <>
      <FormGroup label={t('Namespace')} isRequired fieldId="create-alert-rule-target-namespace">
        <FormSelect
          id="create-alert-rule-target-namespace"
          data-test={DataTestIDs.CreateAlertRuleWizard.TargetNamespaceSelect}
          value={placement.namespace}
          onChange={(_event, namespace) => {
            setIsNew(false);
            update({ namespace, prometheusRuleName: '' });
          }}
        >
          <FormSelectOption value="" label={t('Select a namespace')} isDisabled />
          {namespaces.map((namespace) => (
            <FormSelectOption key={namespace} value={namespace} label={namespace} />
          ))}
        </FormSelect>
      </FormGroup>

      <FormGroup label={t('PrometheusRule')} isRequired fieldId="create-alert-rule-target-rule">
        <FormSelect
          id="create-alert-rule-target-rule"
          data-test={DataTestIDs.CreateAlertRuleWizard.TargetRuleSelect}
          value={isNew ? CREATE_NEW : placement.prometheusRuleName}
          isDisabled={placement.namespace === ''}
          onChange={(_event, value) => {
            if (value === CREATE_NEW) {
              setIsNew(true);
              update({ prometheusRuleName: '' });
              return;
            }
            setIsNew(false);
            update({ prometheusRuleName: value });
          }}
        >
          <FormSelectOption value="" label={t('Select an existing PrometheusRule')} isDisabled />
          {rules.map((rule) => (
            <FormSelectOption key={rule.name} value={rule.name} label={rule.name} />
          ))}
          <FormSelectOption value={CREATE_NEW} label={t('Create a new PrometheusRule')} />
        </FormSelect>
        {isNew && (
          <TextInput
            aria-label={t('New PrometheusRule name')}
            data-test={DataTestIDs.CreateAlertRuleWizard.TargetNewRuleInput}
            value={placement.prometheusRuleName}
            onChange={(_event, prometheusRuleName) => update({ prometheusRuleName })}
            placeholder={t('e.g., team-a-alert-rules')}
          />
        )}
        <FieldError message={error} />
      </FormGroup>
    </>
  );
};

export const AppendToField = ({ draft, onChange }: { draft: RuleDraft; onChange: DraftUpdate }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const placement = draft.placement;
  const kind = placement.kind === 'platform' ? 'AlertingRule' : 'PrometheusRule';

  return (
    <>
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
        {placement.kind === 'platform' ? (
          <TextInput
            id="create-alert-rule-append-to"
            data-test={DataTestIDs.CreateAlertRuleWizard.PlatformTargetInput}
            value={PLATFORM_ALERTING_RULE.name}
            isDisabled
          />
        ) : null}
      </FormGroup>
      {placement.kind === 'prometheus-rule' && (
        <UserTargetFields placement={placement} onChange={onChange} />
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
