import {
  Checkbox,
  Form,
  FormGroup,
  Label,
  LabelGroup,
  TextArea,
  TextInput,
  TextInputGroup,
  TextInputGroupMain,
} from '@patternfly/react-core';
import type { KeyboardEvent } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  FieldError,
  FieldHelp,
  FieldNote,
} from '@/features/alert-management-api/pages/create-alert-rule-page/components/FieldMessages';
import type { DraftUpdate } from '@/features/alert-management-api/pages/create-alert-rule-page/hooks/useRuleDraft';
import type { RuleDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import {
  addLabelInput,
  labelEntries,
  labelInputError,
  removeLabelEntry,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/labels';
import {
  validateRunbookUrl,
  validateSummary,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';
import { DataTestIDs } from '@/shared/constants/data-test';

const SUMMARY_ERROR_ID = 'create-alert-rule-summary-error';
const LABELS_ERROR_ID = 'create-alert-rule-labels-error';
const RUNBOOK_URL_ERROR_ID = 'create-alert-rule-runbook-url-error';

const LabelsField = ({
  draft,
  onChange,
  showErrors,
}: {
  draft: RuleDraft;
  onChange: DraftUpdate;
  showErrors: boolean;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { labelsText, labelInput } = draft;
  // Errors wait for an add attempt so a half-typed label is not flagged. Text
  // already in the draft on mount was rejected before the user left the step.
  const [showError, setShowError] = useState(labelInput !== '');
  // An attempt reveals the error, but editing the input hides it until the
  // entry is committed again.
  const [dismissed, setDismissed] = useState(false);
  const entries = labelEntries(labelsText);
  const labelsError =
    showError || (showErrors && !dismissed) ? labelInputError(labelsText, labelInput) : null;

  const addTypedLabels = () => {
    if (labelInput.trim() === '') {
      return;
    }
    const added = addLabelInput(labelsText, labelInput);
    onChange('labelsText', added.labelsText);
    onChange('labelInput', added.rejected);
    setDismissed(false);
    setShowError(true);
  };

  return (
    <>
      <TextInputGroup>
        <TextInputGroupMain
          inputId="create-alert-rule-labels"
          aria-label={t('Add label')}
          value={labelInput}
          placeholder={t('e.g. team=platform')}
          onChange={(_event, value) => {
            onChange('labelInput', value);
            setDismissed(true);
            setShowError(false);
          }}
          onBlur={addTypedLabels}
          // TextInputGroupMain puts unknown props on its wrapper; these belong on the input.
          inputProps={{
            'data-test': DataTestIDs.CreateAlertRuleWizard.LabelEntryInput,
            'aria-describedby': labelsError !== null ? LABELS_ERROR_ID : undefined,
            'aria-invalid': labelsError !== null,
            onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addTypedLabels();
              }
            },
          }}
        >
          {entries.length > 0 && (
            <LabelGroup aria-label={t('Labels')}>
              {entries.map((entry) => (
                <Label
                  key={entry}
                  color="blue"
                  onClose={() => onChange('labelsText', removeLabelEntry(labelsText, entry))}
                  closeBtnAriaLabel={t('Remove label {{label}}', { label: entry })}
                >
                  {entry}
                </Label>
              ))}
            </LabelGroup>
          )}
        </TextInputGroupMain>
      </TextInputGroup>
      <FieldNote>
        {t('Add labels as key=value, separated by spaces or commas, then press Enter.')}
      </FieldNote>
      <FieldError id={LABELS_ERROR_ID} message={labelsError} />
    </>
  );
};

export const MetadataStep = ({
  draft,
  onChange,
  showErrors,
}: {
  draft: RuleDraft;
  onChange: DraftUpdate;
  showErrors: boolean;
}) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { runbookUrl } = draft.annotations;
  const [summaryTouched, setSummaryTouched] = useState(false);

  const summaryError =
    showErrors || summaryTouched || draft.annotations.summary !== ''
      ? validateSummary(draft.annotations.summary)
      : null;
  const runbookError = runbookUrl === null ? null : validateRunbookUrl(runbookUrl);

  const setAnnotation = <K extends keyof RuleDraft['annotations']>(
    key: K,
    value: RuleDraft['annotations'][K],
  ) => onChange('annotations', { ...draft.annotations, [key]: value });

  return (
    <Form>
      <FormGroup label={t('Summary')} isRequired fieldId="create-alert-rule-summary">
        <TextInput
          id="create-alert-rule-summary"
          data-test={DataTestIDs.CreateAlertRuleWizard.SummaryInput}
          value={draft.annotations.summary}
          onChange={(_event, value) => setAnnotation('summary', value)}
          onBlur={() => setSummaryTouched(true)}
          isRequired
          validated={summaryError !== null ? 'error' : 'default'}
          aria-describedby={summaryError !== null ? SUMMARY_ERROR_ID : undefined}
          placeholder={t('Node CPU Critical - {{ $labels.instance }}')}
        />
        <FieldNote>
          {t(
            'Templating an annotation allows you to create a reusable structure for annotations with placeholders that can be filled with specific values when the annotation is applied.',
          )}
        </FieldNote>
        <FieldError id={SUMMARY_ERROR_ID} message={summaryError} />
      </FormGroup>

      <FormGroup
        label={t('Description (templated)')}
        labelHelp={
          <FieldHelp field={t('Description (templated)')}>
            {t(
              'Template annotations with placeholders that can be filled with specific values when the annotation is applied.',
            )}
          </FieldHelp>
        }
        fieldId="create-alert-rule-description"
      >
        <TextArea
          id="create-alert-rule-description"
          data-test={DataTestIDs.CreateAlertRuleWizard.DescriptionInput}
          value={draft.annotations.description}
          onChange={(_event, value) => setAnnotation('description', value)}
          rows={4}
          placeholder={t(
            'VM {{ $labels.name }} in namespace {{ $labels.namespace }} is using {{ $value }} % of its CPU budget.',
          )}
        />
      </FormGroup>

      <FormGroup label={t('Labels (key=value)')} fieldId="create-alert-rule-labels">
        <LabelsField draft={draft} onChange={onChange} showErrors={showErrors} />
      </FormGroup>

      <FormGroup fieldId="create-alert-rule-runbook" isStack>
        <Checkbox
          id="create-alert-rule-runbook-toggle"
          data-test={DataTestIDs.CreateAlertRuleWizard.RunbookToggle}
          label={t('Add Runbook URL')}
          isChecked={runbookUrl !== null}
          onChange={(_event, checked) => setAnnotation('runbookUrl', checked ? '' : null)}
          body={t(
            'Runbooks provide clear, step-by-step instructions for completing a specific task. Add a URL to your alert rule that will be shown when the alert is firing.',
          )}
        />
        {runbookUrl !== null && (
          <FormGroup
            label={t('URL')}
            labelHelp={
              <FieldHelp field={t('URL')}>{t('The URL to the runbook for this alert.')}</FieldHelp>
            }
            isRequired
            fieldId="create-alert-rule-runbook-url"
            isStack
          >
            <TextInput
              id="create-alert-rule-runbook-url"
              data-test={DataTestIDs.CreateAlertRuleWizard.RunbookUrlInput}
              value={runbookUrl}
              onChange={(_event, value) => setAnnotation('runbookUrl', value)}
              isRequired
              validated={runbookError !== null ? 'error' : 'default'}
              aria-describedby={runbookError !== null ? RUNBOOK_URL_ERROR_ID : undefined}
              placeholder="https://"
            />
            <FieldError id={RUNBOOK_URL_ERROR_ID} message={runbookError} />
          </FormGroup>
        )}
      </FormGroup>
    </Form>
  );
};
