import {
  Flex,
  FlexItem,
  FormGroup,
  FormSelect,
  FormSelectOption,
  TextInput,
} from '@patternfly/react-core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import {
  FieldError,
  FieldHelp,
} from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import { LAYERS } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  ComponentChoice,
  LayerChoice,
  RuleDraft,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import {
  validateComponent,
  validateLayer,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { DataTestIDs } from '@/shared/constants/data-test';

// The prototype's fixed list; anything else goes through "Other component".
const COMPONENTS = [
  'kube-apiserver',
  'Storage',
  'Network',
  'etcd',
  'Scheduler',
  'Controller',
  'Workload',
  'Pod',
  'Quota',
];

const LAYER_ERROR_ID = 'create-alert-rule-layer-error';
const COMPONENT_ERROR_ID = 'create-alert-rule-component-error';

const AUTOMATIC = 'automatic';
const FROM_LABEL = 'from-label';
const CUSTOM_COMPONENT = 'custom-component';
const optionLabels = (t: TFunction): Record<string, string> => ({
  [AUTOMATIC]: t('Automatic'),
  [FROM_LABEL]: t('From label'),
  [CUSTOM_COMPONENT]: t('Other component'),
  cluster: t('Cluster'),
  namespace: t('Namespace'),
});

const layerSelectValue = (choice: LayerChoice): string => {
  if (choice.mode === 'automatic') {
    return AUTOMATIC;
  }
  return choice.mode === 'from' ? FROM_LABEL : choice.value;
};

const layerFromSelection = (value: string): LayerChoice => {
  if (value === AUTOMATIC) {
    return { mode: 'automatic' };
  }
  if (value === FROM_LABEL) {
    return { mode: 'from', labelName: '' };
  }
  return { mode: 'value', value: value as (typeof LAYERS)[number] };
};

const componentSelectValue = (choice: ComponentChoice): string => {
  if (choice.mode === 'automatic') {
    return AUTOMATIC;
  }
  if (choice.mode === 'from') {
    return FROM_LABEL;
  }
  return choice.custom === true || !COMPONENTS.includes(choice.value)
    ? CUSTOM_COMPONENT
    : choice.value;
};

const componentFromSelection = (value: string): ComponentChoice => {
  if (value === AUTOMATIC) {
    return { mode: 'automatic' };
  }
  if (value === FROM_LABEL) {
    return { mode: 'from', labelName: '' };
  }
  if (value === CUSTOM_COMPONENT) {
    return { mode: 'value', value: '', custom: true };
  }
  return { mode: 'value', value };
};

export const ClassificationFields = ({
  draft,
  onChange,
}: {
  draft: RuleDraft;
  onChange: DraftUpdate;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const labels = optionLabels(t);
  const layerError = validateLayer(draft.layer);
  // Selecting "From label" or "Other component" is valid; only the value
  // field underneath carries the error.
  const layerSelectError = draft.layer.mode === 'value' ? layerError : null;
  const layerLabelError = draft.layer.mode === 'from' ? layerError : null;
  const componentError = validateComponent(draft.component);
  const componentSelectError =
    draft.component.mode === 'value' && draft.component.custom !== true ? componentError : null;
  const componentInputError = componentSelectError === null ? componentError : null;

  return (
    <Flex gap={{ default: 'gapMd' }} alignItems={{ default: 'alignItemsFlexStart' }}>
      <FlexItem flex={{ default: 'flex_1' }}>
        <FormGroup
          label={t('Alert scope')}
          labelHelp={
            <FieldHelp field={t('Alert scope')}>
              {t('Indicates whether the alert affects the entire cluster or a specific namespace.')}
            </FieldHelp>
          }
          fieldId="create-alert-rule-layer"
          isStack
        >
          <FormSelect
            id="create-alert-rule-layer"
            data-test={DataTestIDs.CreateAlertRuleWizard.AlertScopeSelect}
            value={layerSelectValue(draft.layer)}
            validated={layerSelectError !== null ? 'error' : 'default'}
            aria-describedby={layerSelectError !== null ? LAYER_ERROR_ID : undefined}
            onChange={(_event, value) => onChange('layer', layerFromSelection(value))}
          >
            {[AUTOMATIC, ...LAYERS, FROM_LABEL].map((option) => (
              <FormSelectOption key={option} value={option} label={labels[option]} />
            ))}
          </FormSelect>
          {draft.layer.mode === 'from' && (
            <TextInput
              aria-label={t('Alert scope label name')}
              data-test={DataTestIDs.CreateAlertRuleWizard.AlertScopeLabelInput}
              value={draft.layer.labelName}
              isRequired
              validated={layerLabelError !== null ? 'error' : 'default'}
              aria-describedby={layerLabelError !== null ? LAYER_ERROR_ID : undefined}
              onChange={(_event, labelName) => onChange('layer', { mode: 'from', labelName })}
            />
          )}
          <FieldError id={LAYER_ERROR_ID} message={layerError} />
        </FormGroup>
      </FlexItem>

      <FlexItem flex={{ default: 'flex_1' }}>
        <FormGroup
          label={t('Affected component')}
          labelHelp={
            <FieldHelp field={t('Affected component')}>
              {t('The specific services, operators, or nodes affected by this alert.')}
            </FieldHelp>
          }
          fieldId="create-alert-rule-component"
          isStack
        >
          <FormSelect
            id="create-alert-rule-component"
            data-test={DataTestIDs.CreateAlertRuleWizard.ComponentSelect}
            value={componentSelectValue(draft.component)}
            validated={componentSelectError !== null ? 'error' : 'default'}
            aria-describedby={componentSelectError !== null ? COMPONENT_ERROR_ID : undefined}
            onChange={(_event, value) => onChange('component', componentFromSelection(value))}
          >
            {[AUTOMATIC, ...COMPONENTS, CUSTOM_COMPONENT, FROM_LABEL].map((option) => (
              <FormSelectOption key={option} value={option} label={labels[option] ?? option} />
            ))}
          </FormSelect>
          {draft.component.mode === 'value' &&
            (draft.component.custom === true || !COMPONENTS.includes(draft.component.value)) && (
              <TextInput
                aria-label={t('Component value')}
                data-test={DataTestIDs.CreateAlertRuleWizard.ComponentValueInput}
                value={draft.component.value}
                isRequired
                validated={componentInputError !== null ? 'error' : 'default'}
                aria-describedby={componentInputError !== null ? COMPONENT_ERROR_ID : undefined}
                onChange={(_event, value) =>
                  onChange('component', { mode: 'value', value, custom: true })
                }
                placeholder={t('e.g., kube-apiserver')}
              />
            )}
          {draft.component.mode === 'from' && (
            <TextInput
              aria-label={t('Component label name')}
              data-test={DataTestIDs.CreateAlertRuleWizard.ComponentLabelInput}
              value={draft.component.labelName}
              isRequired
              validated={componentInputError !== null ? 'error' : 'default'}
              aria-describedby={componentInputError !== null ? COMPONENT_ERROR_ID : undefined}
              onChange={(_event, labelName) => onChange('component', { mode: 'from', labelName })}
            />
          )}
          <FieldError id={COMPONENT_ERROR_ID} message={componentError} />
        </FormGroup>
      </FlexItem>
    </Flex>
  );
};
