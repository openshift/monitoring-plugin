import type { RuleDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { initialDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import {
  CLASSIFICATION_LABELS,
  toCreateAlertRuleRequest,
} from '@/features/alert-management-api/pages/create-alert-rule-page/utils/payload';

const draftWith = (overrides: Partial<RuleDraft> = {}): RuleDraft => ({
  ...initialDraft(),
  alertName: 'HighMemory',
  expression: 'node_memory_usage > 0.9',
  severity: 'critical',
  annotations: { summary: 'Memory is high', description: '', runbookUrl: null },
  ...overrides,
});

describe('toCreateAlertRuleRequest', () => {
  it('builds a platform payload without a prometheusRule key', () => {
    expect(toCreateAlertRuleRequest(draftWith())).toEqual({
      alertingRule: {
        alert: 'HighMemory',
        expr: 'node_memory_usage > 0.9',
        labels: { severity: 'critical' },
        annotations: { summary: 'Memory is high' },
      },
    });
  });

  it('carries the PrometheusRule target for user-defined placement', () => {
    const request = toCreateAlertRuleRequest(
      draftWith({
        placement: {
          kind: 'prometheus-rule',
          namespace: 'team-a',
          prometheusRuleName: 'team-a-rules',
        },
      }),
    );

    expect(request.prometheusRule).toEqual({
      prometheusRuleName: 'team-a-rules',
      prometheusRuleNamespace: 'team-a',
    });
  });

  it('writes no classification labels when both are automatic', () => {
    expect(toCreateAlertRuleRequest(draftWith()).alertingRule.labels).toEqual({
      severity: 'critical',
    });
  });

  it('writes the static layer and component labels', () => {
    const request = toCreateAlertRuleRequest(
      draftWith({
        layer: { mode: 'value', value: 'namespace' },
        component: { mode: 'value', value: 'kube-apiserver' },
      }),
    );

    expect(request.alertingRule.labels).toEqual({
      severity: 'critical',
      [CLASSIFICATION_LABELS.layer]: 'namespace',
      [CLASSIFICATION_LABELS.component]: 'kube-apiserver',
    });
  });

  it('writes the _from labels when deriving from another label', () => {
    const request = toCreateAlertRuleRequest(
      draftWith({
        layer: { mode: 'from', labelName: 'impact' },
        component: { mode: 'from', labelName: 'team' },
      }),
    );

    expect(request.alertingRule.labels).toEqual({
      severity: 'critical',
      [CLASSIFICATION_LABELS.layerFrom]: 'impact',
      [CLASSIFICATION_LABELS.componentFrom]: 'team',
    });
  });

  it('merges typed labels with the severity and classification labels', () => {
    const request = toCreateAlertRuleRequest(
      draftWith({
        labelsText: 'team=platform\nenv=prod',
        layer: { mode: 'value', value: 'cluster' },
      }),
    );

    expect(request.alertingRule.labels).toEqual({
      team: 'platform',
      env: 'prod',
      severity: 'critical',
      [CLASSIFICATION_LABELS.layer]: 'cluster',
    });
  });

  it('omits for when the alert fires immediately', () => {
    expect(toCreateAlertRuleRequest(draftWith()).alertingRule.for).toBeUndefined();
  });

  it('builds for from the amount and unit', () => {
    expect(
      toCreateAlertRuleRequest(draftWith({ firing: { mode: 'after', amount: '5', unit: 'm' } }))
        .alertingRule.for,
    ).toBe('5m');
    expect(
      toCreateAlertRuleRequest(draftWith({ firing: { mode: 'after', amount: '2', unit: 'h' } }))
        .alertingRule.for,
    ).toBe('2h');
  });

  it('maps the annotations, omitting the empty optional ones', () => {
    const request = toCreateAlertRuleRequest(
      draftWith({
        annotations: {
          summary: ' Memory is high ',
          description: 'Node is above 90%',
          runbookUrl: 'https://example.com/runbook',
        },
      }),
    );

    expect(request.alertingRule.annotations).toEqual({
      summary: 'Memory is high',
      description: 'Node is above 90%',
      runbook_url: 'https://example.com/runbook',
    });
    expect(
      toCreateAlertRuleRequest(
        draftWith({ annotations: { summary: 'x', description: ' ', runbookUrl: null } }),
      ).alertingRule.annotations,
    ).toEqual({ summary: 'x' });
  });

  it('trims the rule fields', () => {
    const request = toCreateAlertRuleRequest(
      draftWith({ alertName: ' HighMemory ', expression: ' up == 0 ' }),
    );

    expect(request.alertingRule.alert).toBe('HighMemory');
    expect(request.alertingRule.expr).toBe('up == 0');
  });
});
