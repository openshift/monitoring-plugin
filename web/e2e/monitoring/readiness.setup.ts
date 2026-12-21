import { expect, test as setup } from '@playwright/test';

import { FIXTURE_NAMESPACE, FixtureAlert } from '@/e2e/monitoring/fixtures/alerts';

interface RulesResponse {
  data: {
    groups: {
      rules: { alerts?: { state: string; labels: Record<string, string> }[] }[];
    }[];
  };
}

setup('monitoring fixture alerts are firing', async ({ page }) => {
  const response = await page.request.get('/api/prometheus/api/v1/rules');
  expect(response.ok(), `GET /api/prometheus/api/v1/rules: HTTP ${response.status()}`).toBe(true);

  const { data } = (await response.json()) as RulesResponse;
  const firing = new Set(
    data.groups
      .flatMap((group) => group.rules)
      .flatMap((rule) => rule.alerts ?? [])
      .filter((alert) => alert.state === 'firing' && alert.labels.namespace === FIXTURE_NAMESPACE)
      .map((alert) => alert.labels.alertname),
  );
  const missing = Object.values(FixtureAlert).filter((name) => !firing.has(name));
  expect(
    missing,
    'Monitoring fixture alerts are not firing. Run: make e2e-setup E2E_SUITES=monitoring',
  ).toEqual([]);
});
