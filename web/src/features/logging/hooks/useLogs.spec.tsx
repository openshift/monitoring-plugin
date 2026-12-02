/** @vitest-environment jsdom */

import { act, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';

import { LogsContext } from '@/features/logging/hooks/LogsConfigProvider';
import { useLogs } from '@/features/logging/hooks/useLogs';
import { Config, Schema, SchemaConfig } from '@/features/logging/utils/logs-types';
import { executeQueryRange } from '@/features/logging/utils/loki-client';

vi.mock('@/features/logging/utils/loki-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/logging/utils/loki-client')>()),
  executeQueryRange: vi.fn(),
}));

const configA: Config = { logsLimit: 100, schema: SchemaConfig.viaq };
const configB: Config = { logsLimit: 500, schema: SchemaConfig.otel, timeout: 30 };

let contextConfig: Config;
const wrapper = ({ children }: PropsWithChildren) => (
  <LogsContext.Provider value={{ config: contextConfig, configLoaded: true }}>
    {children}
  </LogsContext.Provider>
);

beforeEach(() => {
  contextConfig = configA;
  vi.mocked(executeQueryRange).mockReturnValue({
    // Never resolves, so the test only observes how the request was built
    request: () => new Promise(() => undefined),
    abort: vi.fn(),
  } as unknown as ReturnType<typeof executeQueryRange>);
});

afterEach(() => {
  vi.mocked(executeQueryRange).mockReset();
});

type GetLogs = ReturnType<typeof useLogs>['getLogs'];
const callGetLogs = (getLogs: GetLogs) =>
  act(async () => {
    void getLogs({ query: '{ app="a" }', schema: Schema.viaq });
  });

const lastRequestConfig = () => vi.mocked(executeQueryRange).mock.lastCall?.[0].config;

describe('useLogs', () => {
  it('queries logs with the config from the context', async () => {
    const { result } = renderHook(() => useLogs(), { wrapper });

    await callGetLogs(result.current.getLogs);

    expect(executeQueryRange).toHaveBeenCalledOnce();
    expect(lastRequestConfig()).toBe(configA);
  });

  it('uses the latest context config, even from a getLogs captured before it changed', async () => {
    const { result, rerender } = renderHook(() => useLogs(), { wrapper });
    const getLogsBeforeChange = result.current.getLogs;

    contextConfig = configB;
    rerender();
    await callGetLogs(getLogsBeforeChange);

    expect(executeQueryRange).toHaveBeenCalledOnce();
    expect(lastRequestConfig()).toBe(configB);
  });
});
