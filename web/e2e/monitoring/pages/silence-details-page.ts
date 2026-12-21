import type { Locator, Page } from '@playwright/test';

import { detailsField } from '@/e2e/pages/details';

export class SilenceDetailsPage {
  readonly heading: Locator;

  constructor(private readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 1 });
  }

  async goto(id: string): Promise<void> {
    await this.page.goto(`/monitoring/silences/${id}`);
  }

  field(term: string): Locator {
    return detailsField(this.page, term);
  }

  // An alert in the "Firing alerts" table.
  firingAlertLink(name: string): Locator {
    return this.page.getByRole('grid').getByRole('link', { name, exact: true });
  }

  async edit(): Promise<void> {
    await this.action('Edit silence');
  }

  async expire(): Promise<void> {
    await this.action('Expire silence');
    const confirm = this.page.getByTestId('expire-silence-button');
    await confirm.click();
    await confirm.waitFor({ state: 'hidden' });
  }

  private async action(name: string): Promise<void> {
    await this.page
      .getByRole('button')
      .filter({ hasText: /^Actions$/ })
      .click();
    await this.page.getByRole('menuitem', { name }).click();
  }
}
