import { FIXTURE_NAMESPACE, FixtureAlert } from '@/e2e/monitoring/fixtures/alerts';
import { expect, test } from '@/e2e/monitoring/fixtures/silences';
import { AlertingPage } from '@/e2e/monitoring/pages/alerting-page';
import { ConsoleNav } from '@/e2e/pages/nav';

test.describe('Namespace scope', { tag: '@alerting' }, () => {
  test.afterEach(async ({ page }) => {
    const nav = new ConsoleNav(page);
    // The selection persists for the user, even if the test fails.
    if (await nav.projectSelector.isVisible()) {
      await nav.selectAllProjects();
      await expect(nav.projectSelector).toHaveText('Project: All Projects');
    }
  });

  test('selecting a project lists only its alerts', async ({ page }) => {
    const alerting = new AlertingPage(page);
    const nav = new ConsoleNav(page);

    await alerting.goto();
    await expect(alerting.ruleLinks.first()).toBeVisible();
    await nav.selectProject(FIXTURE_NAMESPACE);
    await expect(nav.projectSelector).toHaveText(`Project: ${FIXTURE_NAMESPACE}`);
    // Other tests silence fixture alerts, which the default Firing filter would hide.
    await alerting.clearFilters();

    await expect
      .poll(async () => (await alerting.ruleLinks.allTextContents()).sort())
      .toEqual(Object.values(FixtureAlert).sort());
  });
});
