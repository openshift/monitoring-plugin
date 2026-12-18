import { FixtureAlert } from '@/e2e/monitoring/fixtures/alerts';
import { expect, test } from '@/e2e/monitoring/fixtures/silences';
import { AlertDetailsPage } from '@/e2e/monitoring/pages/alert-details-page';
import { AlertingPage } from '@/e2e/monitoring/pages/alerting-page';
import { AlertingRuleDetailsPage } from '@/e2e/monitoring/pages/alerting-rule-details-page';
import { SilenceDetailsPage } from '@/e2e/monitoring/pages/silence-details-page';
import { SilenceFormPage } from '@/e2e/monitoring/pages/silence-form-page';
import { ConsoleNav } from '@/e2e/pages/nav';

test.describe('Silences', { tag: '@alerting' }, () => {
  // Silences change shared Alertmanager state, so these tests run one after another.
  test.describe.configure({ mode: 'default' });

  test('create, edit and expire a silence', async ({ page, silences }) => {
    // The details page updates on the alerting poll, not when the confirmation dialog closes.
    // TODO: Remove the timeout when the plugin refreshes the state immediately after expiration
    test.setTimeout(60_000);

    const alert = FixtureAlert.SilenceLifecycle;
    silences.track(alert);
    const alerting = new AlertingPage(page);
    const form = new SilenceFormPage(page);
    const details = new SilenceDetailsPage(page);
    const alertDetails = new AlertDetailsPage(page);
    const nav = new ConsoleNav(page);

    await test.step('create it from the alerts list', async () => {
      await alerting.goto(alert);
      await alerting.silenceAlert(alert);
      await expect(form.heading).toHaveText('Silence alert');
      await expect(await form.matcherValue('alertname')).toHaveValue(alert);
      await form.submit('Created by the e2e tests');

      await expect(details.heading).toHaveText(alert);
      await expect(details.field('State')).toHaveText(/Active/);
      await details.firingAlertLink(alert).click();
      await expect(alertDetails.heading).toHaveText(alert);
      await expect(alertDetails.field('State')).toHaveText(/Silenced/);
    });

    await test.step('edit it', async () => {
      await page.goBack();
      await expect(details.heading).toHaveText(alert);
      await details.edit();
      await expect(form.comment).toHaveValue('Created by the e2e tests');
      await form.submit('Edited by the e2e tests');

      await expect(details.heading).toHaveText(alert);
      await expect(details.field('Comment')).toHaveText('Edited by the e2e tests');
    });

    await test.step('expire it', async () => {
      await details.expire();
      // The details page updates on the alerting poll, not when the confirmation dialog closes.
      // TODO: Remove the timeout when the plugin refreshes the state immediately after expiration
      await expect(details.field('State')).toHaveText(/Expired/, { timeout: 30_000 });

      // The default filters show firing alerts only, so the alert is listed again.
      await nav.open('Observe', 'Alerting');
      await alerting.filterByName(alert);
      await expect(alerting.ruleRow(alert)).toContainText('Firing');
    });
  });

  test('silence an alert from its alerting rule page', async ({ page, silences }) => {
    const alert = FixtureAlert.SilenceFromRule;
    silences.track(alert);
    const alerting = new AlertingPage(page);
    const rule = new AlertingRuleDetailsPage(page);
    const form = new SilenceFormPage(page);
    const details = new SilenceDetailsPage(page);

    await alerting.goto(alert);
    await alerting.ruleLink(alert).click();
    await expect(rule.heading).toHaveText(alert);
    await rule.silenceFirstAlert();
    await expect(await form.matcherValue('alertname')).toHaveValue(alert);
    await form.submit('Silenced from the rule page by the e2e tests');

    await expect(details.heading).toHaveText(alert);
    await expect(details.field('State')).toHaveText(/Active/);
  });
});
