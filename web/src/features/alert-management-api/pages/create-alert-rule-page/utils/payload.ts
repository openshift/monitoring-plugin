import type { RuleDraft } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import type { PrometheusRulePlacement } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/draft';
import { parseLabelText } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/labels';
import { untranslated } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/translate';
import type {
  AlertRuleSpec,
  CreateAlertRuleRequest,
  PrometheusRuleTarget,
} from '@/shared/clients/alert-management-api/generated/api';

// Mirrors pkg/k8s/relabeled_rules.go. Written as plain rule labels on create:
// the backend stamps them into the rule for both placements, and the read path
// resolves them (ApplyDynamicClassification) without needing an ARC.
export const CLASSIFICATION_LABELS = {
  layer: 'openshift_io_alert_rule_layer',
  layerFrom: 'openshift_io_alert_rule_layer_from',
  component: 'openshift_io_alert_rule_component',
  componentFrom: 'openshift_io_alert_rule_component_from',
} as const;

const classificationLabels = (draft: RuleDraft): Record<string, string> => {
  const labels: Record<string, string> = {};
  const { layer, component } = draft;

  if (layer.mode === 'value') {
    labels[CLASSIFICATION_LABELS.layer] = layer.value;
  }
  if (layer.mode === 'from') {
    labels[CLASSIFICATION_LABELS.layerFrom] = layer.labelName.trim();
  }
  if (component.mode === 'value') {
    labels[CLASSIFICATION_LABELS.component] = component.value.trim();
  }
  if (component.mode === 'from') {
    labels[CLASSIFICATION_LABELS.componentFrom] = component.labelName.trim();
  }
  return labels;
};

const buildLabels = (draft: RuleDraft): Record<string, string> => ({
  ...parseLabelText(draft.labelsText, untranslated).labels,
  // Derived values win over anything typed into the label field.
  severity: draft.severity,
  ...classificationLabels(draft),
});

const buildAnnotations = ({ annotations }: RuleDraft): Record<string, string> => {
  const result: Record<string, string> = { summary: annotations.summary.trim() };
  if (annotations.description.trim() !== '') {
    result.description = annotations.description.trim();
  }
  if (annotations.runbookUrl !== null) {
    result.runbook_url = annotations.runbookUrl.trim();
  }
  return result;
};

const toTarget = (placement: PrometheusRulePlacement): PrometheusRuleTarget => ({
  prometheusRuleName: placement.prometheusRuleName.trim(),
  prometheusRuleNamespace: placement.namespace.trim(),
});

export const toCreateAlertRuleRequest = (draft: RuleDraft): CreateAlertRuleRequest => {
  const alertingRule: AlertRuleSpec = {
    alert: draft.alertName.trim(),
    expr: draft.expression.trim(),
    labels: buildLabels(draft),
    annotations: buildAnnotations(draft),
  };
  if (draft.firing.mode === 'after') {
    alertingRule.for = `${draft.firing.amount.trim()}${draft.firing.unit}`;
  }

  return draft.placement.kind === 'platform'
    ? { alertingRule }
    : { alertingRule, prometheusRule: toTarget(draft.placement) };
};
