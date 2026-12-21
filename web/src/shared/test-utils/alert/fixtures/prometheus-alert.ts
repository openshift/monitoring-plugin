import type {
  AlertingRule,
  PrometheusAlert,
  PrometheusRuleAlert,
} from '@/shared/clients/alert-management-api/generated/api';

// Kept in a separate file to prevent import cycle between alerts and rules
export function createPrometheusAlert(rule: AlertingRule, alert: PrometheusRuleAlert) {
  return {
    ...alert,
    annotations: { ...alert.annotations },
    activeAt: alert.activeAt ?? rule.lastEvaluation,
    labels: {
      ...rule.labels,
      alertname: rule.name,
      ...alert.labels,
      openshift_io_alert_backend: alert.state === 'pending' ? 'prometheus' : 'alertmanager',
    },
    alertRuleId: rule.labels.openshift_io_alert_rule_id,
  } satisfies PrometheusAlert;
}
