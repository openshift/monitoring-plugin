/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

import { useTempoResources } from '@/features/tracing/hooks/useTempoResources';

const { config } = vi.hoisted(() => ({ config: vi.fn() }));
vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({ consoleFetchJSON: config }));

const fetchTempo = vi.fn<typeof fetch>();
let client: QueryClient;

beforeEach(() => {
  vi.useFakeTimers();
  config.mockReset();
  fetchTempo.mockReset();
  vi.stubGlobal('fetch', fetchTempo);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, cacheTime: Infinity } } });
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mountDiscovery() {
  return renderHook(useTempoResources, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

it.each([
  ['omitted', {}, 30_000],
  ['configured', { timeout: 1 }, 1_000],
  ['disabled', { timeout: 0 }, 60_000],
] as const)(
  'honors the %s deadline independently of caller cancellation',
  async (mode, section, ms) => {
    config.mockResolvedValue({ distributedTracing: section });
    fetchTempo.mockImplementation(
      async (_url, { signal }) =>
        new Response(
          new ReadableStream({
            start(body) {
              signal.addEventListener('abort', () => body.error(signal.reason), { once: true });
            },
          }),
        ),
    );
    const { unmount } = mountDiscovery();
    await act(() => vi.advanceTimersByTimeAsync(ms - 1));
    const signal = fetchTempo.mock.calls[0][1].signal;
    expect(signal.aborted).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    if (mode === 'disabled') {
      expect(signal.aborted).toBe(false);
      unmount();
      expect(signal.reason.name).toBe('AbortError');
    } else {
      expect(signal.reason.name).toBe('TimeoutError');
    }
  },
);

it('does not start discovery if the caller cancels while configuration is in flight', async () => {
  config.mockResolvedValue({ distributedTracing: { timeout: 0 } });
  const { unmount } = mountDiscovery();
  expect(config).toHaveBeenCalledTimes(1);
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(fetchTempo).not.toHaveBeenCalled();
});

it('preserves the API error used to display the missing Tempo Operator state', async () => {
  const body = { status: 'error', errorType: 'TempoCRDNotFound', error: 'Tempo CRDs not found' };
  config.mockResolvedValue({});
  fetchTempo.mockResolvedValue(Response.json(body, { status: 404 }));
  const { result } = mountDiscovery();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(result.current.error).toMatchObject({ status: 404, json: body });
});
