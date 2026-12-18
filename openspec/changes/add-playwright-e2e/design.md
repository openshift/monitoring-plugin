# Design

## Context

See proposal.md for motivation. Constraints from the current code:

- `npm run test-cypress-monitoring` runs the 7 specs in `web/cypress/e2e/monitoring/`. They mix cluster setup (`ensureMonitoringPlugin`: `oc` validation, image patches, role grants) with UI steps, and they mock the `/api/prometheus/api/v1/rules` response to inject a Watchdog alert.
- `scripts/start-console.sh` runs the console bridge in a container with `BRIDGE_USER_AUTH=disabled` and the `oc whoami` token, loading the plugin from the webpack dev server on port 9443. The console reports this through `window.SERVER_FLAGS.authDisabled`, which the Cypress login already checks.
- Silences go through the console's Alertmanager proxy (`/api/alertmanager/api/v2/silences`, `/api/alertmanager/api/v2/silence/{id}`). The bridge expects the `csrf-token` cookie value in an `X-CSRFToken` header on requests that change state.
- `playwright` 1.59.1 is already a devDependency for the Vitest browser provider (`@vitest/browser-playwright`, which accepts any Playwright version). Component tests set `testIdAttribute: 'data-test'` and write screenshots to `web/test-results/component`.
- `Dockerfile.test` (UBI `nodejs-22`) is the CI image for lint and component tests. It installs Chromium with `npx --no-install playwright install chromium`, and lists Chromium's system libraries by hand because `playwright install-deps` only supports apt.
- `make lint-shell` checks every `*.sh` outside `.shellignore`, which excludes `web/cypress/`.
- Vitest only matches `src/**/*.spec.*`, and ESLint is scoped by directory, so specs under `web/e2e/` don't collide with unit or component tests.

## Goals / Non-Goals

**Goals:**

- A structure that later migrations follow without redesign: new scenarios add rules to the setup YAML, page objects, and specs.
- Iterating locally against a dev cluster, and running the exact same suite against a remote console with UI login to check CI behavior.

**Non-Goals:**

- A Prow job for e2e. Running the suite in the CI test image against a cluster (D9) stands in for CI until then.
- Testing the working-tree plugin against a remote console. The remote run tests the deployed image; image patching comes later as a cluster component.
- Comparing run times with Cypress.

## Decisions

### D1. Shell prepares the cluster; Playwright drives the UI

```text
          E2E_SUITES="perses incidents"   (set by hand now, by a change filter later)
                 |                                        |
                 v                                        v
  scripts/e2e/ (shell)                          web/e2e/ (Playwright)
  reads web/e2e/<suite>/requires                +-------------------------------------+
                 |                              | auth (shared)                       |
                 v                              |   perses-readiness -> perses        |
  scripts/cluster/ (shell, linted)              |   incidents-readiness -> incidents  |
+-------------------------------------+         | fixtures, page objects, specs       |
| setup / check / teardown (dispatch) |-------->+-------------------------------------+
| components/coo         (later)      |  ready     never calls setup scripts
| components/perses      requires coo |
| components/incidents   requires coo |
| components/alert-fixtures           |
+-------------------------------------+
   run by devs, CI steps, other test types and tools
```

Cluster state that is useful outside a test run lives in shell: namespaces, rules, and later operators, image patches, users and RBAC. Playwright owns what needs a browser (login and the session it saves) and data with a per-test lifecycle (silences). Playwright checks that the environment is ready and fails fast if it isn't, but never prepares it. That way `npm run test:e2e` is identical locally and in CI, and CI can run setup as its own step. One variable, `E2E_SUITES`, selects both what is created in the cluster and what is tested (D2a). The cluster scripts know nothing about e2e, so they serve other uses too.

*Alternative:* `oc` calls in Playwright's `globalSetup`, as the Cypress suite does. Rejected: it ties cluster setup to one runner, hides setup failures inside test output, and repeats the Cypress coupling.

