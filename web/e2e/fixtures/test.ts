import { test as base } from '@playwright/test';

export { expect } from '@playwright/test';

export const test = base.extend({
  page: async ({ page }, use) => {
    // The console may open its guided tour on any page load.
    await page.addLocatorHandler(page.getByTestId('guided-tour-modal'), async (modal) => {
      await modal.getByRole('button', { name: 'Skip tour' }).click();
    });
    await use(page);
  },
});
