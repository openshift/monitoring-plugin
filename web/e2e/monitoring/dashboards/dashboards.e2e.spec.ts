import { expect, test } from '@/e2e/fixtures/test';
import { chartIn, DashboardsPage } from '@/e2e/monitoring/pages/dashboards-page';
import { MetricsPage } from '@/e2e/monitoring/pages/metrics-page';
import { ConsoleNav } from '@/e2e/pages/nav';

// Shipped with every OpenShift cluster, hosted control planes included, so no fixture is needed.
const DASHBOARD = 'Kubernetes / Compute Resources / Cluster';
const PANEL = 'CPU Usage';

test.describe('Dashboards', { tag: '@dashboards' }, () => {
  test('a dashboard panel shows cluster data and opens its query in Metrics', async ({ page }) => {
    const dashboards = new DashboardsPage(page);
    const metrics = new MetricsPage(page);
    const nav = new ConsoleNav(page);

    await dashboards.goto();
    // A project lists only its own dashboards.
    await expect(nav.projectSelector).toBeVisible();
    await nav.selectAllProjects();
    await dashboards.select(DASHBOARD);
    const panel = dashboards.panel(PANEL);
    // Panels only query once they are scrolled into view.
    await panel.scrollIntoViewIfNeeded();
    const panelGraph = chartIn(panel);
    await expect(panelGraph.chart).toBeVisible();
    await expect(panelGraph.noData).toBeHidden();

    const inspect = panel.getByRole('link', { name: 'Inspect' });
    const href = await inspect.getAttribute('href');
    const query = new URL(href ?? '', 'http://console').searchParams.get('query0');
    expect(query, 'the Inspect link carries the panel query').toBeTruthy();
    await inspect.click();

    await expect(metrics.heading).toHaveText('Metrics');
    await expect(metrics.queryInputs.first()).toHaveText(query ?? '');
    const metricsGraph = chartIn(page.getByTestId('metric-graph'));
    await expect(metricsGraph.chart).toBeVisible();
    await expect(metricsGraph.noData).toBeHidden();
  });
});