*Alternative:* silences in shell. Rejected: they need per-test cleanup on failure, and creating them through the browser session works in both auth modes without separate Alertmanager credentials.

### D2. Fixture alerts: one rule per scenario in a platform-monitored namespace

This is the `alert-fixtures` component, which the `monitoring` suite requires (D2a). `scripts/cluster/components/alert-fixtures/resources/` holds a namespace labeled `openshift.io/cluster-monitoring=true` (named `monitoring-plugin-e2e`) and a PrometheusRule with one alert per scenario: `E2ESilenceLifecycle`, `E2ESilenceFromRule`, `E2EAlertToMetrics`. Each uses `expr: vector(1)` and `for: 0s`, and has a `severity` label, a summary and a description. Platform Prometheus picks up rules from labeled namespaces, as the Go e2e framework's `CreatePlatformNamespace` relies on. Fixed names keep the shell scripts free of run IDs. One alert per scenario that changes silence state keeps scenarios from seeing each other's silences. The silence tests still run one after another (D6), so repeated runs of the same scenario don't overlap either.

`check.sh` queries Thanos Querier once, through its route, for `ALERTS{namespace="monitoring-plugin-e2e",alertstate="firing"}`, and exits non-zero naming the fixture alerts that are not firing. The bearer token comes from `oc create token` for a `monitoring-plugin-e2e` service account bound to `cluster-monitoring-view`, which setup creates. This also works with certificate-based admin kubeconfigs, which have no user token.

`setup.sh` (cluster access is checked by the dispatcher first) runs `oc apply` on the resources, which is idempotent, then runs `check.sh` every 10 seconds until it passes, for up to `CLUSTER_SETUP_TIMEOUT` seconds (300 by default).

`teardown.sh` deletes the cluster role binding and the namespace with `--ignore-not-found`, which removes the rule and the service account with it. The alert names are also TS constants in `web/e2e/monitoring/fixtures/alerts.ts`. The readiness check (D4) looks up those exact names, so a mismatch with the YAML fails fast.

*Alternative:* `page.route()` mocks, as in Cypress. Rejected: silences would hit the real Alertmanager while matching fake alerts.

*Alternative:* the real `Watchdog` alert. Rejected: silencing it on a shared dev cluster mutes its dead-man's-switch signal.

### D2a. Components set up the cluster; suites select them

Cluster setup does not map one to one onto test suites. Perses and Incidents both need COO, one suite can need several pieces of setup, and the same setup is useful without any e2e run, for manual testing, other test types or analysis. So the two ideas are kept apart:

- A **component** is a reusable unit of cluster setup in `scripts/cluster/components/<component>/`: `setup.sh`, `check.sh`, `teardown.sh`, optional `resources/`, and an optional `requires` file listing the components it depends on (one per line, `#` comments allowed). `alert-fixtures` now, and later `coo`, `perses`, `incidents`, `plugin-image` and others.
- A **suite** is a group of e2e specs in `web/e2e/<suite>/`, with a `requires` file listing the components its specs need (it can be empty). `<suite>` and `<suite>-readiness` are its Playwright projects. A directory with a `requires` file is a suite, for both the shell and Playwright.

**Cluster dispatchers.** `scripts/cluster/setup.sh`, `check.sh` and `teardown.sh` read `CLUSTER_COMPONENTS` (space-separated; `make cluster-setup CLUSTER_COMPONENTS=...` passes it through). They:

1. Fail before changing anything if the selection is empty or names an unknown component, listing the available components.
2. For setup and check, resolve the dependencies from the `requires` files into one ordered plan, dependencies first and each component once. They fail on an unknown dependency or a cycle, naming it.
3. Check cluster access (`oc whoami`).
4. Setup prints the plan and runs each component's `setup.sh`. Check runs every `check.sh` and fails naming the components that are not ready. Teardown runs the named components' `teardown.sh` in reverse order, without their dependencies.

