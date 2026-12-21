import {
  Alert,
  AlertStates,
  RuleStates,
  Silence,
  SilenceStates,
} from '@openshift-console/dynamic-plugin-sdk';

import { toManagedRule } from '@/features/alert-management-api/pages/rules-page/utils/rules';
import {
  ManagedAlert,
  ManagedRule,
  ManagedSilence,
  RuleWithEnablement,
} from '@/features/alert-management-api/types/types';
import { toManagedAlert } from '@/features/alert-management-api/utils/alerts';
import { toManagedSilence } from '@/features/alert-management-api/utils/silences';
import type { PrometheusAlert } from '@/shared/clients/alert-management-api/generated/api';
import { daysOffset, fixtureTimeIso } from '@/shared/test-utils/fixture-time';

export const makeRule = (overrides: Partial<RuleWithEnablement> = {}): RuleWithEnablement => ({
  id: 'rid_example',
  name: 'Example',
  labels: {},
  alerts: [],
  annotations: {},
  duration: 0,
  query: 'up == 0',
  state: RuleStates.Inactive,
  type: 'alerting',
  ...overrides,
});

export const makeManagedRule = (overrides: Partial<ManagedRule> = {}): ManagedRule => ({
  ...toManagedRule(makeRule(overrides)),
  ...overrides,
});

export const makeAlert = (overrides: Partial<Alert> = {}): Alert => ({
  activeAt: fixtureTimeIso,
  annotations: {},
  labels: { alertname: 'Example' },
  rule: makeRule(),
  state: AlertStates.Firing,
  value: '1',
  ...overrides,
});

export const makeManagedAlert = (overrides: Partial<ManagedAlert> = {}): ManagedAlert => ({
  ...toManagedAlert(makeAlert(overrides)),
  ...overrides,
});

export const makeSilence = (overrides: Partial<Silence> = {}): Silence => ({
  id: 'silence-example',
  comment: '',
  createdBy: 'admin',
  startsAt: fixtureTimeIso,
  endsAt: daysOffset(1),
  firingAlerts: [],
  matchers: [{ name: 'alertname', value: 'Example', isEqual: true, isRegex: false }],
  status: { state: SilenceStates.Active },
  ...overrides,
});

export const makeManagedSilence = (overrides: Partial<ManagedSilence> = {}): ManagedSilence => ({
  ...toManagedSilence(makeSilence(overrides)),
  ...overrides,
});

export const makePrometheusAlert = (overrides: Partial<PrometheusAlert> = {}): PrometheusAlert => ({
  activeAt: fixtureTimeIso,
  annotations: {},
  labels: { alertname: 'Example' },
  state: 'firing',
  value: '1',
  ...overrides,
});
