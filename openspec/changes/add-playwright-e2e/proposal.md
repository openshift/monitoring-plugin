# Proposal

## Why

`npm run test-cypress-monitoring` is slow and hard to maintain. It runs 7 specs that delegate to about 3,100 lines of shared Cypress code: the admin and "namespaced" variants are near copies, every test runs as a cluster admin (so there is no real RBAC coverage), tests share state and run serially, and cluster setup (`oc` calls, image patches, role grants) runs inside the test runner. This change starts a Playwright e2e suite with a clear structure, as the first step toward replacing the Cypress monitoring suite. It follows the team's testing-enhancements proposal (OU-1645). Cluster setup moves to shell scripts, the browser suite works the same way against a local console and a remote test cluster, and Playwright is upgraded for both e2e and component tests.

## What Changes

- **Cluster setup in shell, as reusable components**: cluster setup is not tied to one test suite. Several suites can need the same setup (Perses and Incidents both need COO), and the same setup is useful outside e2e, for manual testing or analysis. So setup lives in components under `scripts/cluster/components/<component>/`, each with idempotent `setup.sh`, `teardown.sh` and a read-only `check.sh`, and a `requires` file listing the components it depends on. `make cluster-setup`, `cluster-check` and `cluster-teardown` act on the components in `CLUSTER_COMPONENTS`, setting up dependencies first and each once.
- **Suites select components**: e2e tests are grouped in suites (monitoring now; Perses, Incidents and others later). Each suite lists the components it needs in `web/e2e/<suite>/requires`, and `make e2e-setup E2E_SUITES=monitoring` sets up the components of the selected suites. Nothing is created for suites that are not selected, so a later filter that picks suites from changed code also limits what gets created in the cluster. All scripts are linted by `make lint-shell`. Only the `alert-fixtures` component, used by the `monitoring` suite, is implemented. Its setup creates a namespace labeled `openshift.io/cluster-monitoring=true`, applies one PrometheusRule alert per e2e scenario (fixed names, such as `E2ESilenceCreate`), so scenarios that change an alert's silence state never share it, and waits until those alerts fire. Operators, image patching and user creation are out of scope here, and become further components later.
- **Playwright e2e suite** in `web/e2e/`, configured by `web/playwright.config.ts` and run with `npm run test:e2e`:
  - The same specs, two targets chosen by `E2E_BASE_URL`: a local console from `start-console.sh` (auth disabled, plugin from the working tree, started through Playwright's `webServer` when not already running), and a remote cluster console with a UI login, which is how CI will run.
  - The auth mode is detected from the console (`SERVER_FLAGS.authDisabled`), not configured. In OAuth mode, a setup project logs in through the UI with `E2E_LOGIN_IDP` and `E2E_LOGIN_USERS` (`user:pass,...`, the format written by the CI `idp-htpasswd` step) and saves the session.
  - Each suite is a Playwright project named like its `web/e2e/` directory, and `E2E_SUITES` limits a run to those projects, so the same variable selects both what is set up and what is tested.
  - A read-only readiness check per suite fails fast when that suite's resources are missing. Playwright never runs setup scripts.
  - Silences are created and expired per test through the console's Alertmanager proxy, with automatic cleanup.
  - Page objects use `data-test` attributes and roles only. There are no fixed waits and no forced clicks.
  - Own tsconfig and ESLint scope, and a `lint:tsc:e2e` step in `pre-push`.
- **First e2e specs**, replacing the overlapping Cypress coverage: the silence lifecycle (split into independent tests), alert → alerting rule → Inspect → Metrics, and Observe-menu and Overview navigation.
- **Fix: plugin pages opened from a direct URL can crash.** The console registers the plugin's redux reducer asynchronously, so a deep link can render a page before `state.plugins.mp` exists, and `useAlerts` throws inside the error boundary, leaving the page on a spinner. The first silence specs found it. `getObserveState` falls back to the reducer's default state until the reducer is registered.
- **E2E in the CI test image**: `make build-test-image` and `make test-e2e-image` run the suites inside `Dockerfile.test` against a cluster console, as CI will.
- **Playwright upgrade** from 1.59.1 to 1.66.0, with `@playwright/test` pinned to the same version, so component tests and e2e share one browser download. `Dockerfile.test` (the CI image for lint and component tests) installs the browser through an npm script, and is checked against the new Chromium.
- The Cypress monitoring specs stay until this change and `move-monitoring-e2e-to-component-tests` both land.

## Capabilities

### New Capabilities

- `e2e-testing/environment-setup`: Reusable shell components that bring a cluster into a known state, usable by developers, CI and other tools independently of the test runner, and selected by e2e suites.
- `e2e-testing/playwright-runner`: How the Playwright e2e suite runs: targets, auth modes, readiness checks, per-test fixtures, authoring conventions, and the Playwright version it shares with component tests and the CI image.
- `e2e-testing/monitoring-flows`: The monitoring user flows covered by e2e tests.

### Modified Capabilities

<!-- None: there are no existing specs in openspec/specs/. -->

## Impact

- **New files**: `scripts/cluster/` (`setup.sh`, `check.sh`, `teardown.sh`, `lib.sh`, and `components/alert-fixtures/` with its scripts and `resources/*.yaml`), `scripts/e2e/` (`setup.sh`, `teardown.sh`, `lib.sh`), `web/playwright.config.ts`, and `web/e2e/` (setup, fixtures, page objects, specs, suite `requires` files, `tsconfig.json`).
- **Modified files**:
  - `web/package.json`: `playwright` 1.66.0, new `@playwright/test` 1.66.0 and `eslint-plugin-playwright`, and `test:e2e`, `lint:tsc:e2e` and `playwright:install` scripts. `lint` covers `./e2e`, and `pre-push` also runs `lint:tsc:e2e`.
  - `web/eslint.config.ts` and `web/tsconfig.json`: an e2e scope.
  - `Makefile`: `cluster-setup`, `cluster-check`, `cluster-teardown`, `e2e-setup` and `e2e-teardown`, and `lint-frontend` also runs `lint:tsc:e2e`.
  - `web/src/shared/hooks/usePerspective.tsx`: `getObserveState` returns the default state before the reducer is registered, with a unit test.
  - `Dockerfile.test`: install the browser through `npm run playwright:install`, plus any system libraries the new Chromium needs.
  - `.gitignore` and `.dockerignore`: Playwright output and saved sessions (`web/e2e/.auth/`, `web/test-results/`, `web/playwright-report/`).
  - `AGENTS.md` and a new `web/e2e/README.md`: how to run the suite locally and against a remote cluster.
- **Out of scope**: Prow job wiring, selecting suites from changed code, suites and components other than monitoring and `alert-fixtures`, plugin image patching, test-user creation, non-admin (RBAC) scenarios, and deleting Cypress specs.
