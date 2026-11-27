import { initialDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type { Layer } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import {
  isDraftValid,
  isStepValid,
  MAX_ALERT_NAME_LENGTH,
  MAX_COMPONENT_LENGTH,
  validateAlertName,
  validateComponent,
  validateExpression,
  validateFiring,
  validateLayer,
  validatePlacement,
  validateRunbookUrl,
  validateSeverity,
  validateSummary,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';

// Marks translated copy so a message that skips t() fails the assertion.
const t = (key: string) => `t:${key}`;

describe('validateAlertName', () => {
  it('rejects empty and whitespace-only names', () => {
    expect(validateAlertName('', t)).toBe('t:Alert name is required');
    expect(validateAlertName('   ', t)).toBe('t:Alert name is required');
  });

  it('rejects names longer than 50 characters', () => {
    expect(validateAlertName('a'.repeat(MAX_ALERT_NAME_LENGTH + 1), t)).toBe(
      't:Alert name must be 50 characters or fewer',
    );
  });

  it('accepts a name of exactly 50 characters', () => {
    expect(validateAlertName(`H${'a'.repeat(MAX_ALERT_NAME_LENGTH - 1)}`, t)).toBeNull();
  });

  it.each(['My alert', 'My-Alert', '1Alert', 'My.Alert', 'highMemory', 'My_Alert'])(
    'rejects %s',
    (name) => {
      expect(validateAlertName(name, t)).toBe(
        't:Alert name must be in PascalCase: no spaces, first letter of each word capitalized',
      );
    },
  );

  it.each(['HighMemory', 'NodeCPUHigh', 'EtcdLeaderElectionFailed'])('accepts %s', (name) => {
    expect(validateAlertName(name, t)).toBeNull();
  });
});

describe('validateExpression', () => {
  it('rejects an empty or whitespace-only expression', () => {
    expect(validateExpression('', t)).toBe('t:Expression is required');
    expect(validateExpression('  \n ', t)).toBe('t:Expression is required');
  });

  it('accepts any non-empty expression, since MVP does not parse PromQL', () => {
    expect(validateExpression('sum(rate(http_requests_total[5m])) > 10', t)).toBeNull();
    expect(validateExpression('not valid promql at all', t)).toBeNull();
  });
});

describe('validateFiring', () => {
  it('needs no period when firing immediately', () => {
    expect(validateFiring({ mode: 'immediately' }, t)).toBeNull();
  });

  it('needs an amount when firing after a period', () => {
    expect(validateFiring({ mode: 'after', amount: '  ', unit: 'm' }, t)).toBe(
      't:A firing duration is required',
    );
  });

  it.each(['0', '1.5', '-5', 'five'])('rejects the amount %s', (amount) => {
    expect(validateFiring({ mode: 'after', amount, unit: 'm' }, t)).toBe(
      't:Enter a whole number above zero',
    );
  });

  it.each(['1', '5', '90'])('accepts the amount %s', (amount) => {
    expect(validateFiring({ mode: 'after', amount, unit: 'm' }, t)).toBeNull();
  });
});

describe('validateSeverity', () => {
  it('requires a severity, unlike the server which only validates it when present', () => {
    expect(validateSeverity('', t)).toBe('t:Severity is required');
  });

  it('rejects a value outside the server enum', () => {
    expect(validateSeverity('fatal', t)).toBe(
      't:Severity must be one of critical, warning, info or none',
    );
  });

  it.each(['critical', 'warning', 'info', 'none'])('accepts %s', (severity) => {
    expect(validateSeverity(severity, t)).toBeNull();
  });
});

describe('annotations', () => {
  it('requires a summary', () => {
    expect(validateSummary('', t)).toBe('t:Summary is required');
    expect(validateSummary('   ', t)).toBe('t:Summary is required');
    expect(validateSummary('The pod is crash looping', t)).toBeNull();
  });

  it('accepts no runbook URL, since it is optional', () => {
    expect(validateRunbookUrl(null, t)).toBeNull();
  });

  it('requires a runbook URL once the runbook is opted into', () => {
    expect(validateRunbookUrl('', t)).toBe('t:Runbook URL is required');
    expect(validateRunbookUrl('   ', t)).toBe('t:Runbook URL is required');
  });

  it.each(['not-a-url', 'example.com/runbook', 'ftp://example.com/runbook'])(
    'rejects %s',
    (url) => {
      expect(validateRunbookUrl(url, t)).toBe('t:Runbook URL must be a valid http(s) URL');
    },
  );

  it.each(['https://example.com/runbook', 'http://wiki.local/x'])('accepts %s', (url) => {
    expect(validateRunbookUrl(url, t)).toBeNull();
  });
});

describe('validateLayer', () => {
  it('accepts automatic without a value', () => {
    expect(validateLayer({ mode: 'automatic' }, t)).toBeNull();
  });

  it.each(['cluster', 'namespace'])('accepts the value %s', (value) => {
    expect(validateLayer({ mode: 'value', value: value as Layer }, t)).toBeNull();
  });

  it('rejects a value outside the layer enum', () => {
    expect(validateLayer({ mode: 'value', value: 'clusterish' as Layer }, t)).toBe(
      't:Alert scope must be cluster or namespace',
    );
  });

  it('requires a valid label name when deriving from a label', () => {
    expect(validateLayer({ mode: 'from', labelName: '' }, t)).toBe(
      't:Alert scope label must be a valid Prometheus label name',
    );
    expect(validateLayer({ mode: 'from', labelName: 'team-name' }, t)).toBe(
      't:Alert scope label must be a valid Prometheus label name',
    );
    expect(validateLayer({ mode: 'from', labelName: 'team' }, t)).toBeNull();
  });
});

describe('validateComponent', () => {
  it('accepts automatic without a value', () => {
    expect(validateComponent({ mode: 'automatic' }, t)).toBeNull();
  });

  it('requires a value in value mode', () => {
    expect(validateComponent({ mode: 'value', value: '  ' }, t)).toBe('t:Component is required');
  });

  it('rejects a value longer than the server limit', () => {
    expect(
      validateComponent({ mode: 'value', value: 'a'.repeat(MAX_COMPONENT_LENGTH + 1) }, t),
    ).toBe('t:Component must be 253 characters or fewer');
  });

  it.each(['-kube', 'kube-', 'kube.apiserver!', 'kube apiserver'])('rejects %s', (value) => {
    expect(validateComponent({ mode: 'value', value }, t)).toBe(
      't:Component may only contain letters, digits, dots, dashes and underscores',
    );
  });

  it.each(['kube-apiserver', 'team.v1', 'Teams_1', 'a'])('accepts %s', (value) => {
    expect(validateComponent({ mode: 'value', value }, t)).toBeNull();
  });

  it('requires a valid label name when deriving from a label', () => {
    expect(validateComponent({ mode: 'from', labelName: '1team' }, t)).toBe(
      't:Component label must be a valid Prometheus label name',
    );
    expect(validateComponent({ mode: 'from', labelName: 'team' }, t)).toBeNull();
  });
});

describe('validatePlacement', () => {
  const userDefined = (overrides: { namespace?: string; prometheusRuleName?: string }) => ({
    kind: 'prometheus-rule' as const,
    namespace: 'team-a',
    prometheusRuleName: 'team-a-rules',
    ...overrides,
  });

  it('needs no target for platform placement', () => {
    expect(validatePlacement({ kind: 'platform' }, t)).toBeNull();
  });

  it('needs a namespace for user-defined placement', () => {
    expect(validatePlacement(userDefined({ namespace: '  ' }), t)).toBe(
      't:A namespace is required',
    );
  });

  it('needs a PrometheusRule name for user-defined placement', () => {
    expect(validatePlacement(userDefined({ prometheusRuleName: '' }), t)).toBe(
      't:A PrometheusRule name is required',
    );
  });

  it('accepts a complete target', () => {
    expect(validatePlacement(userDefined({}), t)).toBeNull();
  });
});

describe('isStepValid', () => {
  const completeDetails = {
    alertName: 'HighMemory',
    expression: 'up == 0',
    severity: 'critical' as const,
  };
  const completeMetadata = {
    annotations: { summary: 'x', description: '', runbookUrl: null },
  };

  it('needs name, expression, severity and a usable firing period on the details step', () => {
    expect(isStepValid(initialDraft(), 'details')).toBe(false);
    expect(isStepValid({ ...initialDraft(), ...completeDetails, severity: '' }, 'details')).toBe(
      false,
    );
    expect(isStepValid({ ...initialDraft(), ...completeDetails }, 'details')).toBe(true);
    expect(
      isStepValid(
        {
          ...initialDraft(),
          ...completeDetails,
          firing: { mode: 'after', amount: '0', unit: 'm' },
        },
        'details',
      ),
    ).toBe(false);
  });

  it('rejects an incomplete placement and a broken classification on the details step', () => {
    expect(
      isStepValid(
        {
          ...initialDraft(),
          ...completeDetails,
          placement: {
            kind: 'prometheus-rule',
            namespace: 'team-a',
            prometheusRuleName: '',
          },
        },
        'details',
      ),
    ).toBe(false);
    expect(
      isStepValid(
        { ...initialDraft(), ...completeDetails, component: { mode: 'value', value: '-kube' } },
        'details',
      ),
    ).toBe(false);
  });

  it('leaves summary, runbook and labels to the metadata step', () => {
    expect(isStepValid(initialDraft(), 'metadata')).toBe(false);
    expect(isStepValid({ ...initialDraft(), ...completeMetadata }, 'metadata')).toBe(true);
    expect(
      isStepValid({ ...initialDraft(), ...completeMetadata, labelsText: 'no-equals' }, 'metadata'),
    ).toBe(false);
    expect(
      isStepValid(
        {
          ...initialDraft(),
          ...completeMetadata,
          annotations: { summary: 'x', description: '', runbookUrl: 'nope' },
        },
        'metadata',
      ),
    ).toBe(false);
  });

  it('blocks the metadata step while the label input holds a rejected entry', () => {
    const metadata = { ...initialDraft(), ...completeMetadata };
    expect(isStepValid({ ...metadata, labelInput: 'bad' }, 'metadata')).toBe(false);
    expect(isStepValid({ ...metadata, labelInput: 'team=a' }, 'metadata')).toBe(true);
  });

  it('always lets the review step through', () => {
    expect(isStepValid(initialDraft(), 'review')).toBe(true);
  });
});

describe('isDraftValid', () => {
  const complete = {
    ...initialDraft(),
    alertName: 'HighMemory',
    expression: 'up == 0',
    severity: 'critical' as const,
    annotations: { summary: 'x', description: '', runbookUrl: null },
  };

  it('accepts a draft whose every step is valid', () => {
    expect(isDraftValid(complete)).toBe(true);
  });

  it('rejects a draft with any invalid step, not just the current one', () => {
    expect(isDraftValid({ ...complete, alertName: '' })).toBe(false);
    expect(
      isDraftValid({ ...complete, annotations: { ...complete.annotations, summary: '' } }),
    ).toBe(false);
    expect(isDraftValid({ ...complete, labelsText: 'team' })).toBe(false);
  });
});
