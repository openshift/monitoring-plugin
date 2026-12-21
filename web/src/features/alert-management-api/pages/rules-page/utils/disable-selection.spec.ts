import { getDisableSelection } from '@/features/alert-management-api/pages/rules-page/utils/disable-selection';
import { makeManagedRule } from '@/features/alert-management-api/tests/utils/managed-object-factories';
import type { ManagedRule } from '@/features/alert-management-api/types/types';

function platformRule(index: number, overrides?: Partial<ManagedRule>) {
  const id = `rid_mock_0_${index}`;
  return makeManagedRule({
    id,
    source: 'platform',
    labels: { openshift_io_alert_rule_id: id },
    ...overrides,
  });
}

it('returns an empty selection error when nothing is checked', () => {
  expect(getDisableSelection(new Set(), [platformRule(0)]), 'No rules can be submitted').toEqual({
    errorReason: 'empty',
  });
});

it('accepts a fixture ID when the management label matches the selected row ID', () => {
  const rule = platformRule(1);
  expect(
    getDisableSelection(new Set([rule.id]), [rule]),
    'Eligibility depends on matching IDs, not their format',
  ).toEqual({ rules: [rule] });
});

it('allows 100 eligible rules but does not split a selection of 101 rules', () => {
  const rules = Array.from({ length: 101 }, (_rule, i) => platformRule(i));
  const atLimit = getDisableSelection(new Set(rules.slice(0, 100).map(({ id }) => id)), rules);
  expect(atLimit.rules, 'The full limit-sized selection can be reviewed').toHaveLength(100);
  expect(
    getDisableSelection(new Set(rules.map(({ id }) => id)), rules).errorReason,
    'A selection above the API limit is blocked',
  ).toBe('limit');
});

it.each([
  { rule: platformRule(1, { labels: {} }), errorReason: 'missingId' },
  {
    rule: platformRule(1, { labels: { openshift_io_alert_rule_id: 'different-id' } }),
    errorReason: 'missingId',
  },
  { rule: platformRule(1, { source: 'user' }), errorReason: 'nonPlatform' },
  { rule: platformRule(1, { enablement: 'Disabled' }), errorReason: 'disabled' },
  { rule: platformRule(1, { managedBy: 'gitops' }), errorReason: 'gitOps' },
  {
    rule: platformRule(1, {
      labels: { ...platformRule(1).labels, openshift_io_relabel_config_managed_by: 'gitops' },
    }),
    errorReason: 'gitOps',
  },
])('reports $errorReason without dropping an ineligible rule', ({ rule, errorReason }) => {
  const eligible = platformRule(0);
  const result = getDisableSelection(new Set([eligible.id, rule.id]), [eligible, rule]);
  expect(result, 'Ineligible selections have no submit targets').toEqual({ errorReason });
});

it('rejects selections that are stale or ambiguous', () => {
  const rule = platformRule(0);
  const selected = new Set([rule.id, platformRule(1).id]);
  expect(getDisableSelection(selected, [rule]).errorReason, 'A missing choice blocks Disable').toBe(
    'unavailable',
  );
  expect(
    getDisableSelection(selected, [rule, rule]).errorReason,
    'A duplicate cannot replace a missing choice',
  ).toBe('unavailable');
});

it('does not treat unknown enablement or operator ownership as ineligible', () => {
  const rule = platformRule(0, { enablement: 'Unknown', managedBy: 'operator' });
  expect(
    getDisableSelection(new Set([rule.id]), [rule]).rules,
    'The API can handle operator-managed platform rules',
  ).toEqual([rule]);
});
