import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Map as ImmutableMap } from 'immutable';
import { I18nextProvider } from 'react-i18next';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { render } from 'vitest-browser-react';

import Korrel8rPanel from '@/features/troubleshooting/components/Korrel8rPanel';
import { defaultSearch } from '@/features/troubleshooting/store/actions';
import { createTestI18n } from '@/shared/test-utils/create-test-i18n';

vi.mock('@/features/troubleshooting/korrel8r/korrel8r-client', () => ({
  useKorrel8rGraph: () => ({ isError: true, error: new DOMException('', 'TimeoutError') }),
}));
vi.mock('@/features/troubleshooting/hooks/useLocationQuery', () => ({
  useLocationQuery: () => ({}),
}));
vi.mock('@/features/troubleshooting/hooks/usePluginAvailable', () => ({
  usePluginAvailable: () => [false, false],
}));
vi.mock('@/shared/hooks/useFeatures', () => ({
  useFeatures: () => ({ features: { 'monitoring-console-plugin': {} } }),
}));

it('shows a timeout in the console language instead of the transport error', async () => {
  const i18n = await createTestI18n();
  i18n.addResource(
    'fr',
    process.env.I18N_NAMESPACE,
    'Query timed out',
    'Délai de la requête dépassé',
  );
  await i18n.changeLanguage('fr');
  const store = createStore(() => ({ plugins: { tp: ImmutableMap({ search: defaultSearch }) } }));
  const panel = await render(
    <I18nextProvider i18n={i18n}>
      <Provider store={store}>
        <QueryClientProvider client={new QueryClient()}>
          <Korrel8rPanel />
        </QueryClientProvider>
      </Provider>
    </I18nextProvider>,
  );
  await expect.element(panel.getByText('Délai de la requête dépassé')).toBeVisible();
});
