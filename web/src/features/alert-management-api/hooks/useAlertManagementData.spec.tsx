/** @vitest-environment jsdom */

import { Silence } from '@openshift-console/dynamic-plugin-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import {
  processAlertManagementData,
  useAlertManagementData,
} from '@/features/alert-management-api/hooks/useAlertManagementData';
import {
  AlertingRule,
  GetAlertsResponse,
  GetRulesResponse,
  PrometheusAlert,
} from '@/shared/clients/alert-management-api/generated/api';
import { createMockAlertManagementBackend } from '@/shared/test-utils/alert/mock-alert-management-backend';
import { makeSilence } from '@/shared/test-utils/alert/utils/object-factories';
import { fixtureTimeIso, minutesOffset } from '@/shared/test-utils/fixture-time';
import { getAlertmanagerSilencesUrl } from '@/shared/utils/utils';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  consoleFetchJSON: vi.fn(),
  k8sListItems: vi.fn(),
}));
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@openshift-console/dynamic-plugin-sdk/lib/api/common-types')),
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  consoleFetchJSON: mocks.consoleFetchJSON,
  k8sListItems: mocks.k8sListItems,
}));
vi.mock('@/shared/clients/alert-management-api/transport', () => ({
  alertManagementFetch: mocks.fetch,
}));
vi.mock('@/shared/hooks/useMonitoring', () => ({
  useMonitoring: () => ({ prometheus: 'cmo' }),
}));

type RuleResponse = AlertingRule & { alertingRuleEnabled?: boolean };
const makeRule = (overrides: Partial<RuleResponse> = {}): RuleResponse => ({
  name: 'Example',
  state: 'firing',
  type: 'alerting',
  query: 'vector(1)',
  duration: 0,
  keepFiringFor: 0,
  labels: {
    openshift_io_alert_rule_id: 'rid_example',
    openshift_io_alert_source: 'platform',
    severity: 'critical',
  },
  annotations: {},
  alerts: [],
  health: 'ok',
  evaluationTime: 0,
  lastEvaluation: fixtureTimeIso,
  ...overrides,
});
const makeAlert = (overrides: Partial<PrometheusAlert> = {}): PrometheusAlert => ({
  alertRuleId: 'rid_example',
  labels: {
    alertname: 'Example',
    namespace: 'production',
    pod: 'pod-a',
    prometheus: 'openshift-monitoring/k8s',
    severity: 'critical',
    openshift_io_alert_source: 'platform',
    openshift_io_alert_backend: 'alertmanager',
  },
  annotations: { summary: 'Example alert' },
  state: 'firing',
  activeAt: fixtureTimeIso,
  value: '1',
  alertComponent: 'Compute',
  ...overrides,
});
const rulesResponse = (...rules: RuleResponse[]): GetRulesResponse => ({
  data: {
    groups: [
      {
        name: 'example',
        file: 'example.rules',
        interval: 30,
        limit: 0,
        evaluationTime: 0,
        lastEvaluation: fixtureTimeIso,
        rules,
      },
    ],
  },
});
const alertsResponse = (...alerts: PrometheusAlert[]): GetAlertsResponse => ({ data: { alerts } });
const silencesQueryResult = (data: Silence[] | undefined, isLoading = false) => ({
  data,
  isLoading,
});

let queryClient: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.fetch.mockImplementation((path: string) =>
    Promise.resolve(path === '/rules' ? rulesResponse(makeRule()) : alertsResponse(makeAlert())),
  );
  mocks.consoleFetchJSON.mockResolvedValue([]);
  mocks.k8sListItems.mockResolvedValue([]);
});
afterEach(() => queryClient.clear());

const mount = (refreshIntervalMs: number | false = false) =>
  renderHook(() => useAlertManagementData(refreshIntervalMs), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });

