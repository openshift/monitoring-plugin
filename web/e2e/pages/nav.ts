import type { Locator, Page } from '@playwright/test';

export class ConsoleNav {
  readonly title: Locator;
  readonly projectSelector: Locator;

  constructor(private readonly page: Page) {
    // First: some pages also render a level-1 heading in their empty state.
    this.title = page.getByRole('heading', { level: 1 }).first();
    this.projectSelector = page.getByRole('button', { name: /^Project:/ });
  }

  async open(section: string, item: string): Promise<void> {
    const nav = this.page.getByRole('list', { name: 'Main navigation' });
    const link = nav.getByRole('link', { name: item, exact: true });
    if (!(await link.isVisible())) {
      await nav.getByRole('button', { name: section, exact: true }).click();
    }
    await link.click();
  }

  async openTab(name: string): Promise<void> {
    await this.page.getByRole('tab', { name, exact: true }).click();
  }

  // The console remembers the selected project per user, across tests and runs.
  async selectAllProjects(): Promise<void> {
    if ((await this.projectSelector.textContent())?.includes('All Projects')) {
      return;
    }
    await this.projectSelector.click();
    await this.page.getByRole('menuitem', { name: 'All Projects', exact: true }).click();
  }

  async selectProject(name: string): Promise<void> {
    await this.projectSelector.click();
    await this.page.getByRole('searchbox', { name: 'Select project...' }).fill(name);
    await this.page.getByRole('menuitem', { name, exact: true }).click();
  }
}
