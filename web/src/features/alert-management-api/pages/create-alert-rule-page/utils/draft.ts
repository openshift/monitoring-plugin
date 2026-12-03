// The prototype's third step ("Target clusters") targets an ACM fleet; it is
// deferred until multi-cluster support lands, leaving three steps for MVP.
export const STEP_IDS = ['details', 'metadata', 'review'] as const;

export type StepId = (typeof STEP_IDS)[number];

export const STEP_TITLES: Record<StepId, string> = {
  details: 'Alert rules details',
  metadata: 'Metadata and notifications',
  review: 'Review and create',
};

export const LAYERS = ['cluster', 'namespace'] as const;
export type Layer = (typeof LAYERS)[number];

export const SEVERITIES = ['critical', 'warning', 'info', 'none'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const DURATION_UNITS = ['s', 'm', 'h', 'd'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

export const DURATION_UNIT_LABELS: Record<DurationUnit, string> = {
  s: 'Seconds',
  m: 'Minutes',
  h: 'Hours',
  d: 'Days',
};

export type Placement =
  | { kind: 'platform' }
  | { kind: 'prometheus-rule'; namespace: string; prometheusRuleName: string };

// The backend creates and reuses this AlertingRule for every platform alert.
export const PLATFORM_ALERTING_RULE = {
  name: 'platform-alert-rules',
  namespace: 'openshift-monitoring',
} as const;

export type PrometheusRulePlacement = Extract<Placement, { kind: 'prometheus-rule' }>;

/** Whether the user picks an existing PrometheusRule or names a new one. */
export type TargetMode = 'existing' | 'new';

/** The prototype's "Source" field: platform AlertingRule vs user PrometheusRule. */
export const RULE_SOURCES = ['platform', 'user'] as const;
export type RuleSource = (typeof RULE_SOURCES)[number];

export const sourceOf = (placement: Placement): RuleSource =>
  placement.kind === 'platform' ? 'platform' : 'user';

export const placementForSource = (source: RuleSource): Placement =>
  source === 'platform'
    ? { kind: 'platform' }
    : { kind: 'prometheus-rule', namespace: '', prometheusRuleName: '' };

export type Firing =
  | { mode: 'immediately' }
  | { mode: 'after'; amount: string; unit: DurationUnit };

export type ClassificationChoice<Value extends string> =
  | { mode: 'automatic' }
  | { mode: 'value'; value: Value }
  | { mode: 'from'; labelName: string };

export type LayerChoice = ClassificationChoice<Layer>;
/** `custom` keeps the free-text editor open even when the value names a preset. */
export type ComponentChoice =
  | { mode: 'automatic' }
  | { mode: 'value'; value: string; custom?: boolean }
  | { mode: 'from'; labelName: string };

export type Annotations = {
  summary: string;
  description: string;
  /** null until the user ticks "Add Runbook URL"; '' once ticked but not yet typed. */
  runbookUrl: string | null;
};

export type RuleDraft = {
  alertName: string;
  expression: string;
  firing: Firing;
  severity: '' | Severity;
  layer: LayerChoice;
  component: ComponentChoice;
  placement: Placement;
  targetMode: TargetMode;
  annotations: Annotations;
  labelsText: string;
  // Typed but not yet a chip. Rejected entries wait here so they block Next
  // instead of vanishing when focus moves to the button.
  labelInput: string;
};

export const initialDraft = (): RuleDraft => ({
  alertName: '',
  expression: '',
  firing: { mode: 'immediately' },
  severity: '',
  layer: { mode: 'automatic' },
  component: { mode: 'automatic' },
  placement: { kind: 'platform' },
  targetMode: 'existing',
  annotations: { summary: '', description: '', runbookUrl: null },
  labelsText: '',
  labelInput: '',
});

// The mockup presets "5 Minutes" when the period-of-time radio is chosen.
export const defaultFiringPeriod = (): Firing => ({ mode: 'after', amount: '5', unit: 'm' });
