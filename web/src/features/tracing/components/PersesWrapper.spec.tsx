/** @vitest-environment jsdom */
import { useDataQueriesContext } from '@perses-dev/plugin-system';
import type { PanelProps } from '@perses-dev/plugin-system';
import type { TraceData } from '@perses-dev/spec';
import { render, renderHook, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

import {
  PersesPanelPluginWrapper,
  usePersesTraceData,
} from '@/features/tracing/components/PersesWrapper';

vi.mock('@perses-dev/plugin-system', () => ({
  dynamicImportPluginLoader: vi.fn(),
  useDataQueriesContext: vi.fn(),
}));

vi.mock('@perses-dev/components', () => ({}));
vi.mock('@perses-dev/dashboards', () => ({}));
vi.mock('@perses-dev/tempo-plugin', () => ({ getPluginModule: () => ({}) }));
vi.mock('@perses-dev/scatter-chart-plugin', () => ({ getPluginModule: () => ({}) }));
vi.mock('@perses-dev/trace-table-plugin', () => ({ getPluginModule: () => ({}) }));
vi.mock('@perses-dev/tracing-gantt-chart-plugin', () => ({ getPluginModule: () => ({}) }));

const pendingContext: ReturnType<typeof useDataQueriesContext> = {
  isPending: true,
  isFetching: false,
  queryDefinitions: [],
  queryResults: [
    {
      definition: { kind: 'TraceQuery', spec: { plugin: { kind: 'TempoTraceQuery', spec: {} } } },
      isPending: true,
      isFetching: false,
      error: null,
    },
  ],
  errors: [],
  refetchAll: vi.fn(),
};

const plugin = {
  createInitialOptions: () => ({}),
  PanelComponent: vi.fn<(props: PanelProps<Record<string, never>, TraceData>) => ReactElement>(
    () => <div>Trace panel</div>,
  ),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useDataQueriesContext).mockReturnValue(pendingContext);
});

describe('tracing query loading', () => {
  it('keeps the plugin wrapper loading until pending queries settle', () => {
    const { rerender } = render(
      <PersesPanelPluginWrapper plugin={plugin} spec={{}} noResults={<div>No traces</div>} />,
    );
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(screen.queryByText('No traces')).toBeNull();
    expect(plugin.PanelComponent).not.toHaveBeenCalled();

    vi.mocked(useDataQueriesContext).mockReturnValue({
      ...pendingContext,
      isPending: false,
      queryResults: pendingContext.queryResults.map((query) => ({ ...query, isPending: false })),
    });
    rerender(
      <PersesPanelPluginWrapper plugin={plugin} spec={{}} noResults={<div>No traces</div>} />,
    );
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('No traces')).toBeTruthy();
  });

  it('does not render a panel before its pending query runs', () => {
    const { rerender } = render(<PersesPanelPluginWrapper plugin={plugin} spec={{}} />);
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(plugin.PanelComponent).not.toHaveBeenCalled();

    vi.mocked(useDataQueriesContext).mockReturnValue({
      ...pendingContext,
      isPending: false,
      queryResults: pendingContext.queryResults.map((query) => ({ ...query, isPending: false })),
    });
    rerender(<PersesPanelPluginWrapper plugin={plugin} spec={{}} />);
    expect(screen.getByText('Trace panel')).toBeTruthy();
  });

  it.each([
    { isPending: true, isFetching: false, empty: false, loading: true },
    { isPending: false, isFetching: true, empty: false, loading: true },
    { isPending: false, isFetching: false, empty: true, loading: true },
    { isPending: false, isFetching: false, empty: false, loading: false },
  ])('preserves both loading predicates for %j', ({ isPending, isFetching, empty, loading }) => {
    vi.mocked(useDataQueriesContext).mockReturnValue({
      ...pendingContext,
      isPending,
      isFetching,
      queryResults: empty
        ? []
        : pendingContext.queryResults.map((query) => ({ ...query, isPending, isFetching })),
    });
    const { result } = renderHook(() => usePersesTraceData());
    expect(result.current.loading).toBe(loading);

    render(<PersesPanelPluginWrapper plugin={plugin} spec={{}} noResults={<div>No traces</div>} />);
    expect(screen.queryByRole('progressbar') !== null).toBe(loading);
    expect(screen.queryByText('No traces') !== null).toBe(!loading);
  });
});
