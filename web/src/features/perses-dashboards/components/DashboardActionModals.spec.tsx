/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { QueryParamProvider } from 'use-query-params';

import {
  DeleteActionModal,
  DuplicateActionModal,
  RenameActionModal,
} from '@/features/perses-dashboards/components/DashboardActionModals';
import { ToastProvider } from '@/features/perses-dashboards/components/ToastProvider';
import { createTestI18n } from '@/shared/test-utils/create-test-i18n';
import { ReactRouter7Adapter } from '@/shared/utils/react-router-7-adapter';

vi.mock('@perses-dev/components', () => ({
  getResourceExtendedDisplayName: (resource: {
    spec?: { display?: { name?: string } };
    metadata: { name: string };
  }) => resource.spec?.display?.name ?? resource.metadata.name,
}));

vi.mock('@openshift-console/dynamic-plugin-sdk', async () => {
  const commonTypes = await vi.importActual(
    '@openshift-console/dynamic-plugin-sdk/lib/api/common-types',
  );
  const constEnums = await vi.importActual('@/shared/test-utils/sdk-const-enums');
  return {
    ...commonTypes,
    ...constEnums,
    // Not read by any code path these modals exercise - only needs to exist so the
    // `import { PrometheusEndpoint } from '...'` in @/shared/utils/utils.ts resolves.
    PrometheusEndpoint: {},
    useActiveNamespace: () => ['test-project', vi.fn()],
    useK8sWatchResource: () => [[], true],
  };
});

// Mocked directly (instead of the underlying async checkAccess/useAccessReview chain) so
// access is granted synchronously on first render - otherwise the modals' submit buttons
// are disabled while the real hook's react-query check is still loading.
vi.mock('@/features/perses-dashboards/hooks/usePersesDashboardAccess', () => ({
  usePersesDashboardAccess: () => [true, false],
}));

const updateMutate = vi.fn();
const createMutate = vi.fn();
const deleteMutate = vi.fn();

vi.mock(
  '@/features/perses-dashboards/components/DashboardDialogHelpers',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/features/perses-dashboards/components/DashboardDialogHelpers')
    >()),
    // DuplicateActionModal's processForm awaits ensureProjectExists (which otherwise hits the
    // real project-list/creation network calls) before calling the mutation under test.
    useProjectCreation: () => ({
      ensureProjectExists: vi.fn().mockResolvedValue(undefined),
      isCreatingProject: false,
    }),
  }),
);

vi.mock('@/features/perses-dashboards/utils/dashboard-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/perses-dashboards/utils/dashboard-api')>()),
  useUpdateDashboardMutation: () => ({ mutate: updateMutate, isPending: false }),
  useCreateDashboardMutation: () => ({ mutate: createMutate, isPending: false }),
  useDeleteDashboardMutation: () => ({ mutate: deleteMutate, isPending: false }),
  // DuplicateActionModal's name-validation schema depends on the existing dashboard list;
  // resolve it synchronously so the form isn't stuck in a permanent loading state.
  useDashboardList: () => ({ data: [], isLoading: false, isError: false }),
}));

function makeDashboard(displayName: string, metadataName = 'test-dashboard') {
  return {
    kind: 'Dashboard',
    metadata: { name: metadataName, project: 'test-project' },
    spec: { display: { name: displayName } },
  } as unknown as Parameters<typeof RenameActionModal>[0]['dashboard'];
}

// `i18n` is optional so plain-English tests can keep using the global test instance set up in
// vitest.setup.ts; tests that need a custom translation resource pass their own local instance.
function makeWrapper(i18n?: Awaited<ReturnType<typeof createTestI18n>>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    const queryClient = new QueryClient();
    const content = (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <QueryParamProvider adapter={ReactRouter7Adapter}>
            <ToastProvider>{children}</ToastProvider>
          </QueryParamProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    return i18n ? <I18nextProvider i18n={i18n}>{content}</I18nextProvider> : content;
  };
}

