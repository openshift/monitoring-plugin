import type { Locator, Page } from '@playwright/test';

export class DashboardsPage {
  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto('/monitoring/dashboards');
  }

  async select(title: string): Promise<void> {
    const input = this.page.getByTestId('dashboard-dropdown').getByRole('combobox');
    // Clicking opens the menu; typing alone doesn't when the title is already selected.
    await input.click();
    await input.fill(title);
    // Options also show the dashboard's tags after the title.
    const name = new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    await this.page.getByRole('option', { name }).click();
  }

  // Mirrors the card's data-test, which is built from the panel title.
  panel(title: string): Locator {
    return this.page.getByTestId(`${title.toLowerCase().replace(/\s+/g, '-')}-chart`);
  }
}

// A rendered chart, or the "No datapoints found" message in its place.
export const chartIn = (container: Locator) => ({
  chart: container.getByRole('img').first(),
  noData: container.getByTestId('datapoints-msg'),
});
