import { expect, test } from '@/e2e/monitoring/fixtures/silences';
import { MetricsPage } from '@/e2e/monitoring/pages/metrics-page';
import { ConsoleNav } from '@/e2e/pages/nav';

test.describe('Console navigation', { tag: '@navigation' }, () => {
  test('the Observe menu reaches every monitoring page', async ({ page }) => {
    const nav = new ConsoleNav(page);
    await page.goto('/dashboards');

    for (const [item, title] of [
      ['Alerting', 'Alerting'],
      ['Metrics', 'Metrics'],
      ['Dashboards', 'Dashboards'],
      ['Targets', 'Metrics targets'],
    ]) {
      await nav.open('Observe', item);
      await expect(nav.title).toHaveText(title);
    }

    await nav.open('Observe', 'Alerting');
    await nav.openTab('Silences');
    await expect(page.getByRole('tab', { name: 'Silences' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('link', { name: 'Create silence' })).toBeVisible();
  });

  test('the Overview status card links to Alerting', async ({ page }) => {
    const nav = new ConsoleNav(page);
    await page.goto('/dashboards');
    await page.getByRole('link', { name: 'View alerts' }).click();
    await expect(nav.title).toHaveText('Alerting');
  });

  test('the Overview CPU utilization links to Metrics', async ({ page }) => {
    const nav = new ConsoleNav(page);
    const metrics = new MetricsPage(page);
    await page.goto('/dashboards');
    await page.getByRole('link', { name: 'View CPU metrics in query browser' }).click();
    await expect(metrics.heading).toHaveText('Metrics');
    await expect(nav.projectSelector).toBeVisible();
  });
});
