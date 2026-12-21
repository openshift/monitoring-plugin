import type { Silence } from '@openshift-console/dynamic-plugin-sdk';

import { minutesOffset } from '@/shared/test-utils/fixture-time';

const defaults = {
  createdBy: 'mock-user',
  comment: 'Planned maintenance',
  startsAt: minutesOffset(-58),
  endsAt: minutesOffset(120),
  updatedAt: minutesOffset(-55),
};

const exactMatcher = (name: string, value: string) => ({
  name,
  value,
  isEqual: true,
  isRegex: false,
});

export function createSilences(): Silence[] {
  return [
    {
      ...defaults,
      id: 'seed-ServiceUnavailable',
      firingAlerts: [],
      matchers: [
        exactMatcher('alertname', 'ServiceUnavailable'),
        exactMatcher('namespace', 'production'),
        exactMatcher('team', 'application'),
        { ...exactMatcher('environment', 'dev'), isEqual: false },
      ],
    },
    {
      ...defaults,
      id: 'seed-HighRequestLatency',
      startsAt: minutesOffset(60),
      firingAlerts: [],
      matchers: [
        exactMatcher('alertname', 'HighRequestLatency'),
        exactMatcher('namespace', 'payments'),
        exactMatcher('team', 'application'),
      ],
    },
    {
      ...defaults,
      id: 'mock-silence-1',
      firingAlerts: [],
      matchers: [
        exactMatcher('managed_cluster', 'mock-cluster-1'),
        exactMatcher('namespace', 'openshift-monitoring'),
        exactMatcher('prometheus', 'openshift-monitoring/k8s'),
        exactMatcher('severity', 'none'),
        exactMatcher('alertname', 'Watchdog'),
      ],
    },
    {
      ...defaults,
      id: 'seed-AlertmanagerReceiversNotConfigured',
      firingAlerts: [],
      matchers: [exactMatcher('alertname', 'AlertmanagerReceiversNotConfigured')],
    },
    {
      ...defaults,
      id: 'seed-RepeatedRequestLatency',
      firingAlerts: [],
      matchers: [
        exactMatcher('alertname', 'RepeatedRequestLatency'),
        { name: 'pod', value: 'api-[1-5]', isRegex: true, isEqual: true },
        { name: 'pod', value: 'api-(2|4)', isRegex: true, isEqual: false },
      ],
    },
    {
      ...defaults,
      id: 'seed-QueueAge',
      firingAlerts: [],
      matchers: [
        exactMatcher('alertname', 'WorkloadPaymentServiceRequestQueueAgeAboveThreshold'),
        exactMatcher('namespace', 'payments'),
        exactMatcher('team', 'application'),
      ],
    },
    {
      ...defaults,
      id: 'expired',
      endsAt: minutesOffset(-30),
      firingAlerts: [],
      matchers: [exactMatcher('alertname', 'ExpiredAlert')],
    },
    {
      ...defaults,
      comment: 'Expired silence with a missing ID',
      startsAt: minutesOffset(-25 * 60),
      endsAt: minutesOffset(-23 * 60),
      updatedAt: minutesOffset(-23 * 60),
      firingAlerts: [],
      matchers: [exactMatcher('alertname', 'ExpiredWithoutID')],
    },
  ];
}
