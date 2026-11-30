import {
  addLabelInput,
  labelEntries,
  labelInputError,
  parseLabelText,
  removeLabelEntry,
  splitLabelInput,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/labels';

describe('parseLabelText', () => {
  it('yields no labels and no error for empty text', () => {
    expect(parseLabelText('')).toEqual({ labels: {}, error: null });
    expect(parseLabelText('  \n ')).toEqual({ labels: {}, error: null });
  });

  it('parses a single pair', () => {
    expect(parseLabelText('team=platform')).toEqual({
      labels: { team: 'platform' },
      error: null,
    });
  });

  it('parses several lines, trims keys and values, and skips blank lines', () => {
    expect(parseLabelText(' team = platform \n\n env=prod\n')).toEqual({
      labels: { team: 'platform', env: 'prod' },
      error: null,
    });
  });

  it('keeps equals signs inside the value', () => {
    expect(parseLabelText('expr=a=b')).toEqual({ labels: { expr: 'a=b' }, error: null });
  });

  it('rejects a line without an equals sign', () => {
    expect(parseLabelText('team=platform\nnot-a-label').error).toBe(
      'Each label must be in key=value format',
    );
  });

  it('rejects an empty key', () => {
    expect(parseLabelText('=platform').error).toBe('Label keys cannot be empty');
  });

  it('rejects invalid label names', () => {
    expect(parseLabelText('team-name=platform').error).toBe(
      'Label keys may only contain letters, digits and underscores',
    );
  });

  it('accepts keys that also exist on the object prototype', () => {
    expect(parseLabelText('constructor=team')).toEqual({
      labels: { constructor: 'team' },
      error: null,
    });
    expect(parseLabelText('hasOwnProperty=yes')).toEqual({
      labels: { hasOwnProperty: 'yes' },
      error: null,
    });
  });

  it('stores __proto__ as an own label', () => {
    const result = parseLabelText('__proto__=x');

    expect(result.error).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(result.labels, '__proto__')).toBe(true);
    expect(result.labels['__proto__']).toBe('x');
  });

  it('rejects a key used twice', () => {
    expect(parseLabelText('team=a\nteam=b').error).toBe('Each label key may only be used once');
  });

  it('rejects an empty value, which Prometheus treats as no label', () => {
    expect(parseLabelText('team=').error).toBe('Label values cannot be empty');
  });

  it('points severity at its own field', () => {
    expect(parseLabelText('severity=warning').error).toBe(
      'Set the severity with the Severity field, not a label',
    );
  });

  it.each(['openshift_io_alert_rule_layer', 'openshift_io_alert_rule_component_from'])(
    'points %s at the classification fields',
    (key) => {
      expect(parseLabelText(`${key}=x`).error).toBe(
        'Set the alert scope and component with their own fields, not a label',
      );
    },
  );
});

describe('splitLabelInput', () => {
  it.each(['team=a env=b', 'team=a, env=b', '  team=a,,env=b  ', 'team=a\nenv=b'])(
    'splits %j on spaces and commas',
    (input) => {
      expect(splitLabelInput(input)).toEqual(['team=a', 'env=b']);
    },
  );

  it('yields nothing for blank input', () => {
    expect(splitLabelInput(' , ')).toEqual([]);
  });
});

describe('addLabelInput', () => {
  it('adds every label in the input', () => {
    expect(addLabelInput('team=platform', 'env=prod, tier=1')).toEqual({
      labelsText: 'team=platform\nenv=prod\ntier=1',
      rejected: '',
    });
  });

  it('keeps invalid entries out of the chips and hands them back for fixing', () => {
    expect(addLabelInput('', 'team=a bad severity=info env=b')).toEqual({
      labelsText: 'team=a\nenv=b',
      rejected: 'bad severity=info',
    });
  });

  it('rejects a key that is already a chip or earlier in the same input', () => {
    expect(addLabelInput('team=a', 'team=b env=c env=d')).toEqual({
      labelsText: 'team=a\nenv=c',
      rejected: 'team=b env=d',
    });
  });
});

describe('labelInputError', () => {
  it('has nothing to report for empty or valid input', () => {
    expect(labelInputError('team=a', '')).toBeNull();
    expect(labelInputError('team=a', 'env=prod')).toBeNull();
  });

  it('reports the first invalid entry, counting existing chips', () => {
    expect(labelInputError('', 'env=prod bad')).toBe('Each label must be in key=value format');
    expect(labelInputError('team=a', 'team=b')).toBe('Each label key may only be used once');
  });
});

describe('label chips', () => {
  it('lists one entry per non-empty line', () => {
    expect(labelEntries('team=platform\n\n env=prod \n')).toEqual(['team=platform', 'env=prod']);
    expect(labelEntries('')).toEqual([]);
  });

  it('removes only the named entry', () => {
    expect(removeLabelEntry('team=platform\nenv=prod', 'env=prod')).toBe('team=platform');
    expect(removeLabelEntry('team=platform', 'team=platform')).toBe('');
  });
});
