import { createMockAlertManagementBackend } from '@/shared/test-utils/alert/mock-alert-management-backend';
import { fixtureTimeIso, fixtureTimeMs, minutesOffset } from '@/shared/test-utils/fixture-time';

vi.mock(
  '@openshift-console/dynamic-plugin-sdk',
  () => import('@/shared/test-utils/sdk-const-enums'),
);

const maintenance = {
  createdBy: 'on-call',
  comment: 'Maintenance',
  startsAt: fixtureTimeIso,
  endsAt: minutesOffset(1),
  matchers: [{ name: 'alertname', value: 'RepeatedRequestLatency', isRegex: false }],
};

it('suppresses only matching firing instances while at least one silence is active', () => {
  let nowMs = fixtureTimeMs - 1;
  const backend = createMockAlertManagementBackend({ silences: [], now: () => nowMs });
  const alertStates = () =>
    backend
      .getAlertsResponse()
      .data.alerts.filter(({ labels }) => labels.alertname === 'RepeatedRequestLatency')
      .map(({ state }) => state);
  const startsFiring = alertStates();
  const { silenceID } = backend.saveSilence({
    ...maintenance,
    matchers: [
      ...maintenance.matchers,
      { name: 'pod', value: 'api-[1-5]', isRegex: true, isEqual: false },
    ],
  });
  expect(backend.getSilences()[0].status.state, 'Future silence starts pending').toBe('pending');
  expect(alertStates(), 'Pending silences do not suppress alerts').toEqual(startsFiring);
  nowMs++;
  const suppressed = ['firing', 'firing', 'firing', 'firing', 'firing', 'silenced'];
  expect(alertStates(), 'Every matcher must match the label set').toEqual(suppressed);
  const { silenceID: overlap } = backend.saveSilence(maintenance);
  expect(new Set(alertStates()), 'Broader silence also matches the other instances').toEqual(
    new Set(['silenced']),
  );
  backend.expireSilence(overlap);
  expect(alertStates(), 'Expiring one silence keeps the overlapping suppression').toEqual(
    suppressed,
  );
  nowMs += 60_001;
  expect(alertStates(), 'Suppression ends at the end of the maintenance window').toEqual(
    startsFiring,
  );
  expect(
    backend.getSilences().find(({ id }) => id === silenceID)?.status.state,
    'Expired records remain readable',
  ).toBe('expired');
});

it('does not report a Prometheus or Thanos instance as silenced in the raw alerts response', () => {
  const alerts = ['alertmanager', 'thanos', 'prometheus'].map((source) => ({
    state: source === 'prometheus' ? 'pending' : 'firing',
    activeAt: maintenance.startsAt,
    value: '1',
    annotations: {},
    labels: { openshift_io_alert_backend: source, alertname: 'RepeatedRequestLatency' },
  }));
  const backend = createMockAlertManagementBackend({ alerts: { data: { alerts } }, silences: [] });
  backend.saveSilence(maintenance);
  expect(
    backend.getAlertsResponse().data.alerts.map(({ state }) => state),
    'Only Alertmanager knows the notification state',
  ).toEqual(['silenced', 'firing', 'pending']);
});

it.each([
  { reason: 'no matchers', matchers: [] },
  {
    reason: 'only matchers that match the empty string',
    matchers: [
      { name: 'alertname', value: '.*', isRegex: true },
      { name: 'namespace', value: 'production', isRegex: false, isEqual: false },
    ],
  },
])('rejects a silence with $reason before replacing the original', ({ matchers }) => {
  const backend = createMockAlertManagementBackend({ silences: [] });
  const { silenceID: id } = backend.saveSilence(maintenance);
  const original = backend.getSilences();

  expect(
    () => backend.saveSilence({ ...maintenance, id, matchers }),
    'Alertmanager requires at least one matcher that excludes the empty string',
  ).toThrow('At least one matcher must not match the empty string');
  expect(backend.getSilences(), 'A rejected edit must leave the original silence intact').toEqual(
    original,
  );
});

it('keeps an editable silence ID but replaces a silence if its matchers change', () => {
  const backend = createMockAlertManagementBackend({ silences: [] });
  const { silenceID: id } = backend.saveSilence(maintenance);
  expect(
    backend.saveSilence({ ...maintenance, id, comment: 'Updated' }),
    'Comment-only edits preserve the ID',
  ).toEqual({ silenceID: id });
  const { silenceID: replacement } = backend.saveSilence({
    ...maintenance,
    id,
    matchers: [{ name: 'alertname', value: 'Watchdog', isRegex: false }],
  });
  expect(replacement, 'Replacing the matchers assigns a new ID').not.toBe(id);
  expect(backend.getSilences(), 'The old record remains as history').toMatchObject([
    { id, status: { state: 'expired' } },
    { id: replacement, status: { state: 'active' } },
  ]);
});

it('keeps snapshots and writes isolated between tests', () => {
  const backend = createMockAlertManagementBackend();
  const independent = createMockAlertManagementBackend();
  const [original] = backend.getSilences();
  backend.getSilences()[0].matchers.length = 0;
  expect(backend.getSilences()[0], 'Mutating a response cannot alter a future read').toEqual(
    original,
  );
  backend.expireSilence(original.id);
  expect(independent.getSilences()[0], 'Other backend instances keep their original state').toEqual(
    original,
  );
});
