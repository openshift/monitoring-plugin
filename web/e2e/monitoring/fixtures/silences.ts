import type { Page } from '@playwright/test';

import { test as base } from '@/e2e/fixtures/test';
import type { FixtureAlertName } from '@/e2e/monitoring/fixtures/alerts';

export { expect } from '@/e2e/fixtures/test';

const API = '/api/alertmanager/api/v2';

interface Silence {
  id: string;
  status: { state: 'active' | 'pending' | 'expired' };
}

export class Silences {
  private readonly alerts = new Set<FixtureAlertName>();

  constructor(private readonly page: Page) {}

  // Expires the alert's active silences after the test, so a failed test leaves none behind.
  track(alertname: FixtureAlertName): void {
    this.alerts.add(alertname);
  }

  async expire(id: string): Promise<void> {
    const response = await this.page.request.delete(`${API}/silence/${id}`, {
      headers: await this.csrfHeader(),
    });
    if (!response.ok()) {
      throw new Error(`Expiring silence ${id} failed: HTTP ${response.status()}`);
    }
  }

  async active(alertname: FixtureAlertName): Promise<string[]> {
    const response = await this.page.request.get(`${API}/silences`, {
      params: { filter: `alertname="${alertname}"` },
    });
    if (!response.ok()) {
      throw new Error(`Listing silences for ${alertname} failed: HTTP ${response.status()}`);
    }
    const silences = (await response.json()) as Silence[];
    return silences.filter((s) => s.status.state !== 'expired').map((s) => s.id);
  }

  async expireTracked(): Promise<void> {
    for (const alertname of this.alerts) {
      for (const id of await this.active(alertname)) {
        await this.expire(id);
      }
    }
  }

  // The bridge rejects state-changing requests without the CSRF cookie echoed in a header.
  private async csrfHeader(): Promise<Record<string, string>> {
    const cookies = await this.page.context().cookies();
    let token = cookies.find((c) => c.name === 'csrf-token')?.value;
    if (!token) {
      await this.page.request.get('/');
      token = (await this.page.context().cookies()).find((c) => c.name === 'csrf-token')?.value;
    }
    return token ? { 'X-CSRFToken': token } : {};
  }
}

export const test = base.extend<{ silences: Silences }>({
  silences: async ({ page }, use) => {
    const silences = new Silences(page);
    await use(silences);
    await silences.expireTracked();
  },
});
