import { vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runSignalQuery: vi.fn(),
  consoleEvents: vi.fn(),
  listDomains: vi.fn(),
}));
vi.mock('@/shared/utils/signal-query', () => ({
  runSignalQuery: mocks.runSignalQuery,
  getSignalTimeout: vi.fn(),
}));
vi.mock('@/features/troubleshooting/korrel8r/client', () => ({
  listDomains: mocks.listDomains,
  consoleEvents: mocks.consoleEvents,
}));
vi.mock('@/features/troubleshooting/korrel8r/client/client', () => ({
  createClient: (config: unknown) => config,
}));
vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({ consoleFetch: vi.fn() }));

import {
  getConsoleUpdates,
  listDomains,
} from '@/features/troubleshooting/korrel8r/korrel8r-client';

beforeEach(() => vi.clearAllMocks());

it('applies the query deadline and passes the bounded signal to the client', () => {
  const caller = new AbortController().signal;
  const bounded = new AbortController().signal;
  mocks.runSignalQuery.mockImplementation((_signal, _caller, query) => query(bounded));
  listDomains(caller);
  expect(mocks.runSignalQuery).toHaveBeenCalledWith(
    'troubleshootingPanel',
    caller,
    expect.any(Function),
  );
  expect(mocks.listDomains).toHaveBeenCalledWith({
    client: expect.objectContaining({ signal: bounded }),
  });
});

it('does not wrap the long-lived console event stream in a query deadline', () => {
  const signal = new AbortController().signal;
  getConsoleUpdates(signal);
  expect(mocks.runSignalQuery).not.toHaveBeenCalled();
  expect(mocks.consoleEvents).toHaveBeenCalledWith(
    expect.objectContaining({
      client: expect.objectContaining({ signal }),
    }),
  );
});
