/** @vitest-environment jsdom */

import {
  consoleFetchJSON,
  useActiveNamespace,
  useK8sWatchResource,
} from '@openshift-console/dynamic-plugin-sdk';
import type { DashboardResource } from '@perses-dev/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import { useDashboardsData } from '@/features/perses-dashboards/hooks/useDashboardsData';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';
import { ALL_NAMESPACES_KEY } from '@/shared/utils/utils';

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@openshift-console/dynamic-plugin-sdk/lib/api/common-types')),
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  consoleFetchJSON: vi.fn(),
  useActiveNamespace: vi.fn(),
  useK8sWatchResource: vi.fn(),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const dashboard = (
  name: string,
  project: string,
  displayName?: string,
  spec: Partial<DashboardResource['spec']> = {},
): DashboardResource =>
  ({
    kind: 'Dashboard',
    metadata: { name, project },
    spec: { display: displayName ? { name: displayName } : undefined, ...spec },
  }) as unknown as DashboardResource;

const ocpProject = (name: string) => ({ metadata: { name } });

// Data served by the mocked console APIs; reset before every test
let serverDashboards: DashboardResource[];
let ocpProjectsLoaded: boolean;

beforeEach(() => {
  serverDashboards = [dashboard('cpu', 'project-a', 'CPU usage'), dashboard('memory', 'project-b')];
  ocpProjectsLoaded = true;

  vi.mocked(consoleFetchJSON).mockImplementation((url: string) =>
    Promise.resolve(url.endsWith('/api/v1/projects') ? [] : serverDashboards),
  );
  vi.mocked(useK8sWatchResource).mockImplementation(() => [
    [ocpProject('project-a'), ocpProject('project-b')],
    ocpProjectsLoaded,
    undefined,
  ]);
  vi.mocked(useActiveNamespace).mockReturnValue([ALL_NAMESPACES_KEY, vi.fn()]);
});

afterEach(() => {
  vi.clearAllMocks();
});

const setup = (initialUrl = '/monitoring/v2/dashboards/view') => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <MemoryRouter initialEntries={[initialUrl]}>
      <QueryParamProvider adapter={ReactRouter7Adapter}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </QueryParamProvider>
    </MemoryRouter>
  );
  const hook = renderHook(() => ({ ...useDashboardsData(), location: useLocation() }), {
    wrapper,
  });
  // Refetch from the mocked API and wait until the hook has rendered the new data
  const refetchDashboards = async () => {
    await act(() => queryClient.refetchQueries({ queryKey: ['dashboards'] }));
    await waitFor(() => expect(hook.result.current.persesDashboards).toEqual(serverDashboards));
  };
  return { ...hook, refetchDashboards };
};

type HookResult = ReturnType<typeof setup>['result'];

const waitForInitialLoad = (result: HookResult) =>
  waitFor(() => expect(result.current.combinedInitialLoad).toBe(false));

const dropdownEntries = (result: HookResult) =>
  result.current.activeProjectDashboardsMetadata.map(({ name, project, title }) => ({
    name,
    project,
    title,
  }));

describe('useDashboardsData', () => {
  it('returns no dashboards until both perses and the console projects have loaded', async () => {
    ocpProjectsLoaded = false;
    const { result, rerender } = setup();

    await waitFor(() => expect(result.current.persesDashboards).toHaveLength(2));
    expect(result.current.combinedInitialLoad).toBe(true);
    expect(result.current.activeProjectDashboardsMetadata).toEqual([]);

    ocpProjectsLoaded = true;
    rerender();

    expect(result.current.combinedInitialLoad).toBe(false);
    expect(dropdownEntries(result)).toHaveLength(2);
  });

  it('builds dropdown metadata from the perses dashboards', async () => {
    const { result } = setup();
    await waitForInitialLoad(result);

    expect(result.current.activeProjectDashboardsMetadata).toEqual([
      {
        name: 'cpu',
        project: 'project-a',
        tags: ['perses'],
        title: 'CPU usage',
        persesDashboard: serverDashboards[0],
      },
      {
        name: 'memory',
        project: 'project-b',
        tags: ['perses'],
        // Falls back to the dashboard name when there is no display name
        title: 'memory',
        persesDashboard: serverDashboards[1],
      },
    ]);
  });

  it('keeps the same metadata when a refetch does not change the dropdown fields', async () => {
    const { result, refetchDashboards } = setup();
    await waitForInitialLoad(result);
    const first = result.current.activeProjectDashboardsMetadata;

    // New objects with the same name, display name and project (another field changed)
    serverDashboards = [
      dashboard('cpu', 'project-a', 'CPU usage', { duration: '1h' }),
      dashboard('memory', 'project-b'),
    ];
    await refetchDashboards();

    expect(result.current.persesDashboards[0].spec.duration).toBe('1h');
    expect(result.current.activeProjectDashboardsMetadata).toBe(first);
  });

  it.each([
    {
      change: 'a display name changes',
      next: () => [
        dashboard('cpu', 'project-a', 'CPU (renamed)'),
        dashboard('memory', 'project-b'),
      ],
      expected: [
        { name: 'cpu', project: 'project-a', title: 'CPU (renamed)' },
        { name: 'memory', project: 'project-b', title: 'memory' },
      ],
    },
    {
      change: 'a project changes',
      next: () => [dashboard('cpu', 'project-c', 'CPU usage'), dashboard('memory', 'project-b')],
      expected: [
        { name: 'cpu', project: 'project-c', title: 'CPU usage' },
        { name: 'memory', project: 'project-b', title: 'memory' },
      ],
    },
    {
      change: 'a dashboard is added',
      next: () => [
        dashboard('cpu', 'project-a', 'CPU usage'),
        dashboard('memory', 'project-b'),
        dashboard('network', 'project-a'),
      ],
      expected: [
        { name: 'cpu', project: 'project-a', title: 'CPU usage' },
        { name: 'memory', project: 'project-b', title: 'memory' },
        { name: 'network', project: 'project-a', title: 'network' },
      ],
    },
    {
      change: 'a dashboard is removed',
      next: () => [dashboard('cpu', 'project-a', 'CPU usage')],
      expected: [{ name: 'cpu', project: 'project-a', title: 'CPU usage' }],
    },
  ])('rebuilds the metadata when $change', async ({ next, expected }) => {
    const { result, refetchDashboards } = setup();
    await waitForInitialLoad(result);
    const first = result.current.activeProjectDashboardsMetadata;

    serverDashboards = next();
    await refetchDashboards();

    expect(result.current.activeProjectDashboardsMetadata).not.toBe(first);
    expect(dropdownEntries(result)).toEqual(expected);
  });

  it('only returns dashboards for the project in the URL', async () => {
    const { result } = setup('/monitoring/v2/dashboards/view?project=project-b');
    await waitForInitialLoad(result);

    expect(result.current.activeProject).toBe('project-b');
    expect(dropdownEntries(result)).toEqual([
      { name: 'memory', project: 'project-b', title: 'memory' },
    ]);
  });

  it('navigates to the selected dashboard with its project and duration', async () => {
    serverDashboards = [
      dashboard('cpu', 'project-a', 'CPU usage', { duration: '6h', refreshInterval: '30s' }),
    ];
    const { result } = setup();
    await waitForInitialLoad(result);

    act(() => result.current.changeBoard('cpu'));

    expect(result.current.location.pathname).toBe('/monitoring/v2/dashboards/view');
    expect(Object.fromEntries(new URLSearchParams(result.current.location.search))).toEqual({
      project: 'project-a',
      dashboard: 'cpu',
      start: '6h',
      refresh: '30s',
    });
  });
});
