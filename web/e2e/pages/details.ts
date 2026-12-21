import type { Locator, Page } from '@playwright/test';

// The definition next to a term of a details list, such as "State" or "Comment".
export const detailsField = (page: Page, term: string): Locator =>
  page
    .getByRole('term')
    .filter({ hasText: new RegExp(`^${term}$`) })
    .locator('xpath=following-sibling::*[1]');
