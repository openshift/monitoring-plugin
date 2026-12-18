import type { Locator, Page } from '@playwright/test';

export class MetricsPage {
  readonly heading: Locator;
  readonly queryInputs: Locator;

  constructor(page: Page) {
    this.heading = page.getByRole('heading', { level: 1 }).first();
    // Code editors: check their text, not a value.
    this.queryInputs = page.getByRole('textbox', { name: /^Expression/ });
  }
}
