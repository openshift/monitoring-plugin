# Spec Delta

## Purpose

Defines how the browser e2e suite runs: against which consoles, how it authenticates, how it checks and owns test data, and the conventions and tooling versions it shares with component tests and CI.

## ADDED Requirements

### Requirement: One command for every target
The e2e suite SHALL run with one command whose behavior depends only on environment configuration. The console URL SHALL come from `E2E_BASE_URL`, and the same specs SHALL run against a local console and a remote cluster console.

#### Scenario: Local console
- **WHEN** `E2E_BASE_URL` points at a local console started from this repository and the e2e command runs
- **THEN** the specs run against the plugin built from the working tree

#### Scenario: Remote console
- **WHEN** `E2E_BASE_URL` points at a cluster console URL and the e2e command runs
- **THEN** the same specs run against that console and its deployed plugin

### Requirement: Local servers start on demand
When the target is a local console, the e2e command SHALL reuse an already running local console and plugin dev server, or start them when they are not running. When the target is remote, it SHALL NOT start any local server.

#### Scenario: Servers already running
- **WHEN** the local console and plugin dev server are running and the e2e command targets them
- **THEN** the suite uses them without starting new processes

#### Scenario: Remote target
- **WHEN** the e2e command targets a remote console
- **THEN** no local server is started

### Requirement: Auth mode is detected from the console
The suite SHALL detect whether the target console has authentication disabled. With auth disabled it SHALL skip login. Otherwise it SHALL log in once per user through the console's login UI, before the specs, and reuse that session in the specs.

#### Scenario: Auth disabled
- **WHEN** the target console reports that authentication is disabled
- **THEN** no login is attempted and the specs run

#### Scenario: UI login
- **WHEN** the target console requires login and `E2E_LOGIN_IDP` and `E2E_LOGIN_USERS` are set
- **THEN** the suite selects the identity provider when a chooser is shown, logs in with the first user, and the specs start already logged in

#### Scenario: Login fails
- **WHEN** the console requires login and the credentials are missing or rejected
- **THEN** the run stops before any spec, with a message naming the missing variable or the failed login

### Requirement: User credentials format
`E2E_LOGIN_USERS` SHALL be a comma-separated list of `username:password` pairs, the format the CI `idp-htpasswd` step writes, so that later scenarios can select users by position.

#### Scenario: Several users
- **WHEN** `E2E_LOGIN_USERS` is `kubeadmin:pw1,testuser-1:pw2`
- **THEN** the first user is `kubeadmin` and the second is `testuser-1`

### Requirement: Suites run as separate projects
Each e2e suite SHALL run as its own project, named like the suite's directory under `web/e2e/`, which also holds the suite's `requires` file. When `E2E_SUITES` is set, only the named suites SHALL run. When it is unset, every suite SHALL run.

#### Scenario: One suite selected
- **WHEN** the e2e command runs with `E2E_SUITES=monitoring`
- **THEN** only monitoring specs run, and only the monitoring readiness check runs

#### Scenario: Unknown suite
- **WHEN** `E2E_SUITES` names a suite that does not exist
- **THEN** the run stops before any spec and lists the available suites

### Requirement: Readiness check before specs
Before running a suite's specs, the runner SHALL verify through the console that the resources of that suite are in place, such as its fixture alerts firing. It SHALL check only the suites being run, and SHALL NOT create, change or delete cluster resources.

#### Scenario: Suite not prepared
- **WHEN** the monitoring fixture alerts are not present on the target cluster and the monitoring suite runs
- **THEN** the run stops before any monitoring spec, naming the missing alerts and `make e2e-setup E2E_SUITES=monitoring`

#### Scenario: Suite prepared
- **WHEN** every fixture alert of the monitoring suite is firing
- **THEN** the monitoring specs run

#### Scenario: Other suites not prepared
- **WHEN** only the monitoring suite runs and another suite's resources are missing
- **THEN** the monitoring specs run

