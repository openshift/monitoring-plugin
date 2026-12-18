import { FixtureAlert } from '@/e2e/monitoring/fixtures/alerts';
import { expect, test } from '@/e2e/monitoring/fixtures/silences';
import { AlertDetailsPage } from '@/e2e/monitoring/pages/alert-details-page';
import { AlertingPage } from '@/e2e/monitoring/pages/alerting-page';
import { AlertingRuleDetailsPage } from '@/e2e/monitoring/pages/alerting-rule-details-page';
import { MetricsPage } from '@/e2e/monitoring/pages/metrics-page';

test.describe('Alert to Metrics', { tag: '@alerting' }, () => {
  test('inspect an alert expression in the Metrics page', async ({ page }) => {
    const alert = FixtureAlert.AlertToMetrics;
    const alerting = new AlertingPage(page);
    const alertDetails = new AlertDetailsPage(page);
    const rule = new AlertingRuleDetailsPage(page);
    const metrics = new MetricsPage(page);

    await alerting.goto(alert);
    await alerting.openAlert(alert);
    await expect(alertDetails.heading).toHaveText(alert);

    await alertDetails.ruleLink.click();
    await expect(rule.heading).toHaveText(alert);
    await expect(rule.expression).toContainText('vector(1)');

    // Each fixture rule has one alert; its link shows the alert's description.
    await rule.alertLinks.first().click();
    await expect(alertDetails.heading).toHaveText(alert);
    await alertDetails.inspectLink.click();

    await expect(metrics.heading).toHaveText('Metrics');
    await expect(metrics.queryInputs.first()).toHaveText('vector(1)');
  });
});
