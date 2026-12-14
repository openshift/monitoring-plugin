/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import { DashboardCreateDialog } from '@/features/perses-dashboards/components/DashboardCreateDialog';
import { ToastProvider } from '@/features/perses-dashboards/components/ToastProvider';
import { createTestI18n } from '@/shared/test-utils/create-test-i18n';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => {
  const commonTypes = await vi.importActual(
    '@openshift-console/dynamic-plugin-sdk/lib/api/common-types',
  );
  const constEnums = await vi.importActual('@/shared/test-utils/sdk-const-enums');
  return {
    ...commonTypes,
    ...constEnums,
    // Not read by any code path this dialog exercises - only needs to exist so the
    // `import { PrometheusEndpoint } from '...'` in @/shared/utils/utils.ts resolves.
    PrometheusEndpoint: {},
    useActiveNamespace: () => ['test-project', vi.fn()],
    useK8sWatchResource: () => [[], true],
  };
});

vi.mock('@/features/perses-dashboards/hooks/usePersesDashboardAccess', () => ({
  usePersesDashboardAccess: () => [true, false],
}));

vi.mock(
  '@/features/perses-dashboards/components/DashboardDialogHelpers',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/features/perses-dashboards/components/DashboardDialogHelpers')
    >()),
    // processForm awaits ensureProjectExists (which otherwise hits the real project-list/creation
    // network calls) before calling the mutation under test.
    useProjectCreation: () => ({
      ensureProjectExists: vi.fn().mockResolvedValue(undefined),
      isCreatingProject: false,
    }),
  }),
);

const createMutate = vi.fn();

vi.mock('@/features/perses-dashboards/utils/dashboard-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/perses-dashboards/utils/dashboard-api')>()),
  useCreateDashboardMutation: () => ({ mutate: createMutate, isPending: false }),
  // Resolved synchronously so the create form isn't stuck in a permanent loading state.
  useDashboardList: () => ({ data: [], isLoading: false, isError: false }),
}));

function makeWrapper(i18n: Awaited<ReturnType<typeof createTestI18n>>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    const queryClient = new QueryClient();
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <QueryParamProvider adapter={ReactRouter7Adapter}>
            <I18nextProvider i18n={i18n}>
              <ToastProvider>{children}</ToastProvider>
            </I18nextProvider>
          </QueryParamProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  };
}

// Registers a synthetic 'fr' translation that reorders the given key's placeholder relative to
// the checked-in English string, then switches to it. Asserting on the reordered text proves the
// production code drives real i18next interpolation rather than string concatenation: reverting a
// fix to `t(\`...${value}...\`)` would use the already-interpolated English string as the lookup
// key, find no 'fr' resource for it, and fail the assertion.
async function withTranslation(key: string, frenchValue: string) {
  const i18n = await createTestI18n();
  i18n.addResource('fr', String(i18n.options.defaultNS), key, frenchValue);
  await i18n.changeLanguage('fr');
  return i18n;
}

beforeEach(() => {
  createMutate.mockReset();
});

describe('DashboardCreateDialog', () => {
  it('interpolates the dashboard name into the create-success toast, using a reordered translation', async () => {
    createMutate.mockImplementation((dashboard, { onSuccess }) => onSuccess(dashboard));
    const i18n = await withTranslation(
      'Dashboard {{name}} has been successfully created',
      '{{name}} : tableau de bord créé avec succès',
    );

    render(<DashboardCreateDialog isOpen onClose={vi.fn()} />, { wrapper: makeWrapper(i18n) });
    fireEvent.change(screen.getByRole('textbox', { name: '' }), {
      target: { value: 'My New Dashboard' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByText('My New Dashboard : tableau de bord créé avec succès'),
    ).toBeDefined();
  });

  it('interpolates the error message into the create-failure toast, using a reordered translation', async () => {
    createMutate.mockImplementation((_dashboard, { onError }) =>
      onError(new Error('name already exists')),
    );
    const i18n = await withTranslation(
      'Could not create dashboard. {{error}}',
      'Erreur ({{error}}) : création du tableau de bord impossible',
    );

    render(<DashboardCreateDialog isOpen onClose={vi.fn()} />, { wrapper: makeWrapper(i18n) });
    fireEvent.change(screen.getByRole('textbox', { name: '' }), {
      target: { value: 'Duplicate Name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByText(
        'Erreur (name already exists) : création du tableau de bord impossible',
      ),
    ).toBeDefined();
  });
});