Components never call each other's scripts: the dispatcher owns ordering, so nothing runs twice and a plan can be printed before anything changes.

**E2E wrappers.** `scripts/e2e/setup.sh` and `teardown.sh` read `E2E_SUITES`, fail on an empty selection or an unknown suite, collect the components from the selected suites' `requires` files (each once, in order), and hand them to the cluster dispatchers. Teardown therefore removes the components the suites require directly and leaves shared dependencies, such as an operator, in place: another suite or run may still use them, and removing them takes an explicit `make cluster-teardown`.

An empty selection fails on purpose, so a bare `make e2e-setup` or `make cluster-setup` never creates resources nobody asked for.

**Shared resources.** When several components configure the same resource, such as the COO `UIPlugin` (`perses.enabled`, `clusterHealthAnalyzer.enabled`), the owning component creates it and the others patch only their own fields with a merge patch, and reset them on teardown. Otherwise components overwrite each other.

**Playwright.** `playwright.config.ts` lists suites from the `web/e2e/` directories with a `requires` file, keeps only those in `E2E_SUITES` when it is set (failing on unknown names), and builds the projects for each (D4). With `E2E_SUITES` unset, every suite runs. This is safe because readiness checks only read. Readiness checks stay per suite and go through the console (D4); they don't run `check.sh`.

**Change-based selection (later).** A later change maps changed paths to suite names and exports `E2E_SUITES`. Setup and test commands stay the same, so selecting fewer suites creates fewer cluster resources and runs fewer specs.

*Alternative:* one setup directory per suite, with a dependent suite calling its dependency's `setup.sh`. Rejected: setup that several suites share has no natural owner, the scripts are tied to e2e, and nested calls run shared setup repeatedly with no plan to show.

*Alternative:* one setup that always installs everything. Rejected: it creates resources unrelated to the tests being run, which makes runs slower and defeats change-based selection.

*Alternative:* a central suite-to-component map in `scripts/`. Rejected: keeping `requires` in the suite directory keeps a suite self-contained, next to the paths a change filter will match.

### D3. Layout and naming

```text
scripts/cluster/
  lib.sh  setup.sh  check.sh  teardown.sh     dispatchers, read CLUSTER_COMPONENTS
  components/alert-fixtures/
    setup.sh  check.sh  teardown.sh
    resources/namespace.yaml  prometheus-rules.yaml  rbac.yaml
scripts/e2e/
  lib.sh  setup.sh  teardown.sh               read E2E_SUITES, call scripts/cluster
web/
  playwright.config.ts
  e2e/
    README.md  tsconfig.json
    auth.setup.ts                             shared by every suite
    fixtures/test.ts  fixtures/users.ts       shared fixtures
    pages/nav.ts                              shared page objects (console chrome)
    suites.ts                                 suite discovery and E2E_SUITES selection
    monitoring/                               one directory per suite
      requires                                alert-fixtures
      readiness.setup.ts
      fixtures/silences.ts  fixtures/alerts.ts
      pages/alerting-page.ts  alert-details-page.ts  alerting-rule-details-page.ts
            silence-form-page.ts  silence-details-page.ts  silences-page.ts  metrics-page.ts
      alerting/silences.e2e.spec.ts
      alerting/alert-to-metrics.e2e.spec.ts
      alerting/namespace-scope.e2e.spec.ts
      navigation/console-navigation.e2e.spec.ts
```

Code shared by several suites lives at the top of `web/e2e/`. Code for one suite lives in its directory, and moves up when a second suite needs it.

Specs use `*.e2e.spec.ts`, not `.tsx`, because they contain no JSX. They are grouped by feature, then flow, following the categories in the testing-enhancements proposal. Each `describe` gets a Playwright tag (`@alerting`, `@metrics`, `@navigation`) so runs can be filtered with `--grep`. Page objects are small classes that take a `Page` and expose locators and actions. Assertions stay in specs, so a failure points at the behavior being checked. `fixtures/test.ts` exports the base `test` with the shared guided-tour handler (D4). `monitoring/fixtures/silences.ts` extends it with the `silences` fixture (D6), and monitoring specs import `test` from there.