it('fetches alerts, rules and cross-namespace silences with the same polling interval', async () => {
  const { result } = mount(30_000);
  await waitFor(() => expect(result.current.data?.alerts).toHaveLength(1));
  expect(result.current.data?.alerts[0]).toMatchObject({
    source: 'platform',
    component: 'Compute',
    rule: { id: 'rid_example' },
  });
  for (const path of ['/rules', '/alerts']) {
    expect(mocks.fetch).toHaveBeenCalledWith(path, {
      method: 'GET',
      signal: expect.any(AbortSignal),
    });
  }
  expect(mocks.consoleFetchJSON).toHaveBeenCalledWith(
    getAlertmanagerSilencesUrl({ prometheus: 'cmo', useTenancyPath: false }),
    'GET',
    { signal: expect.any(AbortSignal) },
  );
  expect(queryClient.getQueryCache().getAll()).toHaveLength(3);
  for (const query of queryClient.getQueryCache().getAll()) {
    expect(query.options).toMatchObject({ refetchInterval: 30_000 });
  }
});

it('reads a newly created silence and the suppressed alert without changing Prometheus rules', async () => {
  const backend = createMockAlertManagementBackend({ silences: [] });

  mocks.fetch.mockImplementation((path: string) =>
    path === '/rules' ? backend.getRulesResponse() : backend.getAlertsResponse(),
  );
  mocks.consoleFetchJSON.mockImplementation(() => backend.getSilences());

  const { result } = mount();
  const watchdog = () =>
    result.current.alertsQuery.data?.data.alerts.find(
      ({ labels }) => labels.alertname === 'Watchdog',
    );

  await waitFor(() => expect(watchdog()?.state, 'Watchdog starts firing').toBe('firing'));
  const originalRules = structuredClone(result.current.rulesQuery.data);
  const originalAlerts = result.current.alertsQuery.data.data.alerts;
  const { silenceID } = backend.saveSilence({
    createdBy: 'tester',
    comment: 'Maintenance',
    startsAt: minutesOffset(-60),
    endsAt: minutesOffset(60),
    matchers: [{ name: 'alertname', value: 'Watchdog', isRegex: false }],
  });
  await act(async () => {
    await queryClient.refetchQueries();
  });
  await waitFor(() =>
    expect(watchdog()?.state, 'The alerts endpoint now reports Watchdog as silenced').toBe(
      'silenced',
    ),
  );

  expect(
    result.current.rulesQuery.data,
    'The rules endpoint still reports the same evaluation',
  ).toEqual(originalRules);
  expect(
    result.current.alertsQuery.data.data.alerts.filter(
      ({ labels }) => labels.alertname !== 'Watchdog',
    ),
    'Non-matching alerts keep their original states',
  ).toEqual(originalAlerts.filter(({ labels }) => labels.alertname !== 'Watchdog'));
  expect(result.current.silencesQuery.data, 'The new silence is returned by ID').toMatchObject([
    { id: silenceID, status: { state: 'active' } },
  ]);
  expect(
    result.current.data.silences[0].firingAlerts,
    'The production merge associates the alert with the new silence',
  ).toMatchObject([{ labels: { alertname: 'Watchdog' } }]);
});

it('disables polling by default', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.data).toBeDefined());

  expect(queryClient.getQueryCache().getAll()).toHaveLength(3);
  for (const query of queryClient.getQueryCache().getAll()) {
    expect(query.options).toMatchObject({ refetchInterval: false });
  }
});

it('reuses processed data when query data and silence-loading state are unchanged', async () => {
  const { result, rerender } = mount();
  await waitFor(() => expect(result.current.data?.alerts).toHaveLength(1));
  const data = result.current.data;

  rerender();

  expect(result.current.data).toBe(data);
});

it('preserves the combined data reference after refetching identical responses', async () => {
  const silences = [makeSilence()];
  mocks.consoleFetchJSON.mockImplementation(() => Promise.resolve(structuredClone(silences)));
  const { result } = mount();
  await waitFor(() => expect(result.current.data?.alerts).toHaveLength(1));
  const data = result.current.data;
  const updatedAtMs = Math.max(
    result.current.rulesQuery.dataUpdatedAt,
    result.current.alertsQuery.dataUpdatedAt,
    result.current.silencesQuery.dataUpdatedAt,
  );
  await waitFor(() => expect(Date.now()).toBeGreaterThan(updatedAtMs));

  await act(async () => {
    await Promise.all([
      result.current.rulesQuery.refetch(),
      result.current.alertsQuery.refetch(),
      result.current.silencesQuery.refetch(),
    ]);
  });

  await waitFor(() => {
    for (const query of [
      result.current.rulesQuery,
      result.current.alertsQuery,
      result.current.silencesQuery,
    ]) {
      expect(query.dataUpdatedAt).toBeGreaterThan(updatedAtMs);
    }
  });
  expect(result.current.data).toBe(data);
});

