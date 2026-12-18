import type { Alert, PrometheusLabels, Rule } from '@openshift-console/dynamic-plugin-sdk';

import { QueryParams } from '@/shared/constants/query-params';
import { computeAlertFingerprint } from '@/shared/utils/alerts/alert-fingerprint';
import { labelsToParams } from '@/shared/utils/utils';

export const ALERTS_PATH = '/monitoring/v2/alerts';
export const INCIDENTS_PATH = '/monitoring/v2/incidents';
export const ALERT_RULES_PATH = '/monitoring/v2/management/alertrules';
export const SILENCES_PATH = '/monitoring/v2/management/silences';
export const CREATE_ALERT_RULE_PATH = `${ALERT_RULES_PATH}/~new`;

// To be updated when rule detail page is implemented
export function getAlertRuleDetailsUrl(rule: Pick<Rule, 'id'>) {
  return `${ALERT_RULES_PATH}${getAlertRuleDetailsSearch('', rule)}`;
}

export function getAlertRuleDetailsSearch(search: string, rule: Pick<Rule, 'id'>) {
  const params = new URLSearchParams(search);
  params.set(QueryParams.AlertRuleID, rule.id);
  params.delete(QueryParams.AlertID);
  return `?${params}`;
}

export function getSilenceDetailsSearch(search: string, silenceID: string) {
  const params = new URLSearchParams(search);
  params.set(QueryParams.SilenceID, silenceID);
  params.delete(QueryParams.Tab);
  return `?${params}`;
}

export const getSilencesPageUrl = (silenceID: string): string => {
  return `${SILENCES_PATH}${getSilenceDetailsSearch('', silenceID)}`;
};

export const getEditSilenceUrl = (silenceID: string): string => {
  return `${SILENCES_PATH}/${encodeURIComponent(silenceID)}/edit`;
};

export const getCreateSilenceUrl = (labels?: PrometheusLabels): string => {
  const search = labels ? labelsToParams(labels) : '';
  return `${SILENCES_PATH}/~new${search ? `?${search}` : ''}`;
};

export function getAlertDetails(alert: Alert) {
  return `${ALERTS_PATH}${getAlertDetailsSearch('', alert.rule.id, alert.labels)}`;
}

export function getAlertDetailsSearch(
  search: string,
  ruleId: string,
  alertLabels: PrometheusLabels,
) {
  const params = new URLSearchParams(search);
  params.set(QueryParams.AlertRuleID, ruleId);
  params.set(QueryParams.AlertID, computeAlertFingerprint(alertLabels));
  return `?${params}`;
}
