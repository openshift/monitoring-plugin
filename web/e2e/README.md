# Playwright e2e tests

Use e2e tests for flows that cross pages or need a real OpenShift cluster (for example, Prometheus
or Alertmanager). Use component tests (`*.browser.spec.tsx`) for single-page behavior.

## Prerequisites

- From the repository root, run `make install` and `(cd web && npm run playwright:install)`.
- Use `oc` 4.11 or later (`oc create token` is required). Log in as a cluster admin on a dev cluster
  or set `KUBECONFIG` to point to one. Fixture setup and the console under test must use the same
  cluster.
- Cluster scripts need Bash 3.2+, `curl`, `sed`, `grep`, and `xargs` on Linux or macOS. For a local
  console, have Podman or Docker running.

## Run the tests

Run the Make commands from the repository root. Use the same `E2E_SUITES` for setup, test, and
teardown.

### Local console

```bash
make e2e-setup E2E_SUITES=monitoring
make e2e-run E2E_SUITES=monitoring
make e2e-teardown E2E_SUITES=monitoring
```

Playwright tests the working-tree plugin through a local console with authentication disabled.
It starts `make start-frontend`, `make start-backend`, and `make start-console` as needed. Start
and leave them running yourself to avoid rebuilding between runs.

### Remote console

```bash
make e2e-setup E2E_SUITES=monitoring
E2E_BASE_URL="$(oc whoami --show-console)" \
  E2E_LOGIN_USERS="kubeadmin:<password>" \
  make e2e-run E2E_SUITES=monitoring
make e2e-teardown E2E_SUITES=monitoring
```

Playwright logs in through the console UI and tests the plugin deployed on the cluster. It does
not start local servers. Use `E2E_LOGIN_IDP` if your login uses an identity provider other than
`kube:admin`.

### CI lifecycle

```bash
make e2e-ci E2E_SUITES=monitoring
```

Provide `oc` access to a dedicated test cluster, set `E2E_BASE_URL`, and inject login credentials
as secret environment variables. The target sets up fixtures, runs Playwright, and attempts
teardown even if setup or tests fail. If teardown also fails, the original failure takes
precedence. CI must pass an explicit suite list; changed-file selection is not implemented yet.

### Environment variables

| Variable          | Default                  | Purpose                                                                                         |
| ----------------- | ------------------------ | ----------------------------------------------------------------------------------------------- |
| `E2E_SUITES`      | All suites for `e2e-run` | Space-separated suite names; required for `e2e-setup`, `e2e-teardown`, and `e2e-ci`.            |
| `E2E_BASE_URL`    | `http://localhost:9000`  | Console URL; Playwright starts local servers only for `localhost` or `127.0.0.1`.               |
| `E2E_LOGIN_IDP`   | `kube:admin`             | Identity provider to select when the login page offers a choice.                                |
| `E2E_LOGIN_USERS` | None                     | Required when the console needs a login. Use `user:password,...`, the CI `idp-htpasswd` format. |

### Debug a run

From `web/`, pass Playwright options after `--` or open the last HTML report and its failure traces:

```bash
npm run test:e2e -- --ui
npm run test:e2e -- --headed -g 'lifecycle'
npm run test:e2e:report
```

## How suites and fixtures work

1. **Setup:** `make e2e-setup` reads `web/e2e/<suite>/requires` and sets up the selected suites'
   cluster components and their dependencies once each, dependencies first. Components live in
   `scripts/cluster/components/` and also work without Playwright via `make cluster-setup`,
   `make cluster-check`, and `make cluster-teardown` (for example, with
   `CLUSTER_COMPONENTS=alert-fixtures`).
2. **Tests:** Playwright runs login → suite readiness checks → specs. Readiness checks report missing
   resources without modifying them. Playwright uses fixtures for per-test data and cleanup; it
   never runs cluster setup scripts.
3. **Teardown:** `make e2e-teardown` removes the selected suites' direct requirements. Shared
   dependencies stay in place until explicitly removed with `make cluster-teardown`.

```text
web/e2e/
  auth.setup.ts          login (skipped when console auth is disabled)
  suites.ts              suite discovery and E2E_SUITES selection
  fixtures/              shared test and user fixtures
  pages/                 shared page objects
  monitoring/
    requires             cluster components (alert-fixtures)
    readiness.setup.ts   checks that fixture alerts are firing
    fixtures/            fixture alert names and silence cleanup
    pages/               monitoring page objects
    **/*.e2e.spec.ts     specs
```

## Write tests

- **Imports and locators:** Import `test` and `expect` from the suite's fixtures (for example,
  `@/e2e/monitoring/fixtures/silences`), not `@playwright/test`. Use the `@/e2e/*` alias; relative
  imports and imports from plugin source are not supported. Locate elements by `data-test`
  (`getByTestId`), role, label, or text. Prefer `data-test` when accessible names vary by release
  (for example, `kebab-dropdown-button`). Add one if no stable locator exists. Lint rejects CSS
  class selectors, fixed waits, and forced clicks.
- **UI versus API:** Use fixtures and the console API for preconditions and cleanup. Act and assert
  through the UI, including creating data the flow can create itself. Specs cannot use
  `page.request` or the `request` fixture. Call `page.goto` once per test, then follow UI links:
  this tests navigation and avoids a second full load hanging on the local console.
- **Isolation and cleanup:** Tests run in parallel unless a `describe` opts out with
  `test.describe.configure({ mode: 'default' })`, as the silence tests do for shared Alertmanager
  state. Never rely on another test's state. The console remembers the selected project per user:
  select **All Projects** if the test needs it, and restore it after selecting a project. Use a
  dedicated fixture alert per silence test, create the silence through the UI, and call
  `silences.track(alert)` so it expires even if the test fails.

### Add a monitoring scenario

1. If the test changes an alert's state, add an alert to
   `scripts/cluster/components/alert-fixtures/resources/prometheus-rules.yaml` and its name to
   `web/e2e/monitoring/fixtures/alerts.ts`.
2. Add or extend the monitoring page objects and write the spec.
3. Run `make e2e-setup E2E_SUITES=monitoring`, then run the spec.

### Add a component

1. Create `scripts/cluster/components/<component>/` with idempotent `setup.sh` and `teardown.sh`,
   plus a read-only `check.sh` that succeeds only when the component is ready. Setup must wait
   until it is ready.
2. List dependencies one per line in `requires`; do not call another component's scripts directly.
3. For shared resources such as a COO `UIPlugin`, let the owning component create the resource.
   Other components patch only their fields and reset them on teardown.

### Add a suite

1. Create `web/e2e/<suite>/requires` listing its cluster components, or leave it empty.
2. Add `readiness.setup.ts` to check resources through the console without modifying them, and
   put specs under `web/e2e/<suite>/**/*.e2e.spec.ts`.