it.each(['rules', 'alerts'] as const)(
  'keeps data unavailable until the %s response arrives',
  async (pendingRequest) => {
    let resolveResponse!: (response: unknown) => void;
    const pendingResponse = new Promise((resolve) => {
      resolveResponse = resolve;
    });
    mocks.fetch.mockImplementation((path: string) => {
      if (path === `/${pendingRequest}`) {
        return pendingResponse;
      }
      return Promise.resolve(
        path === '/rules' ? rulesResponse(makeRule()) : alertsResponse(makeAlert()),
      );
    });
    const { result } = mount();
    await waitFor(() => {
      for (const request of ['rules', 'alerts', 'silences'] as const) {
        if (request !== pendingRequest) {
          expect(result.current[`${request}Query`].isSuccess).toBe(true);
        }
      }
    });
    expect(result.current[`${pendingRequest}Query`].isLoading).toBe(true);
    expect(result.current.data).toBeUndefined();

    const responses = {
      rules: rulesResponse(makeRule()),
      alerts: alertsResponse(makeAlert()),
    };
    resolveResponse(responses[pendingRequest]);
    await waitFor(() => expect(result.current.data?.alerts).toHaveLength(1));
  },
);

it('waits for the initial silences fetch before processing alerts and applying silences', async () => {
  let resolveSilences!: (silences: ReturnType<typeof makeSilence>[]) => void;
  mocks.consoleFetchJSON.mockReturnValue(
    new Promise<ReturnType<typeof makeSilence>[]>((resolve) => {
      resolveSilences = resolve;
    }),
  );

  const { result } = mount();
  await waitFor(() => {
    expect(result.current.rulesQuery.isSuccess).toBe(true);
    expect(result.current.alertsQuery.isSuccess).toBe(true);
  });
  expect(result.current.silencesQuery.isLoading).toBe(true);
  expect(result.current.data).toBeUndefined();

  const silence = makeSilence();
  resolveSilences([silence]);

  await waitFor(() => expect(result.current.data?.alerts[0].state).toBe('silenced'));
  expect(result.current.silencesQuery.isSuccess).toBe(true);
  expect(result.current.data?.alerts[0].silencedBy).toEqual([
    expect.objectContaining({ id: silence.id }),
  ]);
  expect(result.current.data?.silences[0].firingAlerts).toHaveLength(1);
});

it('returns normalized managed silences without mutating the query data', async () => {
  const silence = makeSilence({
    name: 'ignored backend name',
    matchers: [{ name: 'alertname', value: 'Example', isRegex: false }],
    firingAlerts: undefined,
  });
  const original = structuredClone(silence);
  mocks.consoleFetchJSON.mockResolvedValue([silence]);
  const { result } = mount();

  await waitFor(() => expect(result.current.data?.silences).toHaveLength(1));
  const managed = result.current.data!.silences[0];
  expect(managed.name).toBe('Example');
  expect(managed.matchers[0].isEqual).toBe(true);
  expect(managed.firingAlerts).toHaveLength(1);
  expect(result.current.data!.alerts[0].silencedBy?.[0]).toMatchObject({
    name: 'Example',
    matchers: [{ name: 'alertname', value: 'Example', isRegex: false, isEqual: true }],
  });

  expect(result.current.silencesQuery.data?.[0]).toBe(silence);
  expect(silence).toEqual(original);
});

it('keeps alerts and rules available when silences cannot be loaded', async () => {
  const error = new Error('Silences forbidden');
  mocks.consoleFetchJSON.mockRejectedValue(error);

  const { result } = mount();
  await waitFor(() => expect(result.current.silencesQuery.isError).toBe(true));
  await waitFor(() => expect(result.current.data?.alerts).toHaveLength(1));
  expect(result.current.silencesQuery.error).toBe(error);
  expect(result.current.data?.rules).toHaveLength(1);
  expect(result.current.data?.alerts[0].state).toBe('firing');
  expect(result.current.data?.silences).toEqual([]);
});

