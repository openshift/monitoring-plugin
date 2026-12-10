import type { UpdateAlertRuleResult } from '@/shared/clients/alert-management-api/generated/api';

export type AggregateDisableResult = {
  succeeded: Set<string>;
  failed: UpdateAlertRuleResult[];
  unconfirmed: string[];
};

export function aggregateDisableResult(
  ruleIds: readonly string[],
  results: readonly UpdateAlertRuleResult[],
): AggregateDisableResult {
  const resultsById = new Map<string, UpdateAlertRuleResult | undefined>();
  for (const result of results) {
    resultsById.set(result.id, resultsById.has(result.id) ? undefined : result);
  }

  const outcome: AggregateDisableResult = { succeeded: new Set(), failed: [], unconfirmed: [] };
  for (const id of ruleIds) {
    const result = resultsById.get(id);
    if (!result) {
      outcome.unconfirmed.push(id);
    } else if (result.statusCode === 204) {
      outcome.succeeded.add(id);
    } else {
      outcome.failed.push(result);
    }
  }
  return outcome;
}