### Requirement: Per-test data is isolated and cleaned up
Data a test creates through the UI or console APIs, such as silences, SHALL belong to that test and SHALL be removed after it, whether the test passes or fails. Tests SHALL NOT depend on data created by another test.

#### Scenario: Failed test
- **WHEN** a test that created a silence fails midway
- **THEN** that silence is expired after the test, and the next test starts without it

#### Scenario: Running one test alone
- **WHEN** any single test runs on its own
- **THEN** it passes or fails on its own behavior, without needing another test to run first

### Requirement: Specs act and assert through the UI
A spec SHALL perform the behavior under test, and check its outcome, through the console UI, including creating the data it works on when the UI can create it. Cleanup, and preconditions the UI cannot create, SHALL go through fixtures that use console APIs. Specs SHALL NOT send API requests themselves.

#### Scenario: Data the UI can create
- **WHEN** a test needs an active silence before editing or expiring it
- **THEN** the test creates the silence through the silence form, in the same test

#### Scenario: Cleanup through a fixture
- **WHEN** a test that created a silence through the UI ends, passing or failing
- **THEN** a fixture expires the silence through the console API

#### Scenario: API request in a spec
- **WHEN** a spec file sends a request with `page.request` or the `request` fixture
- **THEN** `npm run lint` fails at that line

### Requirement: Tests run in parallel
The suite SHALL support running tests in parallel workers without interference. Tests that change shared cluster state, such as Alertmanager silences, SHALL be grouped so they run one after another in one worker.

#### Scenario: Parallel run
- **WHEN** the suite runs with more than one worker
- **THEN** results match a single-worker run

#### Scenario: Shared-state tests
- **WHEN** the suite runs with more than one worker
- **THEN** the silence tests still run one after another

### Requirement: Stable selectors and no fixed waits
Specs and page objects SHALL locate elements by `data-test` attributes, accessible roles, labels or text, and SHALL NOT use CSS class selectors, fixed-duration waits, or forced clicks. A lint check SHALL reject fixed-duration waits and forced clicks.

#### Scenario: Fixed wait added
- **WHEN** a spec or page object adds a fixed-duration wait or a forced click
- **THEN** the e2e lint fails, naming the file and line

### Requirement: E2E code is type-checked and linted
The e2e code SHALL have its own TypeScript and ESLint scope, and both checks SHALL run in the pre-push hook and in `make lint-frontend`.

#### Scenario: Type error in a spec
- **WHEN** an e2e spec has a type error
- **THEN** the pre-push hook fails

### Requirement: One Playwright version for e2e, component tests and CI
The e2e runner and the component-test browser provider SHALL use the same pinned Playwright version, declared once in `web/package.json`. The CI test image SHALL install its browser through that version and SHALL NOT pin a Playwright version of its own.

#### Scenario: Version bump
- **WHEN** the Playwright version in `web/package.json` changes
- **THEN** e2e, component tests and the CI image all use the new version, and no other file needs a version change

#### Scenario: Component tests in the CI image
- **WHEN** the CI test image is built and component tests run inside it
- **THEN** they pass with the pinned browser

### Requirement: E2E tests run in the CI test image
The suite SHALL run inside the CI test image (`Dockerfile.test`) against a cluster console with UI login, using the browser installed in the image. A `make` target SHALL build the image and another SHALL run selected suites in it, writing the report and failure artifacts to the working tree.

#### Scenario: Run in the image
- **WHEN** the suite's components are set up and the user runs `make test-e2e-image` with `E2E_SUITES`, `E2E_BASE_URL` and `E2E_LOGIN_USERS`
- **THEN** the suite runs inside the image with CI settings, and `web/playwright-report/` holds the report

#### Scenario: Missing console URL
- **WHEN** `make test-e2e-image` runs without `E2E_BASE_URL`
- **THEN** it fails before starting a container, asking for the cluster console URL