it.each([true, false])(
  'only processes missing silence data after loading has finished (isLoading=%s)',
  (isLoading) => {
    const data = processAlertManagementData(
      rulesResponse(makeRule()),
      alertsResponse(makeAlert()),
      silencesQueryResult(undefined, isLoading),
    );

    if (isLoading) {
      expect(data).toBeUndefined();
    } else {
      expect(data?.alerts).toHaveLength(1);
      expect(data?.silences).toEqual([]);
    }
  },
);

it('exposes alerts request errors rather than falling back to evaluation instances', async () => {
  const error = new Error('Alerts forbidden');
  mocks.fetch.mockImplementation((path: string) =>
    path === '/rules' ? Promise.resolve(rulesResponse(makeRule())) : Promise.reject(error),
  );
  const { result } = mount();
  await waitFor(() => expect(result.current.alertsQuery.isError).toBe(true));
  expect(result.current.alertsQuery.error).toBe(error);
  expect(result.current.data).toBeUndefined();
});

it.each([true, undefined, false])('respects alertingRuleEnabled=%s everywhere', (enabled) => {
  const alert = makeAlert();
  const rules = rulesResponse(makeRule({ alertingRuleEnabled: enabled, alerts: [alert] }));
  const data = processAlertManagementData(
    rules,
    alertsResponse(alert),
    silencesQueryResult([makeSilence()]),
  );
  const expectedCount = enabled === false ? 0 : 1;
  expect(data?.rules).toHaveLength(1);
  expect(data?.rules[0].alertingRuleEnabled).toBe(enabled);
  expect(data?.alerts).toHaveLength(expectedCount);
  expect(data?.rules[0].alerts).toHaveLength(expectedCount);
  expect(data?.silences[0].firingAlerts).toHaveLength(expectedCount);
  if (enabled === false) {
    expect(data?.rules[0].state).toBe('firing');
    expect(data?.rules[0].silencedBy).toEqual([]);
  } else {
    expect(data?.alerts[0].state).toBe('silenced');
    expect(data?.alerts[0].rule).toBe(data?.rules[0]);
    expect(data?.silences[0].firingAlerts?.[0].rule).toBe(data?.rules[0]);
  }
});

it('only displays instances from /alerts, not stale evaluation instances from /rules', () => {
  const pending = makeAlert({ state: 'pending' });
  pending.labels.openshift_io_alert_backend = 'thanos';
  delete pending.labels.prometheus;
  const rule = makeRule({
    alerts: [makeAlert(), { ...makeAlert(), labels: { alertname: 'Example', pod: 'stale' } }],
  });
  const data = processAlertManagementData(
    rulesResponse(rule),
    alertsResponse(pending),
    silencesQueryResult([makeSilence()]),
  );
  expect(data?.alerts).toHaveLength(1);
  expect(data?.rules[0].alerts).toHaveLength(1);
  expect(data?.alerts[0].state).toBe('pending');
  expect(data?.silences[0].firingAlerts).toEqual([]);
});

it('uses Alertmanager labels and status', () => {
  const silence = makeSilence({
    matchers: [{ name: 'prometheus', value: 'custom-stack', isEqual: true, isRegex: false }],
  });
  const alert = makeAlert({ state: 'silenced' });
  alert.labels.prometheus = 'custom-stack';
  const data = processAlertManagementData(
    rulesResponse(makeRule()),
    alertsResponse(alert),
    silencesQueryResult([silence]),
  );
  expect(data?.alerts[0]).toMatchObject({
    state: 'silenced',
    labels: { prometheus: 'custom-stack' },
    silencedBy: [expect.objectContaining({ id: silence.id })],
  });
  expect(data?.silences[0].firingAlerts).toHaveLength(1);
});

