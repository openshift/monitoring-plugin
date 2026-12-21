import { expect, test as setup } from '@playwright/test';

import { authFile, getUser } from '@/e2e/fixtures/users';

setup('log in', async ({ page }) => {
  await page.goto('/');
  const authDisabled = await page.evaluate(
    () => (window as { SERVER_FLAGS?: { authDisabled?: boolean } }).SERVER_FLAGS?.authDisabled,
  );

  if (!authDisabled) {
    const { username, password } = getUser(0);
    const idpLink = page.getByRole('link', {
      name: process.env.E2E_LOGIN_IDP || 'kube:admin',
      exact: true,
    });
    const usernameInput = page.getByLabel('Username');
    // The provider chooser only appears when the cluster has more than one provider.
    await expect(idpLink.or(usernameInput)).toBeVisible();
    if (await idpLink.isVisible()) {
      await idpLink.click();
    }
    await usernameInput.fill(username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Log in' }).click();

    const loggedIn = page.getByTestId('username');
    const rejected = page.getByText(/invalid (login|username) or password|authentication error/i);
    await expect(loggedIn.or(rejected)).toBeVisible({ timeout: 60_000 });
    if (await rejected.isVisible()) {
      throw new Error(`Login failed for ${username}: ${await rejected.textContent()}`);
    }
  }

  await page.context().storageState({ path: authFile(0) });
});
