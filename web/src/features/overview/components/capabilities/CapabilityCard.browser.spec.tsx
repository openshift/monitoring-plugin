import { useActiveNamespace } from '@openshift-console/dynamic-plugin-sdk';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';

import { CapabilityCard } from '@/features/overview/components/capabilities/CapabilityCard';
import {
  buildCapability,
  buildConfig,
  buildOperator,
  cooCSV,
  monitoringPlugin,
  statusIcon,
} from '@/features/overview/test-utils/fixtures';
import { capabilityCard } from '@/features/overview/test-utils/selectors';
import {
  CapabilityStatus,
  ObservabilityCapability,
  RequiredConfigType,
  RequirementStatus,
} from '@/features/overview/types/types';
import { ALL_NAMESPACES_KEY } from '@/shared/utils/utils';

const showRequirements = () => page.getByRole('button', { name: 'Show requirements', exact: true });

const mountCard = async (
  capability: ObservabilityCapability,
  plugin: typeof monitoringPlugin | undefined,
  { expanded = true }: { expanded?: boolean } = {},
) => {
  const screen = await render(
    <MemoryRouter>
      <CapabilityCard capability={capability} monitoringPlugin={plugin} />
    </MemoryRouter>,
  );
  if (
    expanded &&
    (capability.requiredOperators.length > 0 || capability.requiredConfigs.length > 0)
  ) {
    await showRequirements().click();
  }
  return screen;
};

const link = (name: string) => page.getByRole('link', { name, exact: true });
const disabledConfigure = () => page.getByRole('button', { name: 'Configure', exact: true });

const expectDisabledConfigure = async (tooltip: string) => {
  await expect.element(link('Configure')).not.toBeInTheDocument();
  await expect.element(disabledConfigure()).toHaveAttribute('aria-disabled', 'true');
  await disabledConfigure().hover();
  await expect.element(page.getByRole('tooltip')).toHaveTextContent(tooltip);
};
const icon = (status: Parameters<typeof statusIcon>[0]) =>
  capabilityCard('monitoring').element().querySelector<HTMLElement>(statusIcon(status));

