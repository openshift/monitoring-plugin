import {
  Flex,
  FlexItem,
  Form,
  FormGroup,
  FormSelect,
  FormSelectOption,
  NumberInput,
  Radio,
  TextArea,
  TextInput,
} from '@patternfly/react-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AppendToField } from '@/features/alert-management-api/pages/create-alert-rule-page/components/AppendToField';
import { ClassificationFields } from '@/features/alert-management-api/pages/create-alert-rule-page/components/ClassificationFields';
import {
  FieldError,
  FieldHelp,
  FieldNote,
} from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import { SeveritySelect } from '@/features/alert-management-api/pages/create-alert-rule-page/components/SeveritySelect';
import { SourceField } from '@/features/alert-management-api/pages/create-alert-rule-page/components/SourceField';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import {
  defaultFiringPeriod,
  DURATION_UNIT_LABELS,
  DURATION_UNITS,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  DurationUnit,
  RuleDraft,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import {
  MAX_ALERT_NAME_LENGTH,
  validateAlertName,
  validateExpression,
  validateFiring,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { DataTestIDs } from '@/shared/constants/data-test';

const ALERT_NAME_ERROR_ID = 'create-alert-rule-name-error';
const EXPRESSION_ERROR_ID = 'create-alert-rule-expression-error';
const FIRING_ERROR_ID = 'create-alert-rule-for-error';

type DetailsStepProps = {
  draft: RuleDraft;
  onChange: DraftUpdate;
  showErrors: boolean;
};

const FiringPeriod = ({ draft, onChange }: Pick<DetailsStepProps, 'draft' | 'onChange'>) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const firing = draft.firing;

  if (firing.mode !== 'after') {
    return null;
  }

  const stepAmount = (delta: number) =>
    onChange('firing', {
      ...firing,
      amount: String(Math.max(0, (Number(firing.amount) || 0) + delta)),
    });

  const firingError = validateFiring(firing);

  return (
    <FormGroup
      label={t('For')}
      labelHelp={
        <FieldHelp field={t('For')}>
          {t('The duration the expression must be true before the alert fires.')}
        </FieldHelp>
      }
      fieldId="create-alert-rule-for"
      isStack
    >
      <Flex spaceItems={{ default: 'spaceItemsSm' }} alignItems={{ default: 'alignItemsCenter' }}>
        <FlexItem>
          <NumberInput
            value={firing.amount === '' ? '' : Number(firing.amount)}
            widthChars={4}
            inputProps={{
              id: 'create-alert-rule-for',
              'data-test': DataTestIDs.CreateAlertRuleWizard.FiringDurationInput,
              required: true,
              'aria-describedby': firingError !== null ? FIRING_ERROR_ID : undefined,
            }}
            validated={firingError !== null ? 'error' : 'default'}
            inputAriaLabel={t('For')}
            minusBtnAriaLabel={t('Decrease')}
            plusBtnAriaLabel={t('Increase')}
            onMinus={() => stepAmount(-1)}
            onPlus={() => stepAmount(1)}
            onChange={(event) =>
              onChange('firing', { ...firing, amount: event.currentTarget.value })
            }
          />
        </FlexItem>
        <FlexItem>
          <FormSelect
            aria-label={t('Duration unit')}
            data-test={DataTestIDs.CreateAlertRuleWizard.FiringDurationUnit}
            value={firing.unit}
            onChange={(_event, unit) =>
              onChange('firing', { ...firing, unit: unit as DurationUnit })
            }
          >
            {DURATION_UNITS.map((unit) => (
              <FormSelectOption key={unit} value={unit} label={t(DURATION_UNIT_LABELS[unit])} />
            ))}
          </FormSelect>
        </FlexItem>
      </Flex>
      <FieldError id={FIRING_ERROR_ID} message={firingError} />
    </FormGroup>
  );
};

export const DetailsStep = ({ draft, onChange, showErrors }: DetailsStepProps) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const [touched, setTouched] = useState({ alertName: false, expression: false });

  const alertNameError =
    showErrors || touched.alertName || draft.alertName !== ''
      ? validateAlertName(draft.alertName)
      : null;
  const expressionError =
    showErrors || touched.expression || draft.expression !== ''
      ? validateExpression(draft.expression)
      : null;

  return (
    <Form>
      <FormGroup
        label={t('Alert name')}
        labelHelp={
          <FieldHelp field={t('Alert name')}>
            {t('A unique name for the alert rule. Use only uppercase and lowercase letters.')}
          </FieldHelp>
        }
        isRequired
        fieldId="create-alert-rule-name"
      >
        <TextInput
          id="create-alert-rule-name"
          data-test={DataTestIDs.CreateAlertRuleWizard.AlertNameInput}
          value={draft.alertName}
          onChange={(_event, value) => onChange('alertName', value)}
          onBlur={() => setTouched((current) => ({ ...current, alertName: true }))}
          isRequired
          validated={alertNameError !== null ? 'error' : 'default'}
          aria-describedby={alertNameError !== null ? ALERT_NAME_ERROR_ID : undefined}
          placeholder={t('e.g., NodeCPUHigh, EtcdLeaderElectionFailed')}
        />
        <FieldNote>
          {t('Must not exceed {{max}} characters', { max: MAX_ALERT_NAME_LENGTH })}
        </FieldNote>
        <FieldNote>{t('Use only uppercase and lowercase letters (A-Z, a-z)')}</FieldNote>
        <FieldError id={ALERT_NAME_ERROR_ID} message={alertNameError} />
      </FormGroup>

      <FormGroup
        label={t('Expression')}
        labelHelp={
          <FieldHelp field={t('Expression')}>
            {t('A PromQL expression that defines when the alert should fire.')}
          </FieldHelp>
        }
        isRequired
        fieldId="create-alert-rule-expression"
      >
        <TextArea
          id="create-alert-rule-expression"
          data-test={DataTestIDs.CreateAlertRuleWizard.ExpressionInput}
          value={draft.expression}
          onChange={(_event, value) => onChange('expression', value)}
          onBlur={() => setTouched((current) => ({ ...current, expression: true }))}
          rows={5}
          isRequired
          validated={expressionError !== null ? 'error' : 'default'}
          aria-describedby={expressionError !== null ? EXPRESSION_ERROR_ID : undefined}
        />
        <FieldError id={EXPRESSION_ERROR_ID} message={expressionError} />
      </FormGroup>

      <FormGroup label={t('Firing')} fieldId="create-alert-rule-firing" role="radiogroup" isStack>
        <Radio
          id="create-alert-rule-firing-immediately"
          name="firing"
          data-test={DataTestIDs.CreateAlertRuleWizard.FiringImmediately}
          label={t('Fire alert immediately when expression is met')}
          description={t(
            'Use for alerts that should open as soon as the query returns a non-empty result.',
          )}
          isChecked={draft.firing.mode === 'immediately'}
          onChange={() => onChange('firing', { mode: 'immediately' })}
        />
        <Radio
          id="create-alert-rule-firing-after"
          name="firing"
          data-test={DataTestIDs.CreateAlertRuleWizard.FiringAfter}
          label={t('Fire alert only if the expression is met for the following period of time')}
          description={t('Waits for the condition to remain true before opening the alert.')}
          isChecked={draft.firing.mode === 'after'}
          onChange={() => onChange('firing', defaultFiringPeriod())}
        />
        <FiringPeriod draft={draft} onChange={onChange} />
      </FormGroup>

      <SourceField draft={draft} onChange={onChange} />

      <SeveritySelect draft={draft} onChange={onChange} showErrors={showErrors} />

      <ClassificationFields draft={draft} onChange={onChange} />
      <AppendToField draft={draft} onChange={onChange} />
    </Form>
  );
};
