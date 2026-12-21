import { homedir } from 'node:os';
import path from 'node:path';

import { defineConfig, type Project } from '@playwright/test';

import { authFile } from './e2e/fixtures/users';
import { availableSuites, selectSuites } from './e2e/suites';

const baseURL = process.env.E2E_BASE_URL || 'http://localhost:9000';
const isLocal = ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname);
const suites = selectSuites(process.env.E2E_SUITES, availableSuites());

const suiteProjects = (suite: string): Project[] => [
  {
    name: `${suite}-readiness`,
    testMatch: new RegExp(`/${suite}/readiness\\.setup\\.ts$`),
    dependencies: ['auth'],
    use: { storageState: authFile(0) },
  },
  {
    name: suite,
    testMatch: new RegExp(`/${suite}/.*\\.e2e\\.spec\\.ts$`),
    dependencies: [`${suite}-readiness`],
    use: { storageState: authFile(0) },
  },
];

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  // A full console load, plugins included, regularly takes longer than the 5s default.
  expect: { timeout: 15_000 },
  use: {
    baseURL,
    testIdAttribute: 'data-test',
    viewport: { width: 1920, height: 1080 },
    // Test clusters usually serve the console with a self-signed certificate.
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'auth', testMatch: /\/auth\.setup\.ts$/ }, ...suites.flatMap(suiteProjects)],
  // The same three processes as the README's local setup, started in order from the repo root.
  webServer: isLocal
    ? [
        { command: 'make start-frontend', url: 'http://localhost:9001' },
        {
          command: 'make start-backend',
          url: 'http://localhost:9443/plugin-manifest.json',
          // Unlike oc, the backend doesn't fall back to ~/.kube/config.
          env: {
            ...process.env,
            KUBECONFIG: process.env.KUBECONFIG || path.join(homedir(), '.kube', 'config'),
          },
        },
        { command: 'make start-console', url: baseURL },
      ].map((server) => ({ ...server, cwd: '..', reuseExistingServer: true, timeout: 180_000 }))
    : undefined,
});