### D4. Projects: auth, suite readiness, then suite specs

`playwright.config.ts` defines one shared `auth` project (`auth.setup.ts`). For each selected suite (D2a) it adds:

- `<suite>-readiness`, matching `<suite>/readiness.setup.ts` and depending on `auth`.
- `<suite>`, matching `<suite>/**/*.e2e.spec.ts`, depending on `<suite>-readiness`, and using `storageState: 'e2e/.auth/user-0.json'`.

Running `--project=monitoring` or `E2E_SUITES=monitoring` therefore runs only `auth`, `monitoring-readiness` and the monitoring specs.

- `auth.setup.ts` (D5) always writes the state file. With auth disabled it saves an empty session, so the spec configuration stays the same in both modes.
- `monitoring/readiness.setup.ts` opens the console with the saved session and, through `page.request`, queries `/api/prometheus/api/v1/rules`. Unless every monitoring fixture alert is firing, it fails with the missing alert names and "run `make e2e-setup E2E_SUITES=monitoring`". Going through the console proxy checks the same path the UI uses. Each later suite writes its own readiness check for its own resources.

Other settings:

- `testIdAttribute: 'data-test'`, as in component tests.
- `fullyParallel: true`, so tests run in parallel workers.
- `trace: 'retain-on-failure'` and `screenshot: 'only-on-failure'`.
- `outputDir: 'test-results/e2e'`, next to the component tests' `test-results/component`.
- An HTML report in `playwright-report/`.
- Retries: 0 locally and 1 when `CI` is set.
- Viewport 1920x1080, matching the Cypress runs.
- `expect` timeout of 15 seconds: a full console load, plugins included, regularly takes longer than the 5-second default.
- `page.addLocatorHandler()`, registered in the `test` fixture, dismisses the console's guided tour and similar modals whenever they appear.

### D5. Targets and login

`E2E_BASE_URL` defaults to `http://localhost:9000`. If the hostname is `localhost` or `127.0.0.1`, the config adds three `webServer` entries, the same processes as the local development setup, run from the repository root with `reuseExistingServer: true`:

- `make start-frontend`, the webpack dev server, waiting for `http://localhost:9001`
- `make start-backend`, which serves the plugin, waiting for `http://localhost:9443/plugin-manifest.json`. It gets `KUBECONFIG` defaulting to `~/.kube/config`, because unlike `oc` the backend doesn't fall back to it.
- `make start-console`, waiting for `http://localhost:9000`

Each has a timeout of 3 minutes for the first webpack build. For any other host, there is no `webServer`.

`auth.setup.ts`:

1. Opens `/` and reads `window.SERVER_FLAGS.authDisabled`. If it is true, it saves the state and stops.
2. Otherwise it requires `E2E_LOGIN_USERS` and reads the first `user:pass` pair (parsing lives in `fixtures/users.ts`, so later RBAC projects can pick user N). It fails with the variable name if the value is missing.
3. On the OAuth page, if an identity-provider chooser is shown, it clicks the link named by `E2E_LOGIN_IDP` (default `kube:admin`).
4. It fills Username and Password by label and submits.
5. It waits for the console origin and the user menu (`data-test="username"`), or fails with "login failed for <user>", and saves the state.

Playwright follows the cross-origin OAuth redirect natively, so the Cypress `cy.origin` and HyperShift branches go away. On HyperShift, the chooser simply isn't shown. `web/e2e/.auth/` is git- and docker-ignored.

### D6. Silences fixture

`monitoring/fixtures/silences.ts` exposes `silences.track(alertname)`. After each test it lists silences for the tracked alerts and expires any that are active, through `page.request`, which shares the browser context's cookies, with the `X-CSRFToken` header read from the `csrf-token` cookie. Cleanup doesn't depend on the test reaching its end.

