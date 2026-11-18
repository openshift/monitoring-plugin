import { consoleFetchJSON } from '@openshift-console/dynamic-plugin-sdk';

type Signal = 'distributedTracing' | 'troubleshootingPanel';
type QueryConfig = { timeout?: number };
type PluginConfig = Partial<Record<Signal, QueryConfig>>;

let configRequest: Promise<PluginConfig> | undefined;

// The backend reads configuration once at startup. Share its immutable snapshot
// across queries, but retry on the next query if loading configuration failed.
export const getSignalTimeout = async (signal: Signal): Promise<number | undefined> => {
  if (!configRequest) {
    configRequest = consoleFetchJSON('/api/plugins/monitoring-console-plugin/config')
      .then((config) => config as PluginConfig)
      .catch(() => {
        configRequest = undefined;
        return {};
      });
  }
  const config = await configRequest;
  const seconds = config[signal]?.timeout;
  return seconds === undefined ? undefined : seconds * 1000;
};

// Keep the deadline alive through response-body decoding, not just until headers
// arrive. Cancellation from the caller and the query deadline both abort I/O.
// Do not use this for long-lived event streams.
export const runSignalQuery = async <T>(
  signal: Signal,
  callerSignal: AbortSignal,
  query: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const timeout = await getSignalTimeout(signal);
  callerSignal.throwIfAborted();
  if (timeout === undefined || timeout <= 0) {
    return query(callerSignal);
  }
  const controller = new AbortController();
  const abort = () => controller.abort(callerSignal.reason);
  callerSignal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new DOMException('Query timed out', 'TimeoutError')),
    timeout,
  );
  try {
    return await query(controller.signal);
  } finally {
    clearTimeout(timer);
    callerSignal.removeEventListener('abort', abort);
  }
};
