/** @vitest-environment jsdom */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

import { useFetchPersesDashboard } from '@/features/perses-dashboards/utils/perses-client';

vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({ consoleFetchJSON: vi.fn() }));
vi.mock(import('use-query-params'), async (importOriginal) => ({
  ...(await importOriginal()),
  useQueryParam: () => [undefined, vi.fn()],
}));

it('keeps an uncached dashboard loading when its initial request is paused', () => {
  onlineManager.setOnline(false);
  const client = new QueryClient();
  const { result, unmount } = renderHook(() => useFetchPersesDashboard('demo', 'new-dashboard'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  try {
    expect(client.getQueryState(['dashboards', 'demo', 'new-dashboard'])?.fetchStatus).toBe(
      'paused',
    );
    expect(result.current.persesDashboardLoading).toBe(true);
  } finally {
    unmount();
    client.clear();
    onlineManager.setOnline(true);
  }
});
