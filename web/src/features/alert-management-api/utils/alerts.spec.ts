import { AlertSeverity, AlertStates } from '@openshift-console/dynamic-plugin-sdk';

import { makeManagedAlert } from '@/features/alert-management-api/tests/utils/managed-object-factories';
import {
  aggregateAlerts,
  defaultAlertFilters,
  filterAlerts,
  toManagedAlert,
} from '@/features/alert-management-api/utils/alerts';
import { compareSeverities } from '@/features/alert-management-api/utils/sort-alerts';
import { makeAlert, makeRule } from '@/shared/test-utils/alert/utils/object-factories';
import {
  daysOffset,
  fixtureTimeIso,
  fixtureTimeMs,
  minutesOffset,
} from '@/shared/test-utils/fixture-time';

const createAlert = (name: string, severity: AlertSeverity, state = AlertStates.Firing) =>
  makeManagedAlert({
    labels: { alertname: name, severity },
    rule: makeRule({ name, id: name }),
    state,
  });

describe('alert management derivation', () => {
  it('derives namespace scope and aggregates matching alerts', () => {
    const alerts = [
      createAlert('HighCPU', AlertSeverity.Warning),
      createAlert('HighCPU', AlertSeverity.Warning),
    ];

    const aggregates = aggregateAlerts(alerts);

    expect(alerts[0], 'namespace alerts should have derived scope and component').toMatchObject({
      alertScope: 'Namespace',
      component: 'component',
    });
    expect(aggregates, 'matching alerts should form one aggregate').toHaveLength(1);
    expect(aggregates[0].alerts, 'the aggregate should contain both matching alerts').toHaveLength(
      2,
    );
  });

  it('counts states per aggregate without mutating the input alerts', () => {
    const alerts = [
      AlertStates.Silenced,
      AlertStates.Firing,
      AlertStates.Pending,
      AlertStates.Firing,
      AlertStates.Silenced,
    ].map((state) => makeManagedAlert({ state }));
    alerts.push(makeManagedAlert({ labels: { alertname: 'Other' }, state: AlertStates.Pending }));
    const original = structuredClone(alerts);
    const aggregates = aggregateAlerts(alerts);

    expect(aggregates.find(({ name }) => name === 'Example')).toMatchObject({
      firingAlertCount: 2,
      pendingAlertCount: 1,
      silencedAlertCount: 2,
      state: ['silenced', 'firing', 'pending'],
    });
    expect(aggregates.find(({ name }) => name === 'Other')).toMatchObject({
      firingAlertCount: 0,
      pendingAlertCount: 1,
      silencedAlertCount: 0,
    });
    expect(alerts).toEqual(original);

    const pendingAlerts = filterAlerts(alerts, {
      ...defaultAlertFilters,
      state: [AlertStates.Pending],
    });
    aggregateAlerts(pendingAlerts).forEach((aggregate) => {
      expect(aggregate).toMatchObject({
        firingAlertCount: 0,
        pendingAlertCount: 1,
        silencedAlertCount: 0,
      });
    });
    expect(aggregateAlerts([])).toEqual([]);
  });

  it.each([AlertStates.Firing, AlertStates.Pending, AlertStates.Silenced])(
    'initializes counts for a single %s alert',
    (state) => {
      const [aggregate] = aggregateAlerts([makeManagedAlert({ state })]);
      expect(aggregate).toMatchObject({
        firingAlertCount: state === AlertStates.Firing ? 1 : 0,
        pendingAlertCount: state === AlertStates.Pending ? 1 : 0,
        silencedAlertCount: state === AlertStates.Silenced ? 1 : 0,
      });
    },
  );

  it('filters by scope, component, severity, state, and source', () => {
    const alert = createAlert('HighCPU', AlertSeverity.Critical, AlertStates.Silenced);

    expect(
      filterAlerts([alert], {
        ...defaultAlertFilters,
        scope: ['Namespace'],
        component: ['component'],
        severity: [AlertSeverity.Critical],
        state: [AlertStates.Silenced],
        source: ['user'],
      }),
      'alerts matching all selected filter dimensions should be included',
    ).toEqual([alert]);
  });

  it('filters by custom label values', () => {
    const alert = toManagedAlert(
      makeAlert({
        labels: {
          alertname: 'HighCPU',
          namespace: 'payments',
          severity: AlertSeverity.Critical,
          team: 'payments',
        },
        rule: makeRule({ id: 'cpu', name: 'HighCPU' }),
      }),
    );

    expect(
      filterAlerts([alert], {
        ...defaultAlertFilters,
        labels: ['team=payments'],
      }),
      'alerts should match the selected custom label value',
    ).toEqual([alert]);
    expect(
      filterAlerts([alert], {
        ...defaultAlertFilters,
        labels: ['team=platform'],
      }),
      'alerts with a different custom label value should be excluded',
    ).toEqual([]);
  });

  it('sorts by severity, scope, component, then name', () => {
    const aggregates = aggregateAlerts([
      createAlert('Warning', AlertSeverity.Warning),
      createAlert('Critical', AlertSeverity.Critical),
    ]);

    expect(
      aggregates.map((alert) => alert.name),
      'aggregates should sort by severity and then name',
    ).toEqual(['Critical', 'Warning']);
  });

  it('orders known severities before unknown severities', () => {
    expect(
      ['generic', 'custom', 'none', 'info', 'warning', 'critical'].sort(compareSeverities),
      'known severities should sort ahead of unknown severities',
    ).toEqual(['critical', 'warning', 'info', 'none', 'custom', 'generic']);
  });

  it('matches the None severity when the alert has no severity label', () => {
    const alert = createAlert('Watchdog', AlertSeverity.None);
    const unlabeled = { ...alert, labels: { alertname: 'Watchdog' } };

    expect(
      filterAlerts([unlabeled], { ...defaultAlertFilters, severity: [AlertSeverity.None] }),
      'alerts without a severity label should match the None severity filter',
    ).toEqual([unlabeled]);
  });

  it('filters firing time using a relative window with inclusive boundaries', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(fixtureTimeMs);
      const inside = {
        ...createAlert('Inside', AlertSeverity.Warning),
        activeAt: minutesOffset(-5),
      };
      const before = {
        ...inside,
        activeAt: new Date(fixtureTimeMs - 5 * 60_000 - 1000).toISOString(),
      };
      const after = { ...inside, activeAt: new Date(fixtureTimeMs + 1000).toISOString() };

      expect(
        filterAlerts([before, inside, after], { ...defaultAlertFilters, firingTime: '5m' }),
        'the relative firing window should include its boundary and exclude out-of-range alerts',
      ).toEqual([inside]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts dashboard-style week durations', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(fixtureTimeMs);
      const alert = {
        ...createAlert('LastWeek', AlertSeverity.Warning),
        activeAt: daysOffset(-6),
      };
      expect(
        filterAlerts([alert], { ...defaultAlertFilters, firingTime: '1w' }),
        'the week duration should include an alert from six days ago',
      ).toEqual([alert]);
      expect(
        filterAlerts([alert], { ...defaultAlertFilters, firingTime: '5m' }),
        'the five-minute window should exclude an alert from six days ago',
      ).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('filters by a custom firing time range', () => {
    const alert = {
      ...createAlert('Inside', AlertSeverity.Warning),
      activeAt: minutesOffset(-30),
    };
    const customRange = `custom:${minutesOffset(-60)},${fixtureTimeIso}`;

    expect(
      filterAlerts([alert], { ...defaultAlertFilters, firingTime: customRange }),
      'the custom firing-time range should include alerts within its bounds',
    ).toEqual([alert]);
    expect(
      filterAlerts([alert], {
        ...defaultAlertFilters,
        firingTime: `custom:${minutesOffset(-29)},${fixtureTimeIso}`,
      }),
      'the custom firing-time range should exclude alerts before its start',
    ).toEqual([]);
  });

  it('classifies kube and OpenShift namespaces as cluster alerts', () => {
    const clusterAlert = toManagedAlert(
      makeAlert({
        labels: { alertname: 'Watchdog', namespace: 'openshift-monitoring' },
        rule: makeRule({ id: 'watchdog', name: 'Watchdog' }),
      }),
    );

    expect(
      clusterAlert.alertScope,
      'OpenShift namespace alerts should be classified as cluster alerts',
    ).toBe('Cluster');
  });

  it('uses the shared rule source for platform and custom sources', () => {
    const alert = createAlert('HighCPU', AlertSeverity.Critical);

    expect(
      toManagedAlert({
        ...alert,
        rule: { ...alert.rule, labels: { prometheus: 'openshift-monitoring/k8s' } },
      }).source,
      'platform rule labels should identify the platform alert source',
    ).toBe('platform');
    expect(
      toManagedAlert({
        ...alert,
        rule: { ...alert.rule, sourceId: 'custom-source' },
      }).source,
      'custom rule source IDs should be preserved as the alert source',
    ).toBe('custom-source');
  });
});