describe('CapabilityCard', () => {
  it('renders the title, description, and required labels', async () => {
    await mountCard(buildCapability(), monitoringPlugin);
    await expect.element(capabilityCard('monitoring')).toBeVisible();
    await expect.element(page.getByText('Monitoring', { exact: true })).toBeVisible();
    await expect
      .element(page.getByText('Collect metrics and manage alerting across cluster workloads.'))
      .toBeVisible();
    await expect
      .element(document.querySelector<HTMLElement>('.pf-v6-c-card__subtitle'))
      .toHaveTextContent('COO · MonitoringStack');
  });

  it('does not render a subtitle when there are no required labels', async () => {
    await mountCard(buildCapability({ requiredLabels: [] }), monitoringPlugin);
    await expect
      .element(document.querySelector<HTMLElement>('.pf-v6-c-card__subtitle'))
      .not.toBeInTheDocument();
  });

  it('links to the learn more documentation', async () => {
    await mountCard(buildCapability(), monitoringPlugin);
    await expect
      .element(link('Learn more'))
      .toHaveAttribute('href', 'https://docs.redhat.com/monitoring-ui-plugin');
    await expect.element(link('Learn more')).toHaveAttribute('target', '_blank');
  });

  describe('requirements section', () => {
    it('starts collapsed, hiding operators and configurations', async () => {
      await mountCard(buildCapability(), monitoringPlugin, { expanded: false });
      await expect.element(showRequirements()).toHaveAttribute('aria-expanded', 'false');
      await expect
        .element(page.getByRole('heading', { name: 'Required operators' }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole('heading', { name: 'Configurations' }))
        .not.toBeInTheDocument();
    });

    it('keeps the description and Learn more link visible while collapsed', async () => {
      await mountCard(buildCapability(), monitoringPlugin, { expanded: false });
      await expect
        .element(page.getByText('Collect metrics and manage alerting across cluster workloads.'))
        .toBeVisible();
      await expect.element(link('Learn more')).toBeVisible();
    });

    it('reveals operators and configurations when expanded, and hides them again', async () => {
      await mountCard(buildCapability(), monitoringPlugin, { expanded: false });
      await showRequirements().click();
      await expect.element(page.getByRole('heading', { name: 'Required operators' })).toBeVisible();
      await expect.element(page.getByRole('heading', { name: 'Configurations' })).toBeVisible();

      await page.getByRole('button', { name: 'Hide requirements', exact: true }).click();
      await expect
        .element(page.getByRole('heading', { name: 'Required operators' }))
        .not.toBeInTheDocument();
    });

    it('omits the toggle when there are no requirements', async () => {
      await mountCard(
        buildCapability({ requiredOperators: [], requiredConfigs: [] }),
        monitoringPlugin,
        { expanded: false },
      );
      await expect.element(showRequirements()).not.toBeInTheDocument();
    });
  });

  describe('status label', () => {
    it.each([
      { status: CapabilityStatus.Ready, label: 'Ready' },
      { status: CapabilityStatus.Partial, label: 'Partial setup' },
      { status: CapabilityStatus.Installing, label: 'Installing' },
      { status: CapabilityStatus.Failed, label: 'Failed' },
      { status: CapabilityStatus.NotSetUp, label: 'Not set up' },
    ])('shows $label for $status capabilities', async ({ status, label }) => {
      await mountCard(buildCapability({ status }), monitoringPlugin);
      await expect.element(page.getByText(label, { exact: true })).toBeVisible();
    });
  });

  describe('required operators', () => {
    it('omits the section when the capability declares no operators', async () => {
      await mountCard(buildCapability({ requiredOperators: [] }), monitoringPlugin);
      await expect
        .element(page.getByText('Required operators', { exact: true }))
        .not.toBeInTheDocument();
    });

    it('hides the action link for an operator that is already running', async () => {
      await mountCard(buildCapability(), monitoringPlugin);
      await expect.element(page.getByText('Required operators', { exact: true })).toBeVisible();
      await expect
        .element(page.getByText('Cluster Observability Operator', { exact: true }))
        .toBeVisible();
      await expect.element(link('Install')).not.toBeInTheDocument();
      await expect.element(link('Details')).not.toBeInTheDocument();
    });

    it('offers an Install link that preselects the Red Hat catalog item', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.NotSetUp,
          requiredOperators: [buildOperator({ status: RequirementStatus.Missing, csv: undefined })],
        }),
        monitoringPlugin,
      );
      await expect
        .element(link('Install'))
        .toHaveAttribute(
          'href',
          '/catalog/all-namespaces?keyword=cluster+observability+operator' +
            '&selectedId=cluster-observability-operator-redhat-operators-openshift-marketplace',
        );
    });

    it.each([RequirementStatus.Degraded, RequirementStatus.Progressing])(
      'offers a Details link to the CSV when the operator status is %s',
      async (operatorStatus) => {
        await mountCard(
          buildCapability({
            status: CapabilityStatus.Failed,
            requiredOperators: [buildOperator({ status: operatorStatus })],
          }),
          monitoringPlugin,
        );
        await expect
          .element(link('Details'))
          .toHaveAttribute(
            'href',
            '/k8s/ns/openshift-cluster-observability-operator/' +
              'operators.coreos.com~v1alpha1~ClusterServiceVersion/cluster-observability-operator.v1.2.0',
          );
      },
    );

    it('offers an Installing link to the Subscription when the operator is not yet installed', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.Installing,
          requiredOperators: [
            buildOperator(),
            buildOperator({
              id: 'loki-operator',
              title: 'Loki Operator',
              keywords: 'loki operator',
              status: RequirementStatus.Progressing,
              csv: undefined,
              subscription: {
                metadata: { name: 'loki-operator', namespace: 'openshift-operators' },
                spec: { startingCSV: 'loki-operator.v3.2.1' },
              },
            }),
          ],
        }),
        monitoringPlugin,
      );
      const row = page.elementLocator(
        page.getByText('Loki Operator', { exact: true }).element().closest('li'),
      );
      await expect
        .element(row.getByRole('link', { name: 'Installing', exact: true }))
        .toHaveAttribute(
          'href',
          '/k8s/ns/openshift-operators/operators.coreos.com~v1alpha1~Subscription/loki-operator',
        );
    });
  });

  describe('platform operators', () => {
    const cmo = (overrides: Parameters<typeof buildOperator>[0] = {}) =>
      buildOperator({
        id: 'cluster-monitoring-operator',
        title: 'Cluster Monitoring Operator',
        groupVersionKind: { group: 'config.openshift.io', version: 'v1', kind: 'ClusterOperator' },
        keywords: undefined,
        packageName: undefined,
        catalogSource: undefined,
        catalogSourceNamespace: undefined,
        csv: undefined,
        clusterOperator: { metadata: { name: 'monitoring' } },
        ...overrides,
      });

    it('links a degraded platform operator to its ClusterOperator details', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.Failed,
          requiredOperators: [cmo({ status: RequirementStatus.Degraded })],
          requiredConfigs: [],
        }),
        undefined,
      );
      await expect
        .element(link('Details'))
        .toHaveAttribute('href', '/k8s/cluster/config.openshift.io~v1~ClusterOperator/monitoring');
      await expect.element(link('Install')).not.toBeInTheDocument();
    });

    it('never offers an Install link for a missing platform operator', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.NotSetUp,
          requiredOperators: [
            cmo({ status: RequirementStatus.Missing, clusterOperator: undefined }),
          ],
          requiredConfigs: [],
        }),
        undefined,
      );
      await expect.element(page.getByText('Cluster Monitoring Operator')).toBeVisible();
      await expect.element(link('Install')).not.toBeInTheDocument();
      await expect.element(link('Details')).not.toBeInTheDocument();
    });
  });

  describe('required configurations', () => {
    it('omits the section when the capability declares no configs', async () => {
      await mountCard(buildCapability({ requiredConfigs: [] }), monitoringPlugin);
      await expect
        .element(page.getByText('Configurations', { exact: true }))
        .not.toBeInTheDocument();
    });

    it('hides the action link for a config that is already present', async () => {
      await mountCard(buildCapability(), monitoringPlugin);
      await expect.element(page.getByText('Configurations', { exact: true })).toBeVisible();
      await expect.element(page.getByText('COO MonitoringStack CR', { exact: true })).toBeVisible();
      await expect.element(link('Configure')).not.toBeInTheDocument();
    });

    it('offers a Configure link for a missing custom resource', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.Partial,
          requiredConfigs: [buildConfig({ status: RequirementStatus.Missing })],
        }),
        monitoringPlugin,
      );
      await expect
        .element(link('Configure'))
        .toHaveAttribute('href', '/k8s/ns/default/monitoring.rhobs~v1alpha1~MonitoringStack/~new');
    });

    it('disables the Configure link until the owning operator is installed', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.NotSetUp,
          requiredOperators: [buildOperator({ status: RequirementStatus.Missing, csv: undefined })],
          requiredConfigs: [
            buildConfig({ status: RequirementStatus.Missing, isRequiredOperatorInstalled: false }),
          ],
        }),
        monitoringPlugin,
      );
      await expectDisabledConfigure('Install the Cluster Observability Operator first.');
    });

    it('waits for an installing operator before enabling Configure', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.Installing,
          requiredOperators: [buildOperator({ status: RequirementStatus.Progressing })],
          requiredConfigs: [buildConfig({ status: RequirementStatus.Missing })],
        }),
        monitoringPlugin,
      );
      await expectDisabledConfigure(
        'Waiting for the Cluster Observability Operator to finish installing.',
      );
    });

    it('explains that a failed operator blocks Configure', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.Failed,
          requiredOperators: [buildOperator({ status: RequirementStatus.Degraded })],
          requiredConfigs: [buildConfig({ status: RequirementStatus.Missing })],
        }),
        monitoringPlugin,
      );
      await expectDisabledConfigure('The Cluster Observability Operator failed to install.');
    });

    describe('namespace of a custom resource without a catalog default', () => {
      const noDefaultNamespace = () =>
        buildCapability({
          status: CapabilityStatus.Partial,
          requiredConfigs: [
            buildConfig({ status: RequirementStatus.Missing, createNamespace: undefined }),
          ],
        });

      afterEach(() => {
        vi.mocked(useActiveNamespace).mockReturnValue([ALL_NAMESPACES_KEY, () => undefined]);
      });

      it('creates it in the project selected in the console', async () => {
        vi.mocked(useActiveNamespace).mockReturnValue(['my-project', () => undefined]);
        await mountCard(noDefaultNamespace(), monitoringPlugin);
        await expect
          .element(link('Configure'))
          .toHaveAttribute(
            'href',
            '/k8s/ns/my-project/monitoring.rhobs~v1alpha1~MonitoringStack/~new',
          );
      });

      it('lets the user pick a project when the console is set to all projects', async () => {
        await mountCard(noDefaultNamespace(), monitoringPlugin);
        await expect
          .element(link('Configure'))
          .toHaveAttribute('href', '/k8s/all-namespaces/monitoring.rhobs~v1alpha1~MonitoringStack');
      });
    });

    it('falls back to a generic tooltip when the owning operator is not listed', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.NotSetUp,
          requiredOperators: [],
          requiredConfigs: [
            buildConfig({ status: RequirementStatus.Missing, isRequiredOperatorInstalled: false }),
          ],
        }),
        monitoringPlugin,
      );
      await expectDisabledConfigure('Install the required operator first.');
    });

    it('does not offer a Configure action for a config that is already present', async () => {
      await mountCard(buildCapability(), monitoringPlugin);
      await expect.element(disabledConfigure()).not.toBeInTheDocument();
    });

    it('does not show a warning icon on a missing config', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.Partial,
          requiredConfigs: [buildConfig({ status: RequirementStatus.Missing })],
        }),
        monitoringPlugin,
      );
      await expect.element(icon('warning')).not.toBeInTheDocument();
    });

    const missingUiPlugin = buildConfig({
      id: 'logging',
      title: 'COO Logging UI Plugin CR',
      type: RequiredConfigType.UiPlugin,
      pluginName: 'Logging',
      status: RequirementStatus.Missing,
    });

    it('offers a Configure link for a missing UI plugin when COO is installed', async () => {
      await mountCard(
        buildCapability({ status: CapabilityStatus.Partial, requiredConfigs: [missingUiPlugin] }),
        monitoringPlugin,
      );
      await expect
        .element(link('Configure'))
        .toHaveAttribute(
          'href',
          `/k8s/ns/${cooCSV.metadata.namespace}/` +
            'operators.coreos.com~v1alpha1~ClusterServiceVersion/' +
            `${cooCSV.metadata.name}/observability.openshift.io~v1alpha1~UIPlugin/~new`,
        );
    });

    it('disables the Configure link for a UI plugin when COO is not among the required operators', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.Partial,
          requiredOperators: [
            buildOperator({ id: 'loki-operator', title: 'Loki Operator', csv: undefined }),
          ],
          requiredConfigs: [missingUiPlugin],
        }),
        monitoringPlugin,
      );
      await expectDisabledConfigure('Install the required operator first.');
    });

    const missingFeature = buildConfig({
      id: 'perses-dashboards',
      title: 'COO Monitoring UI Plugin CR (Perses feature)',
      type: RequiredConfigType.MonitoringFeature,
      featureName: 'perses',
      status: RequirementStatus.Missing,
    });

    it('offers a Configure link for a missing monitoring feature when the monitoring UIPlugin is present', async () => {
      await mountCard(
        buildCapability({ status: CapabilityStatus.Partial, requiredConfigs: [missingFeature] }),
        monitoringPlugin,
      );
      await expect
        .element(link('Configure'))
        .toHaveAttribute(
          'href',
          '/k8s/cluster/observability.openshift.io~v1alpha1~UIPlugin/monitoring/yaml',
        );
    });

    it('links to create the monitoring UIPlugin when it is absent', async () => {
      await mountCard(
        buildCapability({ status: CapabilityStatus.Partial, requiredConfigs: [missingFeature] }),
        undefined,
      );
      await expect
        .element(link('Configure'))
        .toHaveAttribute(
          'href',
          '/k8s/ns/openshift-cluster-observability-operator/' +
            'operators.coreos.com~v1alpha1~ClusterServiceVersion/' +
            'cluster-observability-operator.v1.2.0/observability.openshift.io~v1alpha1~UIPlugin/~new',
        );
    });

    it('disables the Configure link for a missing monitoring feature when COO is not installed', async () => {
      await mountCard(
        buildCapability({
          status: CapabilityStatus.NotSetUp,
          requiredOperators: [buildOperator({ status: RequirementStatus.Missing, csv: undefined })],
          requiredConfigs: [missingFeature],
        }),
        undefined,
      );
      await expectDisabledConfigure('Install the Cluster Observability Operator first.');
    });
  });
});
