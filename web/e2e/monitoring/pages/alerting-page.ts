import { expect, type Locator, type Page } from '@playwright/test';

const exactly = (text: string) => new RegExp(`^${text}$`);

export class AlertingPage {
  constructor(private readonly page: Page) {}

  // `name` filters the alerts list by alert name and drops the default state and source filters.
  async goto(name?: string): Promise<void> {
    await this.page.goto(
      name ? `/monitoring/alerts?name=${encodeURIComponent(name)}` : '/monitoring/alerts',
    );
  }

  // Narrows the list, keeping the default state and source filters.
  async filterByName(name: string): Promise<void> {
    const filter = this.page.getByRole('textbox', { name: 'Alert Name filter' });
    await filter.fill(name);
    await filter.press('Enter');
  }

  async clearFilters(): Promise<void> {
    await this.page.getByRole('button', { name: 'Clear all filters' }).click();
  }

  get ruleLinks(): Locator {
    return this.page.getByTestId('alerting-rule-resource-link');
  }

  ruleLink(name: string): Locator {
    return this.page.getByTestId('alerting-rule-resource-link').filter({ hasText: exactly(name) });
  }

  // The aggregated row of an alerting rule, including its expanded alerts.
  ruleRow(name: string): Locator {
    return this.page.getByRole('rowgroup').filter({ has: this.ruleLink(name) });
  }

  alertLink(name: string): Locator {
    return this.page.getByTestId('alert-resource-link').filter({ hasText: exactly(name) });
  }

  async expand(name: string): Promise<void> {
    const toggle = this.ruleRow(name).getByRole('button', { name: 'Details' });
    // An auto-waiting assertion, unlike getAttribute, lets the guided-tour handler run first.
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
    }
  }

  async openAlert(name: string): Promise<void> {
    await this.expand(name);
    await this.alertLink(name).click();
  }

  async silenceAlert(name: string): Promise<void> {
    await this.expand(name);
    const row = this.page.getByRole('row').filter({ has: this.alertLink(name) });
    await row.getByTestId('kebab-dropdown-button').click();
    await this.page.getByRole('menuitem', { name: 'Silence alert' }).click();
  }
}
