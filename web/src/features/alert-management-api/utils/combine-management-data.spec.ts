import { toManagedRule } from '@/features/alert-management-api/pages/rules-page/utils/rules';
import {
  getMockAlertsResponse,
  getMockRulesResponse,
} from '@/features/alert-management-api/tests/fixtures/mock-responses';
import { combineAlertsAndRules } from '@/features/alert-management-api/utils/combine-management-data';

it('keeps the source rule group when flattening management rules', () => {
  const response = getMockRulesResponse();
  const groupNames = response.data.groups.map((group) => group.name);
  const rules = combineAlertsAndRules(response, getMockAlertsResponse());

  expect(rules.length).toBeGreaterThan(0);
  expect(rules.every((rule) => groupNames.includes(rule.groupName!))).toBe(true);

  const platformRule = rules.find((rule) => rule.name === 'ClusterNotUpgradeable')!;
  expect(platformRule.groupName).toBe('platform-alerts');
  expect(toManagedRule(platformRule).groupName).toBe('platform-alerts');
});
