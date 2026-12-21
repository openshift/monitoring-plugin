import {
  Alert,
  AlertStates,
  Rule,
  RuleStates,
  Silence,
  SilenceStates,
} from '@openshift-console/dynamic-plugin-sdk';

import { minutesOffset } from '@/shared/test-utils/fixture-time';
import { applySilences, isRuleSilenced } from '@/shared/utils/alerts/apply-silences';

const createRule = (): Rule =>
  ({
    alerts: [
      {
        annotations: {},
        labels: { alertname: 'HighCPU', namespace: 'default' },
        state: AlertStates.Firing,
      },
    ],
    annotations: {},
    duration: 0,
    id: 'high-cpu',
    labels: { severity: 'critical' },
    name: 'HighCPU',
    query: 'up == 0',
    state: RuleStates.Firing,
    type: 'alerting',
  }) as Rule;

const createSilence = (overrides: Partial<Silence> = {}): Silence =>
  ({
    comment: 'maintenance',
    createdBy: 'admin',
    endsAt: minutesOffset(60),
    id: 'silence-id',
    matchers: [{ isEqual: true, isRegex: false, name: 'alertname', value: 'HighCPU' }],
    startsAt: minutesOffset(-60),
    status: { state: SilenceStates.Active },
    updatedAt: minutesOffset(-60),
    ...overrides,
  }) as Silence;

const createAlert = (rule: Rule): Alert =>
  ({
    ...rule.alerts[0],
    rule,
  }) as Alert;

const expectSilenceNotToApply = (silence: Silence) => {
  const rule = createRule();
  const alert = createAlert(rule);

  const result = applySilences({ alerts: [alert], rules: [rule], silences: [silence] });

  expect(result.alerts[0].state).toBe(AlertStates.Firing);
  expect(result.alerts[0].silencedBy).toEqual([]);
  expect(result.rules[0].state).toBe(RuleStates.Firing);
  expect(result.silences[0].firingAlerts).toEqual([]);
};

describe('applySilences', () => {
  it('derives silence state without mutating query data', () => {
    const rule = createRule();
    const alert = createAlert(rule);
    const silence = createSilence();

    const result = applySilences({ alerts: [alert], rules: [rule], silences: [silence] });

    expect(result.alerts[0]).not.toBe(alert);
    expect(result.rules[0]).not.toBe(rule);
    expect(result.silences[0]).not.toBe(silence);
    expect(result.alerts[0].state).toBe(AlertStates.Silenced);
    expect(result.rules[0].state).toBe(RuleStates.Silenced);
    expect(result.silences[0].firingAlerts).toEqual([result.alerts[0]]);
    expect(alert.state).toBe(AlertStates.Firing);
    expect(rule.state).toBe(RuleStates.Firing);
    expect(silence.firingAlerts).toBeUndefined();
  });

  it.each([RuleStates.Firing, RuleStates.Pending, RuleStates.Inactive, RuleStates.Silenced])(
    'preserves an empty rule in state %s without associating any silence',
    (state) => {
      const rule = { ...createRule(), state, alerts: [] };
      const silence = createSilence();
      const originalRule = structuredClone(rule);

      expect(isRuleSilenced(rule, silence)).toBe(false);

      const result = applySilences({ alerts: [], rules: [rule], silences: [silence] });

      expect(result.rules).toHaveLength(1);
      expect(result.rules[0]).not.toBe(rule);
      expect(result.rules[0].state).toBe(state);
      expect(result.rules[0].alerts).toEqual([]);
      expect(result.rules[0].silencedBy ?? []).toEqual([]);
      expect(result.silences[0].firingAlerts).toEqual([]);
      expect(rule).toEqual(originalRule);
    },
  );

  it('does not apply inactive silences', () => {
    const rule = createRule();
    const alert = createAlert(rule);
    const silence = createSilence({ status: { state: SilenceStates.Expired } });

    const result = applySilences({ alerts: [alert], rules: [rule], silences: [silence] });

    expect(result.alerts[0].state).toBe(AlertStates.Firing);
    expect(result.rules[0].state).toBe(RuleStates.Firing);
    expect(result.silences[0].firingAlerts).toEqual([result.alerts[0]]);
  });

  it('supports regex and negative matchers', () => {
    const rule = createRule();
    const alert = createAlert(rule);
    const silence = createSilence({
      matchers: [
        { isEqual: true, isRegex: true, name: 'alertname', value: 'High.*' },
        { isEqual: false, isRegex: false, name: 'namespace', value: 'openshift-monitoring' },
      ],
    });

    expect(
      applySilences({ alerts: [alert], rules: [rule], silences: [silence] }).alerts[0].state,
    ).toBe(AlertStates.Silenced);
  });

  it.each([
    { isRegex: false, value: 'dev', matches: true },
    { isRegex: true, value: 'dev.*', matches: true },
    { isRegex: false, value: '', matches: false },
    { isRegex: true, value: '.*', matches: false },
  ])('evaluates a negative matcher against an empty string: %j', ({ isRegex, value, matches }) => {
    const rule = createRule();
    const missingLabel = createAlert(rule);
    const emptyLabel = { ...missingLabel, labels: { ...missingLabel.labels, env: '' } };
    const silence = createSilence();
    silence.matchers.push({ isEqual: false, isRegex, name: 'env', value });

    const result = applySilences({
      alerts: [missingLabel, emptyLabel],
      rules: [rule],
      silences: [silence],
    });

    expect(result.alerts.map(({ state }) => state)).toEqual(
      Array(2).fill(matches ? AlertStates.Silenced : AlertStates.Firing),
    );
    expect(result.silences[0].firingAlerts).toEqual(matches ? result.alerts : []);
  });

  it('does not apply an equality matcher for a different alert name', () => {
    expectSilenceNotToApply(
      createSilence({
        matchers: [{ isEqual: true, isRegex: false, name: 'alertname', value: 'HighMemory' }],
      }),
    );
  });

  it('does not apply a silence when any matcher does not match', () => {
    expectSilenceNotToApply(
      createSilence({
        matchers: [
          { isEqual: true, isRegex: false, name: 'alertname', value: 'HighCPU' },
          { isEqual: true, isRegex: false, name: 'namespace', value: 'openshift-monitoring' },
        ],
      }),
    );
  });

  it('does not apply a regex matcher when the alert name does not match', () => {
    expectSilenceNotToApply(
      createSilence({
        matchers: [{ isEqual: true, isRegex: true, name: 'alertname', value: 'HighMemory.*' }],
      }),
    );
  });

  it('does not apply a negative matcher when its value matches the alert label', () => {
    expectSilenceNotToApply(
      createSilence({
        matchers: [{ isEqual: false, isRegex: false, name: 'alertname', value: 'HighCPU' }],
      }),
    );
  });

  it('silences a pending rule without mutating the response', () => {
    const rule = createRule();
    rule.state = RuleStates.Pending;
    const alert = createAlert(rule);

    const result = applySilences({
      alerts: [alert],
      rules: [rule],
      silences: [createSilence()],
    });

    expect(result.rules[0].state).toBe(RuleStates.Silenced);
    expect(rule.state).toBe(RuleStates.Pending);
  });
});
