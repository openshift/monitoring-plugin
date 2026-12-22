/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import Korrel8rPanel from '@/features/troubleshooting/components/Korrel8rPanel';
import { graphNeighbors } from '@/features/troubleshooting/korrel8r/client';
import { defaultSearch } from '@/features/troubleshooting/store/actions';
import type { Search } from '@/features/troubleshooting/store/actions';

const state = vi.hoisted(() => ({
  search: undefined as Search | undefined,
  dispatch: vi.fn(),
  locationQuery: { toString: () => 'k8s:Pod:{}' },
}));

vi.mock('react-redux', () => ({
  useDispatch: () => state.dispatch,
  useSelector: () => state.search,
}));

vi.mock('@/features/troubleshooting/hooks/useLocationQuery', () => ({
  useLocationQuery: () => ({ query: state.locationQuery }),
}));

vi.mock('@/shared/hooks/useFeatures', () => ({
  useFeatures: () => ({
    features: { 'monitoring-console-plugin': { 'agent-navigation': false } },
  }),
}));

vi.mock('@/features/troubleshooting/hooks/usePluginAvailable', () => ({
  usePluginAvailable: () => [false, false],
}));

vi.mock('@/features/troubleshooting/components/AdvancedSearchForm', () => ({
  AdvancedSearchForm: () => null,
}));

vi.mock('@/features/troubleshooting/components/AgentMenu', () => ({ default: () => null }));

vi.mock('@/features/troubleshooting/components/TimeRangeDropdown', () => ({
  TimeRangeDropdown: () => null,
}));

vi.mock('@/features/troubleshooting/components/topology/Korrel8rTopology', () => ({
  Korrel8rTopology: () => null,
}));

vi.mock('@/features/troubleshooting/korrel8r/client', () => ({
  graphNeighbors: vi.fn(),
}));

describe('Korrel8rPanel cancellation', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    state.search = { ...defaultSearch, queryStr: state.locationQuery.toString() };
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.mocked(graphNeighbors).mockImplementation(() => new Promise<never>(() => {}));
  });

  afterEach(() => {
    queryClient.clear();
  });

  const renderPanel = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <Korrel8rPanel />
      </QueryClientProvider>,
    );

  it('shows Canceled after stopping a fetch and reruns the same correlation', async () => {
    renderPanel();
    await waitFor(() => expect(graphNeighbors).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('heading', { name: 'Searching' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('heading', { name: 'Canceled' });
    const correlate = screen.getByRole('button', { name: 'Correlate' });
    expect(correlate.getAttribute('aria-disabled')).not.toBe('true');

    fireEvent.click(correlate);
    await waitFor(() => expect(graphNeighbors).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('heading', { name: 'Canceled' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Searching' })).toBeTruthy();
    expect(state.dispatch).not.toHaveBeenCalled();
  });

  it('does not report a disabled query with a query string as canceled', () => {
    state.search = {
      ...defaultSearch,
      queryStr: state.locationQuery.toString(),
      depth: undefined,
    };
    renderPanel();

    expect(graphNeighbors).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Canceled' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'No correlated signals found' })).toBeTruthy();
  });
});
