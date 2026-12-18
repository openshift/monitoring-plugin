import { vi } from 'vitest';

import {
  getConsoleUpdates,
  listDomains,
} from '@/features/troubleshooting/korrel8r/korrel8r-client';

const { consoleFetch, consoleFetchJSON } = vi.hoisted(() => ({
  consoleFetch: vi.fn(),
  consoleFetchJSON: vi.fn(),
}));
vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({ consoleFetch, consoleFetchJSON }));

beforeEach(() => {
  vi.resetAllMocks();
  // Node's Request needs a base URL for the relative paths the browser accepts.
  vi.stubGlobal(
    'Request',
    class extends Request {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === 'string' ? new URL(input, 'http://localhost') : input, init);
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('retains the SDK deadline after config failure and adopts the recovered policy on the next query', async () => {
  consoleFetchJSON.mockRejectedValueOnce(new Error('config unavailable')).mockResolvedValue({
    troubleshootingPanel: { timeout: 5 },
  });
  consoleFetch.mockImplementation(async () => Response.json(['log']));
  const { signal } = new AbortController();

  expect((await listDomains(signal)).data).toEqual(['log']);
  expect(consoleFetch.mock.calls[0][2]).toBeUndefined();
  expect((await listDomains(signal)).data).toEqual(['log']);
  expect(consoleFetch.mock.calls[1][2]).toBe(-1);
  expect(consoleFetchJSON).toHaveBeenCalledTimes(2);
});

it.each([0, 0.1])('keeps the body cancellable with timeout %s', async (timeout) => {
  vi.useFakeTimers();
  consoleFetchJSON.mockResolvedValue({ troubleshootingPanel: { timeout } });
  consoleFetch.mockImplementation(
    async (_url, { signal }: RequestInit) =>
      new Response(
        new ReadableStream({
          start(body) {
            signal.addEventListener('abort', () => body.error(new DOMException('', 'AbortError')), {
              once: true,
            });
          },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
  );
  const caller = new AbortController();
  const request = listDomains(caller.signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(consoleFetch.mock.calls[0][2]).toBe(-1);
  const assertion = expect(request).rejects.toMatchObject({
    name: timeout ? 'TimeoutError' : 'AbortError',
  });
  if (!timeout) caller.abort();
  await vi.advanceTimersByTimeAsync(100);
  await assertion;
});

it('keeps console events outside the query deadline', async () => {
  consoleFetchJSON.mockResolvedValue({ troubleshootingPanel: { timeout: 1 } });
  consoleFetch.mockResolvedValue(
    new Response('data: {"view":"pod"}\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    }),
  );
  const { stream } = await getConsoleUpdates(new AbortController().signal);
  const iterator = stream[Symbol.asyncIterator]();
  expect((await iterator.next()).value).toEqual({ view: 'pod' });
  expect(consoleFetch.mock.calls[0][2]).toBeUndefined();
  expect(consoleFetchJSON).not.toHaveBeenCalled();
  await iterator.return?.();
});
