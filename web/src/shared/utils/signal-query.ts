import { consoleFetchJSON } from '@openshift-console/dynamic-plugin-sdk';

type Signal = 'distributedTracing' | 'troubleshootingPanel';
type QueryConfig = { timeout?: number };
type PluginConfig = Partial<Record<Signal, QueryConfig>>;

let configRequest: Promise<PluginConfig> | undefined;

// Share only concurrent reads: COO can roll out a new config while this tab stays open.
export const getSignalTimeout = async (feature: Signal): Promise<number | undefined> => {
  configRequest ??= consoleFetchJSON('/api/plugins/monitoring-console-plugin/config', 'GET', {
    cache: 'no-store',
  })
    .catch(() => ({}))
    .finally(() => {
      configRequest = undefined;
    });
  const config = await configRequest;
  const seconds = config[feature]?.timeout;
  return seconds === undefined ? undefined : seconds * 1000;
};

// Keep the deadline alive through response-body decoding, not just until headers
// arrive. Cancellation from the caller and the query deadline both abort I/O.
// Do not use this for long-lived event streams.
export const runSignalQuery = async <T>(
  feature: Signal,
  callerSignal: AbortSignal,
  query: (signal: AbortSignal, timeout: number | undefined) => Promise<T>,
  defaultTimeout?: number,
): Promise<T> => {
  callerSignal.throwIfAborted();
  const timeout = (await getSignalTimeout(feature)) ?? defaultTimeout;
  callerSignal.throwIfAborted();
  if (timeout === undefined || timeout <= 0) {
    return query(callerSignal, timeout);
  }
  const controller = new AbortController();
  const abort = () => controller.abort(callerSignal.reason);
  callerSignal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('', 'TimeoutError')), timeout);
  try {
    return await query(controller.signal, timeout);
  } catch (error) {
    // Body readers can report AbortError instead of the original abort reason.
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    callerSignal.removeEventListener('abort', abort);
  }
};
