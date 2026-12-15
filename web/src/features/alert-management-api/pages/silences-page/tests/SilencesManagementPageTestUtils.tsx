import { Silence, SilenceStates } from '@openshift-console/dynamic-plugin-sdk';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useMemo } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import { SilencesManagementPage } from '@/features/alert-management-api/pages/silences-page/SilencesManagementPage';
import { getMockSilencesPageResponse } from '@/features/alert-management-api/tests/fixtures/mock-responses';
import { toManagedSilence } from '@/features/alert-management-api/utils/silences';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

const toastMock = vi.hoisted(() => vi.fn());
export const addToast = toastMock;
vi.mock('@openshift-console/dynamic-plugin-sdk', async () => ({
  ...(await vi.importActual('@openshift-console/dynamic-plugin-sdk/lib/api/common-types')),
  ...(await vi.importActual('@/shared/test-utils/sdk-const-enums')),
  useToast: () => ({ addToast: toastMock }),
  ResourceIcon: () => null,
  GreenCheckCircleIcon: () => null,
  Timestamp: ({ timestamp }: { timestamp: string }) => <time>{timestamp}</time>,
}));

const silenceQueryState = vi.hoisted(() => ({
  data: undefined as Silence[] | undefined,
  isFetching: false,
  isLoading: false,
  isError: false,
  error: null as Error | null,
  dataUpdatedAt: 0,
}));

const managementQueryState = vi.hoisted(() => ({
  rules: {
    data: {} as object | undefined,
    isLoading: false,
    isError: false,
    error: null as Error | null,
    dataUpdatedAt: 0,
  },
  alerts: {
    data: {} as object | undefined,
    isLoading: false,
    isError: false,
    error: null as Error | null,
    dataUpdatedAt: 0,
  },
}));

export const query = silenceQueryState;
export const managementQueries = managementQueryState;

vi.mock('@/features/alert-management-api/hooks/useAlertManagementData', () => ({
  useAlertManagementData: () => {
    const { data: silences } = query;
    const { data: rules } = managementQueries.rules;
    const { data: alerts } = managementQueries.alerts;

    const data = useMemo(
      () =>
        rules && alerts && silences
          ? { rules: [], alerts: [], silences: silences.map(toManagedSilence) }
          : undefined,
      [silences, rules, alerts],
    );

    return {
      data,
      rulesQuery: managementQueries.rules,
      alertsQuery: managementQueries.alerts,
      silencesQuery: query,
    };
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name) => values?.[name] ?? name),
  }),
}));

vi.mock('@/shared/components/SilenceStateWithTimestamp', () => ({
  SilenceStateWithTimestamp: ({ silence }: { silence: Silence }) => (
    <span>{silence.status?.state}</span>
  ),
}));

export let navigate: ReturnType<typeof useNavigate>;

function History() {
  const nextNavigate = useNavigate();

  useEffect(() => {
    navigate = nextNavigate;
  }, [nextNavigate]);

  const { pathname, search } = useLocation();
  return (
    <output data-testid="query" data-pathname={pathname}>
      {search}
    </output>
  );
}

function TestPage({ search = '' }: { search?: string }) {
  return (
    <MemoryRouter initialEntries={['/silences' + search]}>
      <QueryParamProvider adapter={ReactRouter7Adapter}>
        <SilencesManagementPage />
      </QueryParamProvider>
      <History />
    </MemoryRouter>
  );
}

export const mount = (search = '') => render(<TestPage search={search} />);

export const rerenderPage = (view: ReturnType<typeof render>) => view.rerender(<TestPage />);

export const resetPageQueries = () => {
  query.data = getMockSilencesPageResponse().filter(
    ({ status }) => status.state !== SilenceStates.Expired,
  );

  for (const endpoint of Object.values(managementQueries)) {
    Object.assign(endpoint, {
      data: {},
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: 0,
    });
  }

  addToast.mockClear();
  query.isFetching = false;
  query.isLoading = false;
  query.isError = false;
  query.error = null;
  query.dataUpdatedAt = 0;
};

export const tableNames = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent);

export const currentParams = () => new URLSearchParams(screen.getByTestId('query').textContent!);

export const checkedRows = () =>
  within(screen.getByRole('table'))
    .getAllByRole('checkbox')
    .filter((checkbox) => (checkbox as HTMLInputElement).checked);

export const openFilters = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Open silence filters' }));
};

export const selectState = async (state: string) => {
  if (!screen.queryByRole('heading', { name: 'Filter silences' })) {
    openFilters();
  }

  const panel = within(document.getElementById('silence-filters')!);
  const toggle = panel.getByRole('button', {
    name: /^(State(?: \(\d+\))?|Active|Pending|Expired)$/,
  });
  await act(async () => fireEvent.click(toggle));

  for (const label of ['Active', 'Pending', 'Expired']) {
    const checkbox = screen.getByRole('checkbox', {
      name: new RegExp(`^${label} \\(`),
    }) as HTMLInputElement;

    if (checkbox.checked !== (label === state)) {
      fireEvent.click(checkbox);
    }
  }

  await act(async () => fireEvent.click(toggle));
};
