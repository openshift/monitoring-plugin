import {
  Alert,
  Button,
  Flex,
  FlexItem,
  FormGroup,
  FormSelect,
  FormSelectOption,
  TextInput,
} from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import { NamespaceSelector } from '@/features/alert-management-api/components/NamespaceSelector';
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
// Existing rule names are prefixed so a rule literally named "create-new"
// cannot be mistaken for the create action.
const RULE_OPTION_PREFIX = 'rule:';
const NAMESPACE_FIELD_ID = 'create-alert-rule-target-namespace';
const NAMESPACE_ERROR_ID = `${NAMESPACE_FIELD_ID}-error`;
const RULE_NAME_FIELD_ID = 'create-alert-rule-target-rule-name';
const RULE_ERROR_ID = 'create-alert-rule-target-rule-error';

const UserTargetFields = ({
  placement,
  isNewRule,
  onChange,
}: {
  placement: PrometheusRulePlacement;
  isNewRule: boolean;
  onChange: DraftUpdate;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const {
    namespaces,
    isLoading: namespacesLoading,
    isError: namespacesError,
    refetch: refetchNamespaces,
  } = useNamespaceOptions();
  const {
    rules,
    isLoading: rulesLoading,
    isError: rulesError,
    isSuccess: rulesLoaded,
    refetch: refetchRules,
  } = usePrometheusRuleTargets(placement.namespace);

  // Only default to a new rule after successfully loading an empty list.
  const isNew =
    isNewRule || (rulesLoaded && rules.length === 0 && placement.prometheusRuleName === '');

  const update = (next: Partial<PrometheusRulePlacement>) =>
    onChange('placement', { ...placement, ...next });

  const placementError = validatePlacement(placement);
  const namespaceError = placement.namespace.trim() === '' ? placementError : null;
  const ruleError = placement.namespace.trim() === '' ? null : placementError;

  return (
    <>
      <FormGroup label={t('Namespace')} isRequired fieldId={NAMESPACE_FIELD_ID}>
        <NamespaceSelector
          isSingleSelect
          options={namespaces.map((namespace) => ({ value: namespace, label: namespace }))}
          selected={placement.namespace === '' ? [] : [placement.namespace]}
          toggleProps={{
            id: NAMESPACE_FIELD_ID,
            'data-test': DataTestIDs.CreateAlertRuleWizard.TargetNamespaceSelect,
            isDisabled: namespacesLoading,
            status: namespaceError !== null ? 'danger' : undefined,
            'aria-invalid': namespaceError !== null,
            'aria-describedby': namespaceError !== null ? NAMESPACE_ERROR_ID : undefined,
          }}
          onChange={([namespace]) => {
            onChange('targetMode', 'existing');
            update({ namespace, prometheusRuleName: '' });
          }}
        />
        <FieldError id={NAMESPACE_ERROR_ID} message={namespaceError} />
        {namespacesError && (
          <Alert isInline variant="danger" title={t('Namespaces could not be loaded.')}>
            <Button variant="link" isInline onClick={() => void refetchNamespaces()}>
              {t('Retry')}
            </Button>
          </Alert>
        )}
      </FormGroup>

      <Flex gap={{ default: 'gapMd' }} alignItems={{ default: 'alignItemsFlexStart' }}>
        <FlexItem flex={{ default: 'flex_1' }}>
          <FormGroup label={t('PrometheusRule')} isRequired fieldId="create-alert-rule-target-rule">
            <FormSelect
              id="create-alert-rule-target-rule"
              data-test={DataTestIDs.CreateAlertRuleWizard.TargetRuleSelect}
              value={
                isNew
                  ? CREATE_NEW
                  : placement.prometheusRuleName === ''
                    ? ''
                    : RULE_OPTION_PREFIX + placement.prometheusRuleName
              }
              isDisabled={placement.namespace === '' || rulesLoading}
              validated={!isNew && ruleError !== null ? 'error' : 'default'}
              aria-describedby={!isNew && ruleError !== null ? RULE_ERROR_ID : undefined}
              onChange={(_event, value) => {
                if (value === CREATE_NEW) {
                  onChange('targetMode', 'new');
                  update({ prometheusRuleName: '' });
                  return;
                }
                onChange('targetMode', 'existing');
                update({
                  prometheusRuleName: value.startsWith(RULE_OPTION_PREFIX)
                    ? value.slice(RULE_OPTION_PREFIX.length)
                    : '',
                });
              }}
            >
              <FormSelectOption
                value=""
                label={t('Select an existing PrometheusRule')}
                isDisabled
              />
              {rules.map((rule) => (
                <FormSelectOption
                  key={rule.name}
                  value={RULE_OPTION_PREFIX + rule.name}
                  label={rule.name}
                />
              ))}
              <FormSelectOption value={CREATE_NEW} label={t('Create a new PrometheusRule')} />
            </FormSelect>
            {!isNew && <FieldError id={RULE_ERROR_ID} message={ruleError} />}
            {rulesError && (
              <Alert isInline variant="danger" title={t('PrometheusRules could not be loaded.')}>
                <Button variant="link" isInline onClick={() => void refetchRules()}>
                  {t('Retry')}
                </Button>
              </Alert>
            )}
          </FormGroup>
        </FlexItem>
        {isNew && (
          <FlexItem flex={{ default: 'flex_1' }}>
            <FormGroup label={t('New PrometheusRule name')} isRequired fieldId={RULE_NAME_FIELD_ID}>
              <TextInput
                id={RULE_NAME_FIELD_ID}
                data-test={DataTestIDs.CreateAlertRuleWizard.TargetNewRuleInput}
                value={placement.prometheusRuleName}
                isRequired
                validated={ruleError !== null ? 'error' : 'default'}
                aria-describedby={ruleError !== null ? RULE_ERROR_ID : undefined}
                onChange={(_event, prometheusRuleName) => {
                  onChange('targetMode', 'new');
                  update({ prometheusRuleName });
                }}
                placeholder={t('e.g., team-a-alert-rules')}
              />
              <FieldError id={RULE_ERROR_ID} message={ruleError} />
            </FormGroup>
          </FlexItem>
        )}
      </Flex>
    </>
  );
};

export const AppendToField = ({ draft, onChange }: { draft: RuleDraft; onChange: DraftUpdate }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const placement = draft.placement;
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
        <UserTargetFields
          placement={placement}
          isNewRule={draft.targetMode === 'new'}
          onChange={onChange}
        />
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
