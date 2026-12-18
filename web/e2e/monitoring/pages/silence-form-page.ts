import type { Locator, Page } from '@playwright/test';

export class SilenceFormPage {
  readonly heading: Locator;
  readonly comment: Locator;
  private readonly labelNames: Locator;
  private readonly labelValues: Locator;

  constructor(private readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 1 });
    this.comment = page.getByRole('textbox', { name: 'Comment' });
    this.labelNames = page.getByRole('textbox', { name: 'Label name' });
    this.labelValues = page.getByRole('textbox', { name: 'Label value' });
  }

  // Matchers render as name/value input pairs in the same order.
  async matcherValue(label: string): Promise<Locator> {
    await this.labelNames.first().waitFor();
    const names = await this.labelNames.evaluateAll((inputs) =>
      inputs.map((input) => (input as HTMLInputElement).value),
    );
    const index = names.indexOf(label);
    if (index < 0) {
      throw new Error(`The silence form has no matcher for "${label}" (has: ${names.join(', ')})`);
    }
    return this.labelValues.nth(index);
  }

  async submit(comment: string): Promise<void> {
    await this.comment.fill(comment);
    await this.page.getByRole('button', { name: 'Silence', exact: true }).click();
  }
}