// Registers a synthetic 'fr' translation that reorders the given key's placeholder(s) relative
// to the checked-in English string, then switches to it. This proves the production code is
// driving real i18next interpolation (asserting on the reordered text) rather than string
// concatenation: reverting a fix to `t(\`...${value}...\`)` would use the already-interpolated
// English string as the lookup key, find no 'fr' resource for it, and fail the assertion below.
async function withTranslation(key: string, frenchValue: string) {
  const i18n = await createTestI18n();
  i18n.addResource('fr', String(i18n.options.defaultNS), key, frenchValue);
  await i18n.changeLanguage('fr');
  return i18n;
}

// RenameActionModal/DeleteActionModal's onError re-throws after adding the toast alert (existing,
// unchanged production behavior) so callers of `mutate` can react to the failure too. The real
// `useMutation` would invoke `onError` and handle whatever it does with the error internally; our
// mock calls the real (unmocked) `onError` callback directly, so it must do the same - catching
// the re-thrown error right here, at the point where our mock invokes it, keeps that error from
// ever reaching an unhandled-rejection state (no process-level listener, nothing to leak or rely
// on Vitest's own error-suppression behavior for) while still letting the test assert on exactly
// what was thrown.
function callOnErrorAndCaptureThrow(onError: (err: Error) => void, err: Error): unknown {
  try {
    onError(err);
    return undefined;
  } catch (thrown) {
    return thrown;
  }
}

beforeEach(() => {
  updateMutate.mockReset();
  createMutate.mockReset();
  deleteMutate.mockReset();
});