it('prefers Alertmanager over its Thanos duplicate regardless of input order', () => {
  const am = makeAlert({ state: 'silenced' });
  const thanos = makeAlert();
  delete thanos.labels.prometheus;
  thanos.labels.openshift_io_alert_backend = 'thanos';
  for (const alerts of [
    [am, thanos],
    [thanos, am],
  ]) {
    const data = processAlertManagementData(
      rulesResponse(makeRule()),
      alertsResponse(...alerts),
      silencesQueryResult([makeSilence()]),
    );
    expect(data?.alerts).toHaveLength(1);
    expect(data?.rules[0].alerts).toHaveLength(1);
    expect(data?.silences[0].firingAlerts).toHaveLength(1);
    expect(data?.alerts[0].labels.openshift_io_alert_backend).toBe('alertmanager');
    expect(data?.alerts[0].state).toBe('silenced');
  }
});

it.each([
  ['firing', false],
  ['firing', true],
  ['silenced', false],
  ['silenced', true],
] as const)(
  'prefers a %s Alertmanager entry over pending, with additional external labels=%s',
  (state, additionalExternalLabels) => {
    const am = makeAlert({ state });
    const pending = makeAlert({ state: 'pending' });
    pending.labels.openshift_io_alert_backend = 'thanos';
    if (additionalExternalLabels) {
      delete pending.labels.prometheus;
    }
    for (const alerts of [
      [am, pending],
      [pending, am],
    ]) {
      const data = processAlertManagementData(
        rulesResponse(makeRule()),
        alertsResponse(...alerts),
        silencesQueryResult([]),
      );
      expect(data?.alerts).toHaveLength(1);
      expect(data?.rules[0].alerts).toHaveLength(1);
      expect(data?.alerts[0]).toMatchObject({
        state,
        labels: { openshift_io_alert_backend: 'alertmanager' },
      });
    }
  },
);

it('deduplicates repeated Alertmanager entries before matching their evaluated duplicate', () => {
  const am = makeAlert({ state: 'silenced' });
  const thanos = makeAlert();
  delete thanos.labels.prometheus;
  thanos.labels.openshift_io_alert_backend = 'thanos';
  const data = processAlertManagementData(
    rulesResponse(makeRule()),
    alertsResponse(am, structuredClone(am), thanos),
    silencesQueryResult([makeSilence()]),
  );
  expect(data?.alerts).toHaveLength(1);
  expect(data?.silences[0].firingAlerts).toHaveLength(1);
});

it('keeps ambiguous cross-source matches instead of choosing an arbitrary external instance', () => {
  const first = makeAlert();
  const second = makeAlert({ labels: { ...first.labels, prometheus: 'another-stack' } });
  const thanos = makeAlert();
  delete thanos.labels.prometheus;
  thanos.labels.openshift_io_alert_backend = 'thanos';
  const data = processAlertManagementData(
    rulesResponse(makeRule()),
    alertsResponse(first, second, thanos),
    silencesQueryResult([]),
  );
  expect(data?.alerts).toHaveLength(3);
});

it('preserves Alertmanager notification status when no silences are returned', () => {
  const data = processAlertManagementData(
    rulesResponse(makeRule()),
    alertsResponse(makeAlert({ state: 'silenced' })),
    silencesQueryResult([]),
  );
  expect(data?.alerts[0].state).toBe('silenced');
  expect(data?.silences).toEqual([]);
});

it('ignores recording rules while keeping empty alerting rules', () => {
  const response = rulesResponse(makeRule());
  response.data.groups[0].rules.push({ ...makeRule(), type: 'recording', name: 'recorded:metric' });
  const data = processAlertManagementData(
    response,
    alertsResponse(),
    silencesQueryResult([makeSilence()]),
  );
  expect(data?.rules).toHaveLength(1);
  expect(data?.rules[0]).toMatchObject({ name: 'Example', alerts: [], state: 'firing' });
  expect(data?.silences[0].firingAlerts).toEqual([]);
});

it('keeps different instances and uses rule ID/source rather than alertname alone', () => {
  const platform = makeRule({ alertingRuleEnabled: false });
  const user = makeRule({ labels: { ...platform.labels, openshift_io_alert_source: 'user' } });
  const otherRule = makeRule({
    labels: { ...platform.labels, openshift_io_alert_rule_id: 'rid_other' },
  });
  const a = makeAlert();
  const b = makeAlert({ labels: { ...a.labels, pod: 'pod-b' } });
  const userAlert = makeAlert({ labels: { ...a.labels, openshift_io_alert_source: 'user' } });
  const otherAlert = makeAlert({ alertRuleId: 'rid_other' });
  const data = processAlertManagementData(
    rulesResponse(platform, user, otherRule),
    alertsResponse(a, b, userAlert, otherAlert),
    silencesQueryResult([makeSilence()]),
  );
  expect(data?.rules.map((rule) => rule.alerts.length)).toEqual([0, 1, 1]);
  expect(data?.alerts).toHaveLength(2);
  expect(data?.silences[0].firingAlerts).toHaveLength(2);
});

