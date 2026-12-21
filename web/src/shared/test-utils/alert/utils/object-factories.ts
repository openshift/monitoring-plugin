import {
  Alert,
  AlertStates,
  Rule,
  RuleStates,
  Silence,
  SilenceStates,
} from '@openshift-console/dynamic-plugin-sdk';

import { daysOffset, fixtureTimeIso } from '@/shared/test-utils/fixture-time';

export const makeRule = (overrides: Partial<Rule> = {}): Rule => ({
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

export const makeAlert = (overrides: Partial<Alert> = {}): Alert => ({
  activeAt: fixtureTimeIso,
  annotations: {},
  labels: { alertname: 'Example' },
  rule: makeRule(),
  state: AlertStates.Firing,
  value: '1',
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