describe('RenameActionModal', () => {
  it('interpolates the dashboard name into the rename-success toast, using a reordered translation', async () => {
    updateMutate.mockImplementation((dashboard, { onSuccess }) => onSuccess(dashboard));
    const i18n = await withTranslation(
      'Dashboard {{name}} has been successfully updated',
      '{{name}} : mise à jour du tableau de bord réussie',
    );

    render(
      <RenameActionModal
        dashboard={makeDashboard('Prod & Staging')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Prod & Staging v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(
      await screen.findByText('Prod & Staging v2 : mise à jour du tableau de bord réussie'),
    ).toBeDefined();
  });

  it('interpolates the error message into the rename-failure toast, using a reordered translation', async () => {
    let thrown: unknown;
    updateMutate.mockImplementation((_dashboard, { onError }) => {
      thrown = callOnErrorAndCaptureThrow(onError, new Error('conflict'));
    });
    const i18n = await withTranslation(
      'Could not rename dashboard. {{error}}',
      'Erreur ({{error}}) : impossible de renommer le tableau de bord',
    );

    render(
      <RenameActionModal
        dashboard={makeDashboard('My Dashboard')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My Dashboard 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(
      await screen.findByText('Erreur (conflict) : impossible de renommer le tableau de bord'),
    ).toBeDefined();
    // RenameActionModal's onError re-throws the original error after adding the toast alert.
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('conflict');
  });
});

describe('DuplicateActionModal', () => {
  it('interpolates the dashboard name into the duplicate-success toast, using a reordered translation', async () => {
    createMutate.mockImplementation((dashboard, { onSuccess }) => onSuccess(dashboard));
    const i18n = await withTranslation(
      'Dashboard {{name}} has been successfully created',
      '{{name}} : tableau de bord dupliqué avec succès',
    );

    render(
      <DuplicateActionModal
        dashboard={makeDashboard('Prod Overview', 'prod-overview')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Prod Overview Copy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));

    expect(
      await screen.findByText('Prod Overview Copy : tableau de bord dupliqué avec succès'),
    ).toBeDefined();
  });

  it('interpolates the error message into the duplicate-failure toast, using a reordered translation', async () => {
    createMutate.mockImplementation((_dashboard, { onError }) => onError(new Error('forbidden')));
    const i18n = await withTranslation(
      'Could not duplicate dashboard. {{error}}',
      'Erreur ({{error}}) : duplication du tableau de bord impossible',
    );

    render(
      <DuplicateActionModal
        dashboard={makeDashboard('My Dashboard')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My Dashboard Copy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));

    expect(
      await screen.findByText('Erreur (forbidden) : duplication du tableau de bord impossible'),
    ).toBeDefined();
  });
});

describe('DeleteActionModal', () => {
  const EXTRACTED_DELETE_CONFIRMATION_KEY =
    'Are you sure you want to delete <strong/>? This action can not be undone.';

  it('bolds the dashboard name inside the delete-confirmation sentence', () => {
    render(
      <DeleteActionModal
        dashboard={makeDashboard('My Dashboard')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper() },
    );

    const nameEl = screen.getByText('My Dashboard');
    expect(nameEl.tagName).toBe('STRONG');
    expect(screen.getByText(/Are you sure you want to delete/)).toBeDefined();
    expect(screen.getByText(/This action can not be undone\./)).toBeDefined();
  });

  it('renders a dashboard name containing special characters without breaking interpolation', () => {
    const specialName = 'Prod <Metrics> & "Alerts"';
    render(
      <DeleteActionModal
        dashboard={makeDashboard(specialName)}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper() },
    );

    const nameEl = screen.getByText(specialName);
    expect(nameEl.tagName).toBe('STRONG');
  });

  it('derives a Trans runtime key that matches the statically extracted catalog key', async () => {
    const i18n = await createTestI18n();
    const tSpy = vi.spyOn(i18n, 't');

    render(
      <DeleteActionModal
        dashboard={makeDashboard('My Dashboard')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );

    // Guards against a `Trans` implementation (e.g. interpolating the name directly as a JSX
    // text child) whose runtime key diverges from what i18next-cli statically extracts for the
    // same JSX - a translator's entry under the extracted key would then never be matched.
    expect(tSpy.mock.calls.some(([key]) => key === EXTRACTED_DELETE_CONFIRMATION_KEY)).toBe(true);
  });

  it('renders a reordered translation of the delete confirmation while preserving the bold name and special characters', async () => {
    const specialName = 'Prod <Metrics> & "Alerts"';
    const i18n = await withTranslation(
      EXTRACTED_DELETE_CONFIRMATION_KEY,
      'Cette action est irréversible. Confirmez-vous la suppression de <strong/> ?',
    );

    render(
      <DeleteActionModal
        dashboard={makeDashboard(specialName)}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );

    expect(screen.getByText(/Cette action est irréversible/)).toBeDefined();
    const nameEl = screen.getByText(specialName);
    expect(nameEl.tagName).toBe('STRONG');
  });

  it('interpolates the error message into the delete-failure toast, using a reordered translation', async () => {
    let thrown: unknown;
    deleteMutate.mockImplementation((_dashboard, { onError }) => {
      thrown = callOnErrorAndCaptureThrow(onError, new Error('network unavailable'));
    });
    const i18n = await withTranslation(
      'Could not delete dashboard. {{error}}',
      'Erreur ({{error}}) : suppression du tableau de bord impossible',
    );

    render(
      <DeleteActionModal
        dashboard={makeDashboard('My Dashboard')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(
      await screen.findByText(
        'Erreur (network unavailable) : suppression du tableau de bord impossible',
      ),
    ).toBeDefined();
    // DeleteActionModal's onError re-throws the original error after adding the toast alert.
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('network unavailable');
  });

  it('interpolates the dashboard display name into the delete-success toast, using a reordered translation', async () => {
    deleteMutate.mockImplementation((dashboard, { onSuccess }) => onSuccess(dashboard));
    const i18n = await withTranslation(
      'Dashboard {{name}} has been successfully deleted',
      '{{name}} : tableau de bord supprimé avec succès',
    );

    render(
      <DeleteActionModal
        dashboard={makeDashboard('Prod & Staging', 'prod-and-staging')}
        isOpen
        onClose={vi.fn()}
        handleModalClose={vi.fn()}
      />,
      { wrapper: makeWrapper(i18n) },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(
      await screen.findByText('Prod & Staging : tableau de bord supprimé avec succès'),
    ).toBeDefined();
  });
});
