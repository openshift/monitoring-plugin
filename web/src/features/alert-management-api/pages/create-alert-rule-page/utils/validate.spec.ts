import { initialDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type { Layer } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import {
  isDraftValid,
  isStepValid,
  MAX_COMPONENT_LENGTH,
  validateAlertName,
  validateComponent,
  validateExpression,
  validateFiring,
  validateLayer,
  validatePlacement,
  validatePrometheusRuleName,
  validateRunbookUrl,
  validateSeverity,
  validateSummary,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';

describe('validateAlertName', () => {
  it('rejects empty and whitespace-only names', () => {
    expect(validateAlertName('')).toBe('Alert name is required');
    expect(validateAlertName('   ')).toBe('Alert name is required');
  });

  it.each([50, 51])('rejects a name of %i characters', (length) => {
    expect(validateAlertName('a'.repeat(length))).toBe(
      'Alert name must be fewer than 50 characters',
    );
  });

  it('accepts a name of exactly 49 characters', () => {
    expect(validateAlertName('a'.repeat(49))).toBeNull();
  });

  it.each(['My alert', 'My-Alert', '1Alert', 'HighMemory2', 'My.Alert', 'My_Alert', 'Mémoire'])(
    'rejects %s',
    (name) => {
      expect(validateAlertName(name)).toBe(
        'Alert name must contain only uppercase and lowercase letters',
      );
    },
  );

  it.each(['HighMemory', 'highMemory', 'highmemory', 'NodeCPUHigh', 'EtcdLeaderElectionFailed'])(
    'accepts %s',
    (name) => {
      expect(validateAlertName(name)).toBeNull();
    },
  );
});

describe('validateExpression', () => {
  it('rejects an empty or whitespace-only expression', () => {
    expect(validateExpression('')).toBe('Expression is required');
    expect(validateExpression('  \n ')).toBe('Expression is required');
  });

  it('accepts any non-empty expression, since MVP does not parse PromQL', () => {
    expect(validateExpression('sum(rate(http_requests_total[5m])) > 10')).toBeNull();
    expect(validateExpression('not valid promql at all')).toBeNull();
  });
});

describe('validateFiring', () => {
  it('needs no period when firing immediately', () => {
    expect(validateFiring({ mode: 'immediately' })).toBeNull();
  });

  it('needs an amount when firing after a period', () => {
    expect(validateFiring({ mode: 'after', amount: '  ', unit: 'm' })).toBe(
      'A firing duration is required',
    );
  });

  it.each(['0', '1.5', '-5', 'five'])('rejects the amount %s', (amount) => {
    expect(validateFiring({ mode: 'after', amount, unit: 'm' })).toBe(
      'Enter a whole number above zero',
    );
  });

  it.each(['1', '5', '90'])('accepts the amount %s', (amount) => {
    expect(validateFiring({ mode: 'after', amount, unit: 'm' })).toBeNull();
  });
});

describe('validateSeverity', () => {
  it('requires a severity, unlike the server which only validates it when present', () => {
    expect(validateSeverity('')).toBe('Severity is required');
  });

  it('rejects a value outside the server enum', () => {
    expect(validateSeverity('fatal')).toBe(
      'Severity must be one of critical, warning, info or none',
    );
  });

  it.each(['critical', 'warning', 'info', 'none'])('accepts %s', (severity) => {
    expect(validateSeverity(severity)).toBeNull();
  });
});

describe('annotations', () => {
  it('requires a summary', () => {
    expect(validateSummary('')).toBe('Summary is required');
    expect(validateSummary('   ')).toBe('Summary is required');
    expect(validateSummary('The pod is crash looping')).toBeNull();
  });

  it('accepts no runbook URL, since it is optional', () => {
    expect(validateRunbookUrl(null)).toBeNull();
  });

  it('requires a runbook URL once the runbook is opted into', () => {
    expect(validateRunbookUrl('')).toBe('Runbook URL is required');
    expect(validateRunbookUrl('   ')).toBe('Runbook URL is required');
  });

  it.each(['not-a-url', 'example.com/runbook', 'ftp://example.com/runbook'])(
    'rejects %s',
    (url) => {
      expect(validateRunbookUrl(url)).toBe('Runbook URL must be a valid http(s) URL');
    },
  );

  it.each(['https://example.com/runbook', 'http://wiki.local/x'])('accepts %s', (url) => {
    expect(validateRunbookUrl(url)).toBeNull();
  });
});

describe('validateLayer', () => {
  it('accepts automatic without a value', () => {
    expect(validateLayer({ mode: 'automatic' })).toBeNull();
  });

  it.each(['cluster', 'namespace'])('accepts the value %s', (value) => {
    expect(validateLayer({ mode: 'value', value: value as Layer })).toBeNull();
  });

  it('rejects a value outside the layer enum', () => {
    expect(validateLayer({ mode: 'value', value: 'clusterish' as Layer })).toBe(
      'Alert scope must be cluster or namespace',
    );
  });

  it('requires a valid label name when deriving from a label', () => {
    expect(validateLayer({ mode: 'from', labelName: '' })).toBe(
      'Alert scope label must be a valid Prometheus label name',
    );
    expect(validateLayer({ mode: 'from', labelName: 'team-name' })).toBe(
      'Alert scope label must be a valid Prometheus label name',
    );
    expect(validateLayer({ mode: 'from', labelName: 'team' })).toBeNull();
  });
});

describe('validateComponent', () => {
  it('accepts automatic without a value', () => {
    expect(validateComponent({ mode: 'automatic' })).toBeNull();
  });

  it('requires a value in value mode', () => {
    expect(validateComponent({ mode: 'value', value: '  ' })).toBe('Component is required');
  });

  it('rejects a value longer than the server limit', () => {
    expect(validateComponent({ mode: 'value', value: 'a'.repeat(MAX_COMPONENT_LENGTH + 1) })).toBe(
      'Component must be 253 characters or fewer',
    );
  });

  it.each(['-kube', 'kube-', 'kube.apiserver!', 'kube apiserver'])('rejects %s', (value) => {
    expect(validateComponent({ mode: 'value', value })).toBe(
      'Component may only contain letters, digits, dots, dashes and underscores',
    );
  });

  it.each(['kube-apiserver', 'team.v1', 'Teams_1', 'a'])('accepts %s', (value) => {
    expect(validateComponent({ mode: 'value', value })).toBeNull();
  });

  it('requires a valid label name when deriving from a label', () => {
    expect(validateComponent({ mode: 'from', labelName: '1team' })).toBe(
      'Component label must be a valid Prometheus label name',
    );
    expect(validateComponent({ mode: 'from', labelName: 'team' })).toBeNull();
  });
});

describe('validatePrometheusRuleName', () => {
  it('needs a name', () => {
    expect(validatePrometheusRuleName('')).toBe('A PrometheusRule name is required');
  });

  it.each([
    'TeamARules',
    '-team-a-rules',
    'team-a-rules-',
    'team_a_rules',
    'team a rules',
    'team..a.rules',
    'a'.repeat(64),
    'a'.repeat(253),
  ])('rejects the PrometheusRule name %s', (name) => {
    expect(validatePrometheusRuleName(name)).toBe(
      'PrometheusRule name must be a valid DNS subdomain name',
    );
  });

  it('rejects a PrometheusRule name longer than 253 characters', () => {
    expect(validatePrometheusRuleName('a'.repeat(254))).toBe(
      'PrometheusRule name must be a valid DNS subdomain name',
    );
  });

  it.each(['rules', 'team-a-rules', 'team.a.rules', '0-rules', 'a'.repeat(63)])(
    'accepts the PrometheusRule name %s',
    (name) => {
      expect(validatePrometheusRuleName(name)).toBeNull();
    },
  );

  it('accepts labels of 63 characters separated by dots', () => {
    const name = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)].join('.');
    expect(validatePrometheusRuleName(name)).toBeNull();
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
    expect(validatePlacement({ kind: 'platform' })).toBeNull();
  });

  it.each([
    { namespace: '', prometheusRuleName: '' },
    { namespace: 'team-a', prometheusRuleName: '' },
    { namespace: '', prometheusRuleName: 'team-a-rules' },
  ])('needs a selected rule when the target is incomplete: %o', (overrides) => {
    expect(validatePlacement(userDefined(overrides))).toBe('PrometheusRule selection is required');
  });

  it('accepts a complete target', () => {
    expect(validatePlacement(userDefined({}))).toBeNull();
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
