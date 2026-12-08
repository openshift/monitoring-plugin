import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { StackSummary } from '@/features/overview/components/summary/StackSummary';
import {
  buildCapability,
  buildConfig,
  buildOperator,
  statusIcon,
} from '@/features/overview/test-utils/fixtures';
import { summaryStat } from '@/features/overview/test-utils/selectors';
import {
  CapabilityStatus,
  ObservabilityCapability,
  RequirementStatus,
} from '@/features/overview/types/types';
import { DataTestIDs } from '@/shared/constants/data-test';

const notSetUpCapability = buildCapability({
  id: 'logging',
  title: 'Logging',
  status: CapabilityStatus.NotSetUp,
  requiredOperators: [buildOperator({ status: RequirementStatus.Missing, csv: undefined })],
  requiredConfigs: [buildConfig({ status: RequirementStatus.Missing })],
});

const lokiOperator = (status: RequirementStatus) =>
  buildOperator({
    id: 'loki-operator',
    title: 'Loki Operator',
    packageName: 'loki-operator',
    status,
  });

const mixedCapabilities = [buildCapability(), notSetUpCapability];

const mountSummary = (capabilities: ObservabilityCapability[], loaded = true) =>
  render(<StackSummary observabilityCapabilities={capabilities} loaded={loaded} />);

describe('StackSummary', () => {
  it('renders both indicators inline, without a section heading', async () => {
    await mountSummary(mixedCapabilities);
    await expect.element(page.getByTestId(DataTestIDs.OverviewPage.SummarySection)).toBeVisible();
    await expect.element(summaryStat('capabilities-enabled')).toBeVisible();
    await expect.element(summaryStat('operators-installed')).toBeVisible();
    await expect.element(page.getByRole('heading')).not.toBeInTheDocument();
  });

  it('shows a spinner and no cards until the capabilities have loaded', async () => {
    await mountSummary(mixedCapabilities, false);
    await expect.element(page.getByLabelText('Loading stack summary data')).toBeVisible();
    await expect.element(summaryStat('capabilities-enabled')).not.toBeInTheDocument();
    await expect.element(summaryStat('operators-installed')).not.toBeInTheDocument();
  });

  describe('capabilities enabled', () => {
    it('counts enabled capabilities without a total denominator', async () => {
      await mountSummary(mixedCapabilities);
      const card = summaryStat('capabilities-enabled');
      await expect.element(card).toBeVisible();
      await expect.element(card).toMatchTextContent('Capabilities enabled');
      await expect
        .element(card)
        .toMatchTextContent('0 in progress · 0 failed · 1 available to set up');
      await expect.element(card).not.toMatchTextContent('1/2');
    });

    it('counts failed capabilities separately from partial and installing ones', async () => {
      await mountSummary([
        buildCapability(),
        buildCapability({ id: 'a', status: CapabilityStatus.Partial }),
        buildCapability({ id: 'b', status: CapabilityStatus.Installing }),
        buildCapability({ id: 'c', status: CapabilityStatus.Failed }),
        notSetUpCapability,
      ]);
      const card = summaryStat('capabilities-enabled');
      await expect
        .element(card)
        .toMatchTextContent('2 in progress · 1 failed · 1 available to set up');
      await expect
        .element(card.element().querySelector<HTMLElement>(statusIcon('danger')))
        .toBeInTheDocument();
    });

    it('shows no status icon when nothing has failed', async () => {
      await mountSummary(mixedCapabilities);
      await expect
        .element(
          summaryStat('capabilities-enabled').element().querySelector<HTMLElement>('.pf-v6-c-icon'),
        )
        .not.toBeInTheDocument();
    });
  });

  describe('operator installations', () => {
    const card = () => summaryStat('operators-installed');
    const icon = (status: 'success' | 'danger' | 'info') =>
      card().element().querySelector<HTMLElement>(statusIcon(status));

    it('counts each installed operator once, even when shared across capabilities', async () => {
      await mountSummary(
        ['monitoring', 'logging', 'dashboards'].map((id) => buildCapability({ id })),
      );
      await expect.element(card()).toMatchTextContent('Operator installations');
      await expect.element(card()).toMatchTextContent('1 installed · 0 installing · 0 failed');
      await expect.element(icon('success')).toBeInTheDocument();
    });

    it('breaks down installed, installing and failed operators', async () => {
      const operator = (id: string, status: RequirementStatus) =>
        buildOperator({ id, title: id, packageName: id, status });
      await mountSummary([
        buildCapability({
          id: 'logging',
          status: CapabilityStatus.Failed,
          requiredOperators: [
            buildOperator(),
            operator('loki-operator', RequirementStatus.Success),
            operator('cluster-logging', RequirementStatus.Degraded),
            operator('tempo-product', RequirementStatus.Progressing),
          ],
        }),
      ]);
      await expect.element(card()).toMatchTextContent(/Operator installations\s*4/);
      await expect.element(card()).toMatchTextContent('2 installed · 1 installing · 1 failed');
      await expect.element(icon('danger')).toBeInTheDocument();
    });

    it('shows an info icon while an operator is installing', async () => {
      await mountSummary([
        buildCapability({
          id: 'logging',
          status: CapabilityStatus.Installing,
          requiredOperators: [buildOperator(), lokiOperator(RequirementStatus.Progressing)],
        }),
      ]);
      await expect.element(card()).toMatchTextContent('1 installed · 1 installing · 0 failed');
      await expect.element(icon('info')).toBeInTheDocument();
      await expect.element(icon('danger')).not.toBeInTheDocument();
    });

    it('leaves platform operators such as CMO out of the installation count', async () => {
      const cmo = (status: RequirementStatus) =>
        buildOperator({
          id: 'cluster-monitoring-operator',
          title: 'Cluster Monitoring Operator',
          groupVersionKind: {
            group: 'config.openshift.io',
            version: 'v1',
            kind: 'ClusterOperator',
          },
          packageName: undefined,
          csv: undefined,
          status,
        });
      await mountSummary([
        buildCapability({
          id: 'default-monitoring',
          requiredOperators: [cmo(RequirementStatus.Degraded)],
          requiredConfigs: [],
        }),
        notSetUpCapability,
      ]);
      await expect.element(card()).toMatchTextContent('No operators installed');
      await expect.element(icon('danger')).not.toBeInTheDocument();
    });

    it.each([
      { name: 'nothing is installed', capabilities: [notSetUpCapability] },
      { name: 'there are no capabilities', capabilities: [] },
    ])('shows a neutral empty state when $name', async ({ capabilities }) => {
      await mountSummary(capabilities);
      await expect.element(card()).toMatchTextContent('No operators installed');
      for (const status of ['success', 'danger', 'info'] as const) {
        await expect.element(icon(status)).not.toBeInTheDocument();
      }
    });
  });
});
