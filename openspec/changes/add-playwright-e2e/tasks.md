# Tasks

## 1. Playwright upgrade

- [x] 1.1 Pin `playwright` and `@playwright/test` to `1.66.0` in `web/package.json` and add the `playwright:install` script (D8). Verify: `npm run test:component` and `npm run test:unit` pass locally, and `npm ls playwright` shows a single version.
- [x] 1.2 Switch `Dockerfile.test` to `npm run playwright:install`, try `--only-shell` (D8), and adjust the `dnf` library list only if Chromium fails to start. Update the component-test commands in AGENTS.md to use the npm script. Verify:
  - `podman build -f Dockerfile.test .` succeeds.
  - `npm run test:component` passes inside the image.
  - The Dockerfile contains no Playwright version.
  - If `--only-shell` was kept, AGENTS.md says how to install the full browser for headed runs.

## 2. Cluster setup scripts

- [x] 2.1 Add the cluster dispatchers `scripts/cluster/setup.sh`, `check.sh` and `teardown.sh`, reading `CLUSTER_COMPONENTS`, resolving `requires` dependencies, and listing components from `scripts/cluster/components/` (D2a). Add the e2e wrappers `scripts/e2e/setup.sh` and `teardown.sh`, which map `E2E_SUITES` to components through `web/e2e/<suite>/requires`, and the `make cluster-setup`, `cluster-check`, `cluster-teardown`, `e2e-setup` and `e2e-teardown` targets. Verify with stub components and a fake `oc`:
  - An empty selection and an unknown component or suite each exit non-zero before any `oc` call, listing the available names.
  - Two suites requiring components with a shared dependency set it up once, first. Teardown runs only the suites' direct components, in reverse order. Check covers the dependencies and names the components that are not ready.
  - An unknown dependency and a dependency cycle exit non-zero, naming them.
  - A failing `oc whoami` exits non-zero before any component script runs.
  - `make lint-shell` checks and passes every script.
- [x] 2.2 Add `scripts/cluster/components/alert-fixtures/` with `resources/` (namespace, service account with `cluster-monitoring-view`, and the PrometheusRule with the five fixture alerts), `setup.sh`, `check.sh` and `teardown.sh`, and `web/e2e/monitoring/requires` (D2). Verify on a dev cluster with `make e2e-setup E2E_SUITES=monitoring`:
  - A first run exits 0 only after every fixture alert is firing, and creates only the fixture namespace, its contents and the cluster role binding.
  - A second run exits 0 and leaves one rule.
  - `make cluster-check CLUSTER_COMPONENTS=alert-fixtures` passes after setup and fails, naming the component, after teardown.
  - Lowering `CLUSTER_SETUP_TIMEOUT` with a broken rule exits non-zero and names the alert.
  - The polling works with a certificate-based kubeconfig, and on a HyperShift cluster if one is available (otherwise use the `oc exec` fallback).
  - Teardown removes the namespace and the binding, and a second teardown exits 0.
  - `make lint-shell` passes.

## 3. Playwright runner

- [x] 3.1 Add `web/playwright.config.ts`, `web/e2e/tsconfig.json`, the `test:e2e` and `lint:tsc:e2e` scripts, and ignore entries for `web/e2e/.auth/`, `web/test-results/` and `web/playwright-report/` in `.gitignore` and `.dockerignore`. Build the `auth`, `<suite>-readiness` and `<suite>` projects from the suite directories, filtered by `E2E_SUITES` (D2a, D3, D4, D5 targets). Verify:
  - With no servers running and `E2E_BASE_URL` unset, `npm run test:e2e -- --list` starts nothing and lists the projects.
  - With a second stub suite directory, `E2E_SUITES=monitoring` lists only `auth`, `monitoring-readiness` and `monitoring`, an unset `E2E_SUITES` lists both suites, and an unknown name fails, listing the suites.
  - A placeholder spec runs against a local console started by `webServer`, and also reuses one that is already running.
  - With a remote `E2E_BASE_URL`, no local server starts.
- [x] 3.2 Add `auth.setup.ts` and `fixtures/users.ts` (D5). Verify:
  - Against the local console, login is skipped and the state file is written.
  - Against the remote test cluster with `E2E_LOGIN_IDP` and `E2E_LOGIN_USERS`, the placeholder spec starts logged in.
  - A missing `E2E_LOGIN_USERS` fails before any spec, naming the variable.
  - A wrong password fails with the login error.
  - A unit test covers parsing several `user:pass` pairs.
- [x] 3.3 Add `monitoring/fixtures/alerts.ts` and `monitoring/readiness.setup.ts` (D4). Verify:
  - After `make e2e-teardown E2E_SUITES=monitoring`, the monitoring run stops before any spec, naming the missing alerts and `make e2e-setup E2E_SUITES=monitoring`.
  - After setup it proceeds.
  - A stub second suite whose resources are missing does not block `E2E_SUITES=monitoring`.
- [x] 3.4 Add `fixtures/test.ts` (the base `test` with the guided-tour locator handler), `monitoring/fixtures/silences.ts` and check whether the bridge enforces CSRF with auth disabled (D6). Verify in both modes with a throwaway spec:
  - A silence created and expired through the fixture appears and disappears in Alertmanager.
  - A silence created through the UI in a test that then fails is expired afterwards.
