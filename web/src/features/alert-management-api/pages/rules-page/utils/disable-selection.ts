import type { ManagedRule } from '@/features/alert-management-api/types/types';
import { AlertSource } from '@/shared/types/types';

export const MAX_BULK_DISABLE_RULES = 100;

export type DisableSelectionReason =
  | 'empty'
  | 'limit'
  | 'unavailable'
  | 'missingId'
  | 'nonPlatform'
  | 'disabled'
  | 'gitOps';

type DisableSelection =
  | { errorReason: DisableSelectionReason; rules?: never }
  | { rules: ManagedRule[]; errorReason?: never };

export function getDisableSelection(
  selected: ReadonlySet<string>,
  filteredRules: readonly ManagedRule[],
): DisableSelection {
  if (selected.size === 0) {
    return { errorReason: 'empty' };
  }
  if (selected.size > MAX_BULK_DISABLE_RULES) {
    return { errorReason: 'limit' };
  }

  const rules = filteredRules.filter((rule) => selected.has(rule.id));
  if (
    rules.length !== selected.size ||
    new Set(rules.map((rule) => rule.id)).size !== selected.size
  ) {
    return { errorReason: 'unavailable' };
  }

  for (const rule of rules) {
    const id = rule.labels?.openshift_io_alert_rule_id;
    if (id !== rule.id) {
      return { errorReason: 'missingId' };
    }

    if (rule.source !== AlertSource.Platform) {
      return { errorReason: 'nonPlatform' };
    }

    if (rule.enablement === 'Disabled') {
      return { errorReason: 'disabled' };
    }

    if (
      rule.managedBy === 'gitops' ||
      rule.labels?.openshift_io_relabel_config_managed_by === 'gitops'
    ) {
      return { errorReason: 'gitOps' };
    }
  }

  return { rules };
}
