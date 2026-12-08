import type { K8sResourceKind, WatchK8sResult } from '@openshift-console/dynamic-plugin-sdk';
import { MemoryRouter } from 'react-router';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { OverviewPageContent } from '@/features/overview/components/pages/OverviewPageContent';
import { type ObservabilityCapabilitiesResult } from '@/features/overview/hooks/useObservabilityCapabilities';
import {
  buildCapability,
  buildEmptyObservabilityCapabilitiesResult,
} from '@/features/overview/test-utils/fixtures';
import { capabilityCard } from '@/features/overview/test-utils/selectors';
import { CapabilityStatus } from '@/features/overview/types/types';
import { DataTestIDs } from '@/shared/constants/data-test';

const mountContent = (
  csvResults: WatchK8sResult<K8sResourceKind[]> = [[], true, null],
  capabilitiesResult: ObservabilityCapabilitiesResult = buildEmptyObservabilityCapabilitiesResult(),
) =>
  render(
    <MemoryRouter>
      <OverviewPageContent csvResults={csvResults} capabilitiesResult={capabilitiesResult} />
    </MemoryRouter>,
  );

describe('OverviewPageContent', () => {
  it('renders the capabilities section once CSV watches resolve', async () => {
    await mountContent();
    await expect
      .element(page.getByTestId(DataTestIDs.OverviewPage.CapabilitiesSection))
      .toBeVisible();
    await expect
      .element(page.getByRole('heading', { name: 'Capabilities', exact: true }))
      .toBeVisible();
  });

  it('leaves the stack summary to the page header', async () => {
    await mountContent();
    await expect
      .element(page.getByTestId(DataTestIDs.OverviewPage.SummarySection))
      .not.toBeInTheDocument();
  });

  it('shows a loading indicator while capability watches are still pending', async () => {
    await mountContent([[], false, null], {
      ...buildEmptyObservabilityCapabilitiesResult(),
      loaded: false,
    });
    await expect.element(page.getByTestId(DataTestIDs.OverviewPage.InstalledLoading)).toBeVisible();
    await expect.element(capabilityCard('logging')).not.toBeInTheDocument();
  });

  it('renders a danger alert when the CSV watch fails', async () => {
    await mountContent([[], true, 'Forbidden']);
    await expect
      .element(
        page.getByRole('heading', {
          name: 'Danger alert: Unable to determine services installation status',
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByText('Forbidden', { exact: true })).toBeVisible();
  });

  it('offers Install links for each missing operator', async () => {
    await mountContent();
    const card = capabilityCard('logging');
    await card.getByRole('button', { name: 'Show requirements' }).click();
    for (const name of [
      'Cluster Observability Operator',
      'Loki Operator',
      'Red Hat OpenShift Logging',
    ]) {
      const row = page.elementLocator(
        card.getByText(name, { exact: true }).element().closest('li'),
      );
      await expect
        .element(row.getByRole('link', { name: 'Install', exact: true }))
        .toBeInTheDocument();
    }
  });

  describe('ordering', () => {
    const cardIds = (sectionId: string) =>
      Array.from(
        document.querySelectorAll(
          `[data-test="${sectionId}"] [data-test^="${DataTestIDs.OverviewPage.CapabilityCard}-"]`,
        ),
      ).map((card) =>
        card.getAttribute('data-test')?.replace(`${DataTestIDs.OverviewPage.CapabilityCard}-`, ''),
      );

    const mountUnsorted = () =>
      mountContent(undefined, {
        ...buildEmptyObservabilityCapabilitiesResult(),
        observabilityCapabilities: [
          buildCapability({ id: 'monitoring', title: 'Monitoring' }),
          buildCapability({ id: 'logging', title: 'Logging', status: CapabilityStatus.NotSetUp }),
          buildCapability({ id: 'dashboards', title: 'Dashboards' }),
          buildCapability({
            id: 'tracing',
            title: 'Distributed tracing',
            status: CapabilityStatus.Installing,
          }),
        ],
      });

    it('sorts capabilities by name, regardless of status', async () => {
      await mountUnsorted();
      await expect
        .poll(() => cardIds(DataTestIDs.OverviewPage.CapabilitiesSection))
        .toEqual(['dashboards', 'tracing', 'logging', 'monitoring']);
    });
  });
});
