import type { Alert } from '@openshift-console/dynamic-plugin-sdk';

import type {
  GetAlertsResponse,
  PrometheusAlert,
} from '@/shared/clients/alert-management-api/generated/api';
import { createPrometheusAlert } from '@/shared/test-utils/alert/fixtures/prometheus-alert';
import {
  createRulesResponse,
  createSdkRules,
  getAlertingRules,
} from '@/shared/test-utils/alert/fixtures/rules';

export function createPrometheusAlerts(rules = createRulesResponse()): PrometheusAlert[] {
  return getAlertingRules(rules).flatMap((rule) =>
    rule.alerts.map((alert) => createPrometheusAlert(rule, alert)),
  );
}

export function createAlertsResponse(rules = createRulesResponse()): GetAlertsResponse {
  return { data: { alerts: createPrometheusAlerts(rules) } };
}

export function createSdkAlerts(response = createRulesResponse()): Alert[] {
  return createSdkRules(response).flatMap((rule) =>
    rule.alerts.map((alert) => ({ ...alert, rule })),
  );
}

export function findFirstSdkAlert(name: string): Alert {
  const alert = createSdkAlerts().find(({ labels }) => labels.alertname === name);
  if (!alert) {
    throw new Error(`Missing alert fixture: ${name}`);
  }
  return alert;
}
