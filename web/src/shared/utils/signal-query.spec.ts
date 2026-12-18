import { vi } from 'vitest';

import { getSignalTimeout, runSignalQuery } from '@/shared/utils/signal-query';

const { consoleFetchJSON } = vi.hoisted(() => ({ consoleFetchJSON: vi.fn() }));
vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({ consoleFetchJSON }));

beforeEach(() => {
  consoleFetchJSON.mockReset();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it('shares in-flight reads across signals but sees rolled-out config on the next query', async () => {
  consoleFetchJSON
    .mockResolvedValueOnce({
      distributedTracing: { timeout: 30 },
      troubleshootingPanel: { timeout: 0 },
    })
    .mockResolvedValueOnce({ troubleshootingPanel: { timeout: 5 } });
  expect(
    await Promise.all([
      getSignalTimeout('distributedTracing'),
      getSignalTimeout('troubleshootingPanel'),
    ]),
  ).toEqual([30000, 0]);
  expect(consoleFetchJSON).toHaveBeenCalledTimes(1);
  expect(await getSignalTimeout('troubleshootingPanel')).toBe(5000);
});

it.each([{}, { troubleshootingPanel: {} }, { troubleshootingPanel: { timeout: 0 } }])(
  'does not impose a deadline when absent or zero: %j',
  async (config) => {
    consoleFetchJSON.mockResolvedValue(config);
    const controller = new AbortController();
    const query = vi.fn(async (signal) => {
      expect(signal).toBe(controller.signal);
      return 'result';
    });
    expect(await runSignalQuery('troubleshootingPanel', controller.signal, query)).toBe('result');
    expect(vi.getTimerCount()).toBe(0);
  },
);

it('aborts a slow query, including response-body decoding', async () => {
  consoleFetchJSON.mockResolvedValue({ troubleshootingPanel: { timeout: 0.05 } });
  const request = runSignalQuery(
    'troubleshootingPanel',
    new AbortController().signal,
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const assertion = expect(request).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(50);
  await assertion;
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves caller cancellation and cleans up the timer', async () => {
  consoleFetchJSON.mockResolvedValue({ troubleshootingPanel: { timeout: 60 } });
  const controller = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const request = runSignalQuery(
    'troubleshootingPanel',
    controller.signal,
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        started();
      }),
  );
  await ready;
  const assertion = expect(request).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await assertion;
  expect(vi.getTimerCount()).toBe(0);
});

it('cleans up after success or failure', async () => {
  consoleFetchJSON.mockResolvedValue({ troubleshootingPanel: { timeout: 60 } });
  await runSignalQuery('troubleshootingPanel', new AbortController().signal, async () => 'ok');
  await expect(
    runSignalQuery('troubleshootingPanel', new AbortController().signal, async () => {
      throw new Error('failed');
    }),
  ).rejects.toThrow('failed');
  expect(vi.getTimerCount()).toBe(0);
});

it('retries config loading after failure without blocking queries', async () => {
  consoleFetchJSON.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({
    distributedTracing: { timeout: 60 },
  });
  expect(await getSignalTimeout('distributedTracing')).toBeUndefined();
  expect(await getSignalTimeout('distributedTracing')).toBe(60000);
});