With auth disabled, the bridge sends every request with the developer's `oc` token, so the same code runs in both modes. The bridge enforces CSRF even with auth disabled (checked in task 3.4), so the header is required.

**UI for the flow, API for cleanup.** A silence's lifecycle is one test: create it from the alerts list, edit it, expire it, with `test.step` for each stage. Creating it through the form in the same test makes the flow end to end, so a silence created and then edited through the form is covered, and no test depends on another. A broken form fails the steps after it in that one test, which the step names make clear.

- Cleanup has to work when the UI is what broke. Leftover silences carry over to later runs and break the assertions that the alert is firing, so cleanup stays in the fixture and uses the API.
- The API is also used for preconditions the UI cannot create. None exist in the monitoring suite yet.
- Assertions stay in the UI. Specs never call APIs themselves, and lint enforces this (D7).

**Silence tests run one after another.** They change shared Alertmanager state: two copies of the lifecycle test running at once would see each other's silences, and the expired alert would still show as silenced. The silences `describe` uses `test.describe.configure({ mode: 'default' })`, so its tests run in order in one worker while other files keep running in parallel. The suite-wide `fullyParallel: true` stays. `--repeat-each` copies can still land in different workers, so repeated runs of this file use `--workers=1`.

*Alternative:* serial mode, where one test's failure skips the rest. Rejected: the rule-page test doesn't depend on the lifecycle test, so it should still run.

**Non-admin users (later).** The fixture uses the logged-in user's session and the admin Alertmanager endpoint. RBAC scenarios set up preconditions through a separate request context logged in as an admin, on the endpoint for the perspective under test (the tenancy endpoint with a `namespace` parameter for namespaced users), and act in the UI as the restricted user. A restricted user may not be allowed to create the precondition, and the test checks what that user sees, not what they can set up.

### D7. Lint and type-check

- `web/e2e/tsconfig.json` extends the web config with Playwright and Node types, and `lint:tsc:e2e` runs it.
- `eslint-plugin-playwright` (new pinned devDependency) is applied to `e2e/**` with its recommended rules, plus `no-wait-for-timeout`, `no-force-option` and `no-element-handle` as errors.
- `no-restricted-syntax` rejects class-based selectors (`.pf-`, `[class=`) in e2e locators.
- In `*.e2e.spec.ts`, `no-restricted-syntax` also rejects `page.request` and the `request` fixture, so API calls stay in fixtures (D6).
- `npm run lint` includes `./e2e`. `pre-push` and `make lint-frontend` also run `lint:tsc:e2e`.
- `web/playwright.config.ts` is type-checked through `e2e/tsconfig.json`, which includes it, so the web tsconfig stays unchanged.

### D8. Playwright 1.66.0 for e2e, component tests and CI

`web/package.json` pins `playwright` and `@playwright/test` to `1.66.0`. A `playwright:install` script (`playwright install chromium`) is the single install entry point: `Dockerfile.test`, `web/e2e/README.md` and AGENTS.md all use it instead of `npx`. Task 1.2 tries `--only-shell`, since CI and the default e2e runs are headless. It is kept only if component tests and e2e both pass with the headless shell, and headed local debugging (`--headed`) is documented as needing a full `playwright install chromium`.

The `dnf` library list in `Dockerfile.test` is checked by building the image and running `npm run test:component` inside it, adding packages only if Chromium fails to start. `@vitest/browser-playwright` stays at its current version unless the upgrade breaks it.

### D9. E2E runs in the CI test image

`Dockerfile.test` already has Node, the Playwright headless shell and its system libraries, so e2e runs in it as is. CI will run the suite in this image; locally, `make build-test-image` builds it as `TEST_IMAGE` (default `localhost/monitoring-plugin-test:latest`), and `make test-e2e-image` runs `npm run test:e2e` in it with `CI=true`, which turns on retries and `forbidOnly`:

