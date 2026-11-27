import {
  LAYERS,
  SEVERITIES,
  STEP_IDS,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type {
  ComponentChoice,
  Firing,
  LayerChoice,
  Placement,
  RuleDraft,
  StepId,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import {
  LABEL_NAME_PATTERN,
  labelInputError,
  parseLabelText,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/labels';
import type { Translate } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/translate';
import { untranslated } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/translate';

// Mirrors pkg/classification/validation.go: labelValueRegexp.
const LABEL_VALUE_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9_.-]*[A-Za-z0-9])?$/;

export const MAX_ALERT_NAME_LENGTH = 50;
export const MAX_COMPONENT_LENGTH = 253;

const ALERT_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

export const validateAlertName = (value: string, t: Translate): string | null => {
  const name = value.trim();

  if (name === '') {
    return t('Alert name is required');
  }
  if (name.length > MAX_ALERT_NAME_LENGTH) {
    return t('Alert name must be 50 characters or fewer');
  }
  if (!ALERT_NAME_PATTERN.test(name)) {
    return t('Alert name must be in PascalCase: no spaces, first letter of each word capitalized');
  }
  return null;
};

export const validateExpression = (value: string, t: Translate): string | null =>
  value.trim() === '' ? t('Expression is required') : null;

export const validateFiring = (firing: Firing, t: Translate): string | null => {
  if (firing.mode === 'immediately') {
    return null;
  }
  const amount = firing.amount.trim();
  if (amount === '') {
    return t('A firing duration is required');
  }
  if (!/^\d+$/.test(amount) || Number(amount) === 0) {
    return t('Enter a whole number above zero');
  }
  return null;
};

export const validateSeverity = (value: string, t: Translate): string | null => {
  if (value === '') {
    return t('Severity is required');
  }
  return (SEVERITIES as readonly string[]).includes(value)
    ? null
    : t('Severity must be one of critical, warning, info or none');
};

const validateSourceLabel = (labelName: string, error: string): string | null =>
  LABEL_NAME_PATTERN.test(labelName.trim()) ? null : error;

export const validateLayer = (choice: LayerChoice, t: Translate): string | null => {
  switch (choice.mode) {
    case 'automatic':
      return null;
    case 'from':
      return validateSourceLabel(
        choice.labelName,
        t('Alert scope label must be a valid Prometheus label name'),
      );
    default:
      return LAYERS.includes(choice.value) ? null : t('Alert scope must be cluster or namespace');
  }
};

export const validateComponent = (choice: ComponentChoice, t: Translate): string | null => {
  switch (choice.mode) {
    case 'automatic':
      return null;
    case 'from':
      return validateSourceLabel(
        choice.labelName,
        t('Component label must be a valid Prometheus label name'),
      );
    default: {
      const value = choice.value.trim();
      if (value === '') {
        return t('Component is required');
      }
      if (value.length > MAX_COMPONENT_LENGTH) {
        return t('Component must be 253 characters or fewer');
      }
      return LABEL_VALUE_PATTERN.test(value)
        ? null
        : t('Component may only contain letters, digits, dots, dashes and underscores');
    }
  }
};

export const validateSummary = (value: string, t: Translate): string | null =>
  value.trim() === '' ? t('Summary is required') : null;

export const validateRunbookUrl = (value: string | null, t: Translate): string | null => {
  if (value === null) {
    return null;
  }
  const url = value.trim();
  if (url === '') {
    return t('Runbook URL is required');
  }
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:'
      ? null
      : t('Runbook URL must be a valid http(s) URL');
  } catch {
    return t('Runbook URL must be a valid http(s) URL');
  }
};

export const validatePlacement = (placement: Placement, t: Translate): string | null => {
  if (placement.kind === 'platform') {
    return null;
  }
  if (placement.namespace.trim() === '') {
    return t('A namespace is required');
  }
  if (placement.prometheusRuleName.trim() === '') {
    return t('A PrometheusRule name is required');
  }
  return null;
};

const metadataErrors = (draft: RuleDraft): Array<string | null> => [
  validateSummary(draft.annotations.summary, untranslated),
  validateRunbookUrl(draft.annotations.runbookUrl, untranslated),
  parseLabelText(draft.labelsText, untranslated).error,
  labelInputError(draft.labelsText, draft.labelInput, untranslated),
];

export const isStepValid = (draft: RuleDraft, step: StepId): boolean => {
  const errors: Array<string | null> = (() => {
    switch (step) {
      case 'details':
        return [
          validateAlertName(draft.alertName, untranslated),
          validateExpression(draft.expression, untranslated),
          validateFiring(draft.firing, untranslated),
          validatePlacement(draft.placement, untranslated),
          validateSeverity(draft.severity, untranslated),
          validateLayer(draft.layer, untranslated),
          validateComponent(draft.component, untranslated),
        ];
      case 'metadata':
        return metadataErrors(draft);
      case 'review':
        return [];
    }
  })();

  return errors.every((error) => error === null);
};

export const isDraftValid = (draft: RuleDraft): boolean =>
  STEP_IDS.every((step) => isStepValid(draft, step));
