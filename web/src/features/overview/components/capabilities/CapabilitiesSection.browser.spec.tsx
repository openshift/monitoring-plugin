import { MemoryRouter } from 'react-router';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { CapabilitiesSection } from '@/features/overview/components/capabilities/CapabilitiesSection';
import { buildCapability, monitoringPlugin } from '@/features/overview/test-utils/fixtures';
import { capabilityCard } from '@/features/overview/test-utils/selectors';
import { DataTestIDs } from '@/shared/constants/data-test';

const capabilities = [
  buildCapability(),
  buildCapability({ id: 'logging', title: 'Logging' }),
  buildCapability({ id: 'dashboards', title: 'Dashboards' }),
];

const cards = () =>
  document.querySelectorAll(`[data-test^="${DataTestIDs.OverviewPage.CapabilityCard}-"]`);

describe('CapabilitiesSection', () => {
  it('renders one card per capability once loaded', async () => {
    await render(
      <MemoryRouter>
        <CapabilitiesSection
          capabilities={capabilities}
          loaded
          monitoringPlugin={monitoringPlugin}
        />
      </MemoryRouter>,
    );
    await expect
      .element(page.getByTestId(DataTestIDs.OverviewPage.CapabilitiesSection))
      .toBeVisible();
    await expect
      .element(page.getByRole('heading', { name: 'Capabilities', exact: true }))
      .toBeVisible();
    await expect.poll(() => cards().length).toBe(3);
    for (const id of ['monitoring', 'logging', 'dashboards']) {
      await expect.element(capabilityCard(id)).toBeVisible();
    }
  });

  it('shows a spinner and no cards while loading', async () => {
    await render(
      <MemoryRouter>
        <CapabilitiesSection
          capabilities={capabilities}
          loaded={false}
          monitoringPlugin={monitoringPlugin}
        />
      </MemoryRouter>,
    );
    await expect.element(page.getByTestId(DataTestIDs.OverviewPage.InstalledLoading)).toBeVisible();
    await expect.poll(() => cards().length).toBe(0);
  });
});

it('renders the heading with no cards when there are no capabilities', async () => {
  await render(
    <MemoryRouter>
      <CapabilitiesSection capabilities={[]} loaded monitoringPlugin={monitoringPlugin} />
    </MemoryRouter>,
  );
  await expect
    .element(page.getByRole('heading', { name: 'Capabilities', exact: true }))
    .toBeVisible();
  await expect.poll(() => cards().length).toBe(0);
});

describe('CapabilitiesSection search', () => {
  const searchable = [
    buildCapability({ id: 'logging', title: 'Logging', requiredLabels: ['COO', 'Loki'] }),
    buildCapability({
      id: 'dashboards',
      title: 'Dashboards',
      description: 'Create and manage custom Perses dashboards.',
      requiredLabels: ['COO', 'Perses'],
    }),
  ];

  const mountSearchable = () =>
    render(
      <MemoryRouter>
        <CapabilitiesSection capabilities={searchable} loaded monitoringPlugin={monitoringPlugin} />
      </MemoryRouter>,
    );

  const searchBox = () => page.getByRole('textbox', { name: 'Search capabilities' });

  it('renders a search input next to the heading', async () => {
    await mountSearchable();
    await expect.element(searchBox()).toBeVisible();
    await expect
      .element(page.getByTestId(DataTestIDs.OverviewPage.CapabilitiesSearch))
      .toBeVisible();
  });

  it('filters the visible cards as the user types', async () => {
    await mountSearchable();
    await searchBox().fill('loki');
    await expect.poll(() => cards().length).toBe(1);
    await expect.element(capabilityCard('logging')).toBeVisible();
    await expect.element(capabilityCard('dashboards')).not.toBeInTheDocument();
  });

  it('matches on the description', async () => {
    await mountSearchable();
    await searchBox().fill('custom perses');
    await expect.poll(() => cards().length).toBe(1);
    await expect.element(capabilityCard('dashboards')).toBeVisible();
  });

  it('shows an empty state with a working clear action when nothing matches', async () => {
    await mountSearchable();
    await searchBox().fill('grafana');
    await expect.poll(() => cards().length).toBe(0);
    await expect
      .element(page.getByTestId(DataTestIDs.OverviewPage.CapabilitiesNoResults))
      .toBeVisible();

    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect.poll(() => cards().length).toBe(2);
    await expect.element(searchBox()).toHaveValue('');
  });
});