it('preserves input order within each rule without mutating either response', () => {
  const first = makeAlert();
  const second = makeAlert({ labels: { ...first.labels, pod: 'pod-b' } });
  const other = makeAlert({ alertRuleId: 'rid_other' });
  const rules = rulesResponse(
    makeRule(),
    makeRule({ labels: { ...makeRule().labels, openshift_io_alert_rule_id: 'rid_other' } }),
  );
  const alerts = alertsResponse(second, other, first);
  const originals = structuredClone([rules, alerts]);

  const data = processAlertManagementData(rules, alerts, silencesQueryResult([]));

  expect(data?.rules.map((rule) => rule.alerts.map((alert) => alert.labels.pod))).toEqual([
    ['pod-b', 'pod-a'],
    ['pod-a'],
  ]);
  expect([rules, alerts]).toEqual(originals);
});

it('does not collapse different pods, namespaces, clusters or custom identity labels', () => {
  const first = makeAlert();
  const alerts = [
    first,
    ...['pod', 'namespace', 'cluster', 'openshift_io_custom_identity'].map((name) =>
      makeAlert({ labels: { ...first.labels, [name]: 'different' } }),
    ),
  ];
  const data = processAlertManagementData(
    rulesResponse(makeRule()),
    alertsResponse(...alerts),
    silencesQueryResult([]),
  );
  expect(data?.alerts).toHaveLength(5);
});

it('can match by the rule ID label or an unambiguous name and labels on older responses', () => {
  const alert = makeAlert({ alertRuleId: undefined });
  alert.labels.openshift_io_alert_rule_id = 'rid_example';
  expect(
    processAlertManagementData(
      rulesResponse(makeRule()),
      alertsResponse(alert),
      silencesQueryResult([]),
    )?.alerts,
  ).toHaveLength(1);
  delete alert.labels.openshift_io_alert_rule_id;
  expect(
    processAlertManagementData(
      rulesResponse(makeRule()),
      alertsResponse(alert),
      silencesQueryResult([]),
    )?.alerts,
  ).toHaveLength(1);
});

it('does not attach unknown IDs or ambiguous matches to an arbitrary rule', () => {
  const rules = rulesResponse(
    makeRule(),
    makeRule({
      labels: { openshift_io_alert_rule_id: 'rid_other', openshift_io_alert_source: 'platform' },
    }),
  );
  expect(
    processAlertManagementData(
      rules,
      alertsResponse(makeAlert({ alertRuleId: 'unknown' })),
      silencesQueryResult([]),
    )?.alerts,
  ).toEqual([]);
  expect(
    processAlertManagementData(
      rules,
      alertsResponse(makeAlert({ alertRuleId: undefined })),
      silencesQueryResult([]),
    )?.alerts,
  ).toEqual([]);
});

it('merges the test backend responses without mutating them', () => {
  const backend = createMockAlertManagementBackend();
  const rules = backend.getRulesResponse();
  const alerts = backend.getAlertsResponse();
  const silences = backend.getSilences();
  const originals = structuredClone([rules, alerts, silences]);
  const data = processAlertManagementData(rules, alerts, silencesQueryResult(silences));
  expect(data?.alerts).toHaveLength(alerts.data.alerts.length);
  expect(new Set(data?.alerts.map((alert) => alert.state))).toEqual(
    new Set(['firing', 'pending', 'silenced']),
  );
  expect(new Set(data?.rules.map((rule) => rule.alertingRuleEnabled))).toEqual(
    new Set([true, false]),
  );
  expect(data?.silences[0].firingAlerts?.length).toBeGreaterThan(0);
  expect([rules, alerts, silences]).toEqual(originals);
});
