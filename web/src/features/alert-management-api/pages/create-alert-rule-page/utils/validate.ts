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
import type { LabelMessage } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/labels';

// Validators return message keys, not translated text: the UI translates them
// at the point of display, and validity checks never need the copy at all.
// The unions are finite so i18next-cli resolves t(message) and extracts each key.

/** Every message a validator can return, plus the label parser's. */
export type RuleMessage = ValidationMessage | LabelMessage;

export type ValidationMessage =
  | 'Alert name is required'
  | 'Alert name must be fewer than 50 characters'
  | 'Alert name must contain only uppercase and lowercase letters'
  | 'Expression is required'
  | 'A firing duration is required'
  | 'Enter a whole number above zero'
  | 'Severity is required'
  | 'Severity must be one of critical, warning, info or none'
  | 'Alert scope label must be a valid Prometheus label name'
  | 'Alert scope must be cluster or namespace'
  | 'Component label must be a valid Prometheus label name'
  | 'Component is required'
  | 'Component must be 253 characters or fewer'
  | 'Component may only contain letters, digits, dots, dashes and underscores'
  | 'Summary is required'
  | 'Runbook URL is required'
  | 'Runbook URL must be a valid http(s) URL'
  | 'A project is required'
  | 'A PrometheusRule name is required'
  | 'PrometheusRule name must be a valid DNS subdomain name'
  | 'PrometheusRule selection is required';

// Mirrors pkg/classification/validation.go: labelValueRegexp.
const LABEL_VALUE_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9_.-]*[A-Za-z0-9])?$/;

export const MAX_ALERT_NAME_LENGTH = 49;
export const MAX_COMPONENT_LENGTH = 253;
export const MAX_PROMETHEUS_RULE_NAME_LENGTH = 253;
// RFC 1123 caps each dot-separated label of a subdomain name at 63 characters.
const MAX_DNS_LABEL_LENGTH = 63;

const ALERT_NAME_PATTERN = /^[A-Za-z]+$/;
// RFC 1123 DNS subdomain name, required for most Kubernetes object metadata.name values.
const DNS_SUBDOMAIN_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

export const validateAlertName = (value: string): ValidationMessage | null => {
  const name = value.trim();

  if (name === '') {
    return 'Alert name is required';
  }
  if (name.length > MAX_ALERT_NAME_LENGTH) {
    return 'Alert name must be fewer than 50 characters';
  }
  if (!ALERT_NAME_PATTERN.test(name)) {
    return 'Alert name must contain only uppercase and lowercase letters';
  }
  return null;
};

export const validateExpression = (value: string): ValidationMessage | null =>
  value.trim() === '' ? 'Expression is required' : null;

export const validateFiring = (firing: Firing): ValidationMessage | null => {
  if (firing.mode === 'immediately') {
    return null;
  }
  const amount = firing.amount.trim();
  if (amount === '') {
    return 'A firing duration is required';
  }
  if (!/^\d+$/.test(amount) || Number(amount) === 0) {
    return 'Enter a whole number above zero';
  }
  return null;
};

export const validateSeverity = (value: string): ValidationMessage | null => {
  if (value === '') {
    return 'Severity is required';
  }
  return (SEVERITIES as readonly string[]).includes(value)
    ? null
    : 'Severity must be one of critical, warning, info or none';
};

export const validateLayer = (choice: LayerChoice): ValidationMessage | null => {
  switch (choice.mode) {
    case 'automatic':
      return null;
    case 'from':
      return LABEL_NAME_PATTERN.test(choice.labelName.trim())
        ? null
        : 'Alert scope label must be a valid Prometheus label name';
    default:
      return LAYERS.includes(choice.value) ? null : 'Alert scope must be cluster or namespace';
  }
};

export const validateComponent = (choice: ComponentChoice): ValidationMessage | null => {
  switch (choice.mode) {
    case 'automatic':
      return null;
    case 'from':
      return LABEL_NAME_PATTERN.test(choice.labelName.trim())
        ? null
        : 'Component label must be a valid Prometheus label name';
    default: {
      const value = choice.value.trim();
      if (value === '') {
        return 'Component is required';
      }
      if (value.length > MAX_COMPONENT_LENGTH) {
        return 'Component must be 253 characters or fewer';
      }
      return LABEL_VALUE_PATTERN.test(value)
        ? null
        : 'Component may only contain letters, digits, dots, dashes and underscores';
    }
  }
};

export const validateSummary = (value: string): ValidationMessage | null =>
  value.trim() === '' ? 'Summary is required' : null;

export const validateRunbookUrl = (value: string | null): ValidationMessage | null => {
  if (value === null) {
    return null;
  }
  const url = value.trim();
  if (url === '') {
    return 'Runbook URL is required';
  }
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:'
      ? null
      : 'Runbook URL must be a valid http(s) URL';
  } catch {
    return 'Runbook URL must be a valid http(s) URL';
  }
};

export const validatePrometheusRuleName = (name: string): ValidationMessage | null => {
  if (name === '') {
    return 'A PrometheusRule name is required';
  }
  if (
    name.length > MAX_PROMETHEUS_RULE_NAME_LENGTH ||
    name.split('.').some((label) => label.length > MAX_DNS_LABEL_LENGTH) ||
    !DNS_SUBDOMAIN_PATTERN.test(name)
  ) {
    return 'PrometheusRule name must be a valid DNS subdomain name';
  }
  return null;
};

export const validatePlacement = (placement: Placement): ValidationMessage | null => {
  if (placement.kind === 'platform') {
    return null;
  }
  // The dialog scopes the project and name requirements to its own fields;
  // here the target is either a complete selection or missing.
  return placement.namespace !== '' && placement.prometheusRuleName !== ''
    ? null
    : 'PrometheusRule selection is required';
};

export const isStepValid = (draft: RuleDraft, step: StepId): boolean => {
  const errors: Array<RuleMessage | null> = (() => {
    switch (step) {
      case 'details':
        return [
          validateAlertName(draft.alertName),
          validateExpression(draft.expression),
          validateFiring(draft.firing),
          validatePlacement(draft.placement),
          validateSeverity(draft.severity),
          validateLayer(draft.layer),
          validateComponent(draft.component),
        ];
      case 'metadata':
        return [
          validateSummary(draft.annotations.summary),
          validateRunbookUrl(draft.annotations.runbookUrl),
          parseLabelText(draft.labelsText).error,
          labelInputError(draft.labelsText, draft.labelInput),
        ];
      case 'review':
        return [];
    }
  })();

  return errors.every((error) => error === null);
};

export const isDraftValid = (draft: RuleDraft): boolean =>
  STEP_IDS.every((step) => isStepValid(draft, step));
