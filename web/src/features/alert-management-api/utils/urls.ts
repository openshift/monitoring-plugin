import type { PrometheusLabels, Rule } from '@openshift-console/dynamic-plugin-sdk';

import type { ManagedAlert } from '@/features/alert-management-api/types/types';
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

export const getSilencesPageUrl = (silenceID: string): string => {
  return `${SILENCES_PATH}?${new URLSearchParams({ silenceID })}`;
};

export const getEditSilenceUrl = (silenceID: string): string => {
  return `${SILENCES_PATH}/${encodeURIComponent(silenceID)}/edit`;
};

export const getCreateSilenceUrl = (labels?: PrometheusLabels): string => {
  const search = labels ? labelsToParams(labels) : '';
  return `${SILENCES_PATH}/~new${search ? `?${search}` : ''}`;
};

export function getAlertDetailsSearch(search: string, alert: ManagedAlert) {
  const params = new URLSearchParams(search);
  params.set(QueryParams.AlertRuleID, alert.rule.id);
  params.set(QueryParams.AlertID, computeAlertFingerprint(alert.labels));
  return `?${params}`;
}