- [x] 3.5 Add the e2e lint scope (D7): `eslint-plugin-playwright`, the `e2e/**` ESLint block with the restricted-selector rule, `./e2e` in `npm run lint`, and `lint:tsc:e2e` in `pre-push` and `make lint-frontend`. Verify: `make lint-frontend` passes, and adding `page.waitForTimeout(1000)`, `{ force: true }` or a `.pf-v6-c-...` locator to a spec makes `npm run lint` fail at that line.
- [x] 3.6 Write `web/e2e/README.md`: prerequisites (`oc`, podman, cluster-admin on a dev cluster), suites and `E2E_SUITES` for setup and runs, local and remote runs with their variables, the note that the remote run tests the deployed plugin, both targets pointing at the same cluster, the shell/Playwright boundary (D1), how to add a scenario (rule, constant, page object, spec), how to add a component (scripts, `requires`, shared resources) and a suite (`requires`, readiness check, spec directory), and the teardown policy (D2a). Add an e2e section to AGENTS.md pointing to it. Verify: following the README from a clean checkout runs the placeholder spec locally, and `make lint-markdown` passes.
- [x] 3.7 Enforce the API/UI split (D6, D7; spec: Specs act and assert through the UI): reject `page.request` and the `request` fixture in `*.e2e.spec.ts`, and add the rule "preconditions and cleanup through fixtures and the API; actions and assertions through the UI" to the "Writing tests" section of `web/e2e/README.md`. Verify: `make lint-frontend` passes, a spec calling `page.request.get(...)` or destructuring `request` fails `npm run lint` at that line, the same call in a fixture file passes, and `make lint-markdown` passes.

## 4. Monitoring flows

- [x] 4.1 Add the page objects needed by the flows (shared `pages/nav.ts`, and under `monitoring/pages/`: alerting, alert details, alerting rule details, silence form, silence details, silences list, metrics), using only `data-test`, roles, labels and text. Add `data-test` attributes to plugin components where no stable locator exists, and update any affected unit or component tests. Verify: `make lint-frontend` passes, and `npm run test:unit` and `npm run test:component` pass.
- [x] 4.2 Add `monitoring/alerting/silences.e2e.spec.ts` with independent tests for silence from the list, expire, edit, and silence from the rule page, each using its own fixture alert (spec: silence requirements). Verify: the file passes locally with `--workers=4`, and each test passes alone with `-g`.
- [x] 4.3 Add `monitoring/alerting/alert-to-metrics.e2e.spec.ts` and `monitoring/alerting/namespace-scope.e2e.spec.ts` (spec: Alert to Metrics navigation, Namespace scoping). Verify: both pass locally.
- [x] 4.4 Add `monitoring/navigation/console-navigation.e2e.spec.ts` (spec: Console navigation into monitoring). Verify: it passes locally.
- [x] 4.5 Fix pages opened from a direct URL (spec: Pages open from a direct URL): `getObserveState` falls back to the reducer's default state until the console registers the plugin's reducer. Verify: a unit test covers both plugins with and without registered state, and the silence specs that open a silence or the Alerting page by URL pass with `--workers=4`.

## 5. Integration

- [x] 5.1 Run the full suite in both modes. Verify:
  - After `make e2e-setup E2E_SUITES=monitoring`, `npm run test:e2e` passes against the local console with default workers, and twice in a row without teardown.
  - It passes against the remote test cluster with UI login.
  - No silences created by the suite remain active afterwards.
  - `git status` shows no generated files.
- [x] 5.2 Add a check, run by `make lint-frontend`, that every suite's `requires` file names only existing components and that every suite has a `readiness.setup.ts`. Verify: it passes now, and fails naming the suite for an unknown component or a missing readiness check.

## 6. Iteration

- [x] 6.1 Drive silences through the UI only (D6; spec: Silence lifecycle through the UI, Silence scenarios own their alerts and run one after another, Specs act and assert through the UI). Replace the create, expire and edit tests with one lifecycle test on a new `E2ESilenceLifecycle` alert. Drop `silences.create`, and run the silences `describe` with `mode: 'default'`. Verify: after `make e2e-setup E2E_SUITES=monitoring`, the file passes locally and remotely, twice in a row, and with `--repeat-each=3 --workers=1`. No E2E silences remain active afterwards.
- [x] 6.2 Add `monitoring/dashboards/dashboards.e2e.spec.ts` (spec: Dashboards show cluster data). Verify: it passes locally and remotely, and fails when the panel's query is changed to one with no data.
- [x] 6.3 Add `make build-test-image` and `make test-e2e-image` (D9; spec: E2E tests run in the CI test image). Verify:
  - The image builds.
  - `make lint-frontend` passes inside it.
  - `make test-e2e-image E2E_SUITES=monitoring` passes against the test cluster, and the report is in `web/playwright-report/` on the host.
  - It fails without `E2E_BASE_URL` before starting a container.

## Workflow follow-up

- Refresh silence details immediately after a successful expiration so the State changes to
  `Expired` without waiting for the 15-second alerting poll. Until deployed consoles have that
  fix, the Playwright silence lifecycle test allows 60 seconds overall and 30 seconds for the
  `Expired` assertion; the rest of the suite keeps its default timeouts.
- Remove the Cypress monitoring specs and `test-cypress-monitoring` in a later change, once this change and `move-monitoring-e2e-to-component-tests` have landed.
- Select suites from changed code: map changed paths to `E2E_SUITES` for setup and test runs, in a later change.
- Add the `coo`, `perses`, `incidents` and `plugin-image` components with the suites that need them, in later changes.
- Wire an e2e CI job (the test image with ci-operator's injected `oc`, `make e2e-setup`, `npm run test:e2e` with the `idp-htpasswd` users) in a later change.
