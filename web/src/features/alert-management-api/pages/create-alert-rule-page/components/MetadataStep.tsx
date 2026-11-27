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

const LabelsField = ({ draft, onChange }: { draft: RuleDraft; onChange: DraftUpdate }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { labelsText, labelInput } = draft;
  // Errors wait for an add attempt so a half-typed label is not flagged. Text
  // already in the draft on mount was rejected before the user left the step.
  const [showError, setShowError] = useState(labelInput !== '');
  const entries = labelEntries(labelsText);

  const addTypedLabels = () => {
    if (labelInput.trim() === '') {
      return;
    }
    const added = addLabelInput(labelsText, labelInput, t);
    onChange('labelsText', added.labelsText);
    onChange('labelInput', added.rejected);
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
            setShowError(false);
          }}
          onBlur={addTypedLabels}
          // TextInputGroupMain puts unknown props on its wrapper; these belong on the input.
          inputProps={{
            'data-test': DataTestIDs.CreateAlertRuleWizard.LabelEntryInput,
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
      <FieldError message={showError ? labelInputError(labelsText, labelInput, t) : null} />
    </>
  );
};

export const MetadataStep = ({ draft, onChange }: { draft: RuleDraft; onChange: DraftUpdate }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);
  const { runbookUrl } = draft.annotations;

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
          placeholder={t('Node CPU Critical - {{ $labels.instance }}')}
        />
        <FieldNote>
          {t(
            'Templating an annotation allows you to create a reusable structure for annotations with placeholders that can be filled with specific values when the annotation is applied.',
          )}
        </FieldNote>
        <FieldError
          message={
            draft.annotations.summary === '' ? null : validateSummary(draft.annotations.summary, t)
          }
        />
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
        <LabelsField draft={draft} onChange={onChange} />
      </FormGroup>

      <FormGroup fieldId="create-alert-rule-runbook">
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
          >
            <TextInput
              id="create-alert-rule-runbook-url"
              data-test={DataTestIDs.CreateAlertRuleWizard.RunbookUrlInput}
              value={runbookUrl}
              onChange={(_event, value) => setAnnotation('runbookUrl', value)}
              placeholder="https://"
            />
            <FieldError message={validateRunbookUrl(runbookUrl, t)} />
          </FormGroup>
        )}
      </FormGroup>
    </Form>
  );
};
