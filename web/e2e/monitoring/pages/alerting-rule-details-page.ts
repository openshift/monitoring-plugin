import type { Locator, Page } from '@playwright/test';

export class AlertingRuleDetailsPage {
  readonly heading: Locator;
  readonly expression: Locator;
  readonly alertLinks: Locator;

  constructor(private readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 1 });
    this.expression = page.getByTestId('expression');
    this.alertLinks = page.getByRole('grid').getByRole('link');
  }

  async silenceFirstAlert(): Promise<void> {
    await this.page.getByRole('grid').getByTestId('kebab-dropdown-button').first().click();
    await this.page.getByRole('menuitem', { name: 'Silence alert' }).click();
  }
}
