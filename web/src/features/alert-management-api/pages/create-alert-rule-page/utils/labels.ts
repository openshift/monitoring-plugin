// pkg/classification/validation.go: labelNameRegexp.
export const LABEL_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The payload derives these from the Severity, Alert scope and Component
// fields, so typing them as labels would be silently overwritten.
const SEVERITY_KEY = 'severity';
const CLASSIFICATION_KEY_PREFIX = 'openshift_io_alert_rule_';

/** Every message the label parser can return; finite so t(message) extracts. */
export type LabelMessage =
  | 'Each label must be in key=value format'
  | 'Label keys cannot be empty'
  | 'Label keys may only contain letters, digits and underscores'
  | 'Set the severity with the Severity field, not a label'
  | 'Set the alert scope and component with their own fields, not a label'
  | 'Label values cannot be empty'
  | 'Each label key may only be used once';

export type LabelParseResult = {
  labels: Record<string, string>;
  error: LabelMessage | null;
};

type ParsedEntry = { key: string; value: string } | { error: LabelMessage };

const parseEntry = (entry: string, labels: Record<string, string>): ParsedEntry => {
  const separator = entry.indexOf('=');
  if (separator === -1) {
    return { error: 'Each label must be in key=value format' };
  }
  const key = entry.slice(0, separator).trim();
  const value = entry.slice(separator + 1).trim();
  if (key === '') {
    return { error: 'Label keys cannot be empty' };
  }
  if (!LABEL_NAME_PATTERN.test(key)) {
    return { error: 'Label keys may only contain letters, digits and underscores' };
  }
  if (key === SEVERITY_KEY) {
    return { error: 'Set the severity with the Severity field, not a label' };
  }
  if (key.startsWith(CLASSIFICATION_KEY_PREFIX)) {
    return { error: 'Set the alert scope and component with their own fields, not a label' };
  }
  if (value === '') {
    return { error: 'Label values cannot be empty' };
  }
  if (Object.prototype.hasOwnProperty.call(labels, key)) {
    return { error: 'Each label key may only be used once' };
  }
  return { key, value };
};

/** The chip list view of the label text: one entry per line. */
export const labelEntries = (text: string): string[] =>
  text
    .split('\n')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

export const removeLabelEntry = (text: string, entry: string): string =>
  labelEntries(text)
    .filter((existing) => existing !== entry)
    .join('\n');

export const splitLabelInput = (input: string): string[] =>
  input.split(/[\s,]+/).filter((entry) => entry !== '');

export const parseLabelText = (text: string): LabelParseResult => {
  const labels = Object.create(null) as Record<string, string>;

  for (const entry of labelEntries(text)) {
    const parsed = parseEntry(entry, labels);
    if ('error' in parsed) {
      return { labels: {}, error: parsed.error };
    }
    labels[parsed.key] = parsed.value;
  }

  return { labels, error: null };
};

/** Moves the valid entries of the typed input into the chips; the rest stay typed. */
export const addLabelInput = (
  labelsText: string,
  input: string,
): { labelsText: string; rejected: string } => {
  const { labels } = parseLabelText(labelsText);
  const accepted = labelEntries(labelsText);
  const rejected: string[] = [];

  for (const entry of splitLabelInput(input)) {
    const parsed = parseEntry(entry, labels);
    if ('error' in parsed) {
      rejected.push(entry);
    } else {
      labels[parsed.key] = parsed.value;
      accepted.push(entry);
    }
  }

  return { labelsText: accepted.join('\n'), rejected: rejected.join(' ') };
};

export const labelInputError = (labelsText: string, input: string): LabelMessage | null =>
  parseLabelText([labelsText, ...splitLabelInput(input)].join('\n')).error;
