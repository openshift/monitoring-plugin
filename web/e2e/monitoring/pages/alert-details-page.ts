import type { Locator, Page } from '@playwright/test';

import { detailsField } from '@/e2e/pages/details';

export class AlertDetailsPage {
  readonly heading: Locator;
  readonly ruleLink: Locator;
  readonly inspectLink: Locator;

  constructor(private readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 1 });
    this.ruleLink = page.getByTestId('alerting-rule-resource-link');
    this.inspectLink = page.getByRole('link', { name: 'Inspect' });
  }

  field(term: string): Locator {
    return detailsField(this.page, term);
  }

  async silence(): Promise<void> {
    await this.page.getByRole('button', { name: 'Silence alert' }).click();
  }
}