- The container gets `E2E_SUITES`, `E2E_BASE_URL`, `E2E_LOGIN_USERS` and `E2E_LOGIN_IDP` from the environment. `E2E_BASE_URL` is required: the local console runs on the host, not in the container, so in the image the suite always runs against a cluster console with UI login.
- `web/playwright-report/` and `web/test-results/` are mounted from the working tree, so the report and failure traces are kept after the container exits. `--userns=keep-id` maps the image user (1001) to the host user, so the files are writable on both sides.
- Cluster setup stays outside the image: it needs `oc`, which the image doesn't have. Locally, `make e2e-setup` runs on the host first. In CI, ci-operator injects `oc` into the test container, so the same image can run setup and tests.

## Risks / Trade-offs

- [The cluster console remembers the selected project per user, so one test's selection carries into the next] → Tests that select a project switch back to All Projects at the end, and tests that need all projects select them first. With auth disabled the local console doesn't persist it, so this only shows up in remote runs.
- [The console's guided tour can cover the page on any load] → The base fixture's locator handler skips it. Handlers run only before actions and auto-waiting assertions, so page objects assert visibility before reading attributes.
- [The remote run tests the deployed plugin image, not the working tree] → Documented in `web/e2e/README.md`. The run proves the tests and login work as CI will run them. Image patching is the next cluster component.
- [The bridge and `KUBECONFIG` point at different clusters, so specs look for alerts that setup created elsewhere] → The readiness check fails and names the missing alerts. The README states that both must target the same cluster.
- [The OAuth login page changes markup between OpenShift versions] → It uses labels and link names, not IDs. It is the only code that touches a page the plugin doesn't own.
- [Rule evaluation delay makes setup slow on first run] → Setup runs once per cluster, not per test run, and repeat runs return as soon as the alerts are firing.
- [Parallel workers share the console session] → Silences are per alert and per test (D2, D6). Specs that only read state need no isolation.
- [A suite requires a component that doesn't exist, or has no readiness check] → Both sides read suites from the same `requires` files, and task 5.2 adds a check that every suite names only existing components and has a readiness check.
- [E2E teardown leaves shared dependencies behind] → Intentional (D2a). The README documents removing them with `make cluster-teardown`.
- [Components that configure the same resource overwrite each other] → The owner creates it and the others merge-patch their own fields (D2a).
- [Against the local console, a second full page load in the same test sometimes never finishes] → Seen in about 40% of tries: the page's requests to `localhost:9000` get no answer, while the bridge answers other clients in milliseconds and a new browser context loads the same URL in 2 to 3 seconds. It never happened against a cluster console (HTTP/2) in 12 tries. The likely cause is the local bridge serving plain HTTP/1.1, which limits each browser context to 6 connections to it, but it isn't confirmed. Each test loads one URL and navigates through the UI from there, as users do.
- [The remote run tests the plugin version deployed on the cluster, whose markup can differ from the working tree] → Page objects prefer `data-test` attributes that exist in both versions (for example `kebab-dropdown-button`, labelled "Menu toggle" now and "toggle menu" in 4.22).
- [Two test frameworks, Cypress and Playwright, during the transition] → Cypress monitoring specs stay unchanged until both changes land. Each Cypress test gets an owner in the coverage map of `move-monitoring-e2e-to-component-tests`.

## Migration Plan

Additive: no existing script, spec or job changes behavior, apart from the Playwright version bump and the `Dockerfile.test` install step. Rollback is reverting the change. The Cypress monitoring specs and `test-cypress-monitoring` are removed in a later change, once this one and the component-test change both land.

## Open Questions

- Whether `--only-shell` is enough for every Vitest browser test. It is decided during task 1.2 and changes only the install script.
- The exact Thanos Querier polling call (route plus service-account token) is checked against a HyperShift cluster during task 2.1. A fallback through `oc exec` into `prometheus-k8s-0` is acceptable, and the spec stays the same either way.
