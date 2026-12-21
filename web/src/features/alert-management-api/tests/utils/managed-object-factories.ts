import { toManagedRule } from '@/features/alert-management-api/pages/rules-page/utils/rules';
import type {
  ManagedAlert,
  ManagedRule,
  ManagedSilence,
  RuleWithEnablement,
} from '@/features/alert-management-api/types/types';
import { toManagedAlert } from '@/features/alert-management-api/utils/alerts';
import { toManagedSilence } from '@/features/alert-management-api/utils/silences';
import { makeAlert, makeRule, makeSilence } from '@/shared/test-utils/alert/utils/object-factories';

export const makeRuleWithEnablement = (
  overrides: Partial<RuleWithEnablement> = {},
): RuleWithEnablement => makeRule(overrides);

export const makeManagedRule = (overrides: Partial<ManagedRule> = {}): ManagedRule => ({
  ...toManagedRule(makeRuleWithEnablement(overrides)),
  ...overrides,
});

export const makeManagedAlert = (overrides: Partial<ManagedAlert> = {}): ManagedAlert => ({
  ...toManagedAlert(makeAlert(overrides)),
  ...overrides,
});

export const makeManagedSilence = (overrides: Partial<ManagedSilence> = {}): ManagedSilence => ({
  ...toManagedSilence(makeSilence(overrides)),
  ...overrides,
});
