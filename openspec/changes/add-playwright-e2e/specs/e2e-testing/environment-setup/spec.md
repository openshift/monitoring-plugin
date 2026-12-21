# Spec Delta

## Purpose

Brings an OpenShift cluster into a known state through reusable shell components that developers, CI and other tools run independently of any test runner. E2E suites declare the components they need, so only the components of the selected suites are created.

## ADDED Requirements

### Requirement: Components are selected by name
The cluster setup, check and teardown commands SHALL act only on the components named in `CLUSTER_COMPONENTS` (space-separated), and SHALL NOT need any test runner or e2e setting.

#### Scenario: One component
- **WHEN** the setup command runs with `CLUSTER_COMPONENTS=alert-fixtures`
- **THEN** only the alert-fixtures component is set up

#### Scenario: Unknown component
- **WHEN** `CLUSTER_COMPONENTS` names a component that does not exist
- **THEN** the command exits non-zero before changing anything and lists the available components

#### Scenario: No component selected
- **WHEN** the setup command runs with `CLUSTER_COMPONENTS` empty or unset
- **THEN** the command exits non-zero before changing anything and lists the available components

### Requirement: Components declare their dependencies
A component SHALL list the components it needs in a `requires` file. Setup SHALL set up the selected components and everything they require, dependencies first, each once. Components SHALL NOT run another component's scripts directly.

#### Scenario: Shared dependency
- **GIVEN** two components that both require a third
- **WHEN** both are selected for setup
- **THEN** the third component is set up once, before either of them

#### Scenario: Missing or circular dependency
- **WHEN** a `requires` file names an unknown component, or the dependencies form a cycle
- **THEN** setup exits non-zero before changing anything, naming the unknown component or the cycle

### Requirement: Suites select the components they need
Each e2e suite SHALL list the components its specs need in `web/e2e/<suite>/requires`. The e2e setup and teardown commands SHALL act on the components required by the suites named in `E2E_SUITES`, and SHALL NOT act on components that no selected suite requires.

#### Scenario: Suites sharing components
- **WHEN** e2e setup runs for two suites whose components require the same dependency
- **THEN** the components of both suites and the shared dependency are each set up once

#### Scenario: Unknown suite
- **WHEN** `E2E_SUITES` names a suite that does not exist
- **THEN** the command exits non-zero before changing anything and lists the available suites

#### Scenario: No suite selected
- **WHEN** e2e setup runs with `E2E_SUITES` empty or unset
- **THEN** the command exits non-zero before changing anything and lists the available suites

### Requirement: Readiness can be checked without changes
Each component SHALL provide a check that reports whether it is ready without changing the cluster. The check command SHALL check the selected components and their dependencies, and SHALL exit non-zero naming the components that are not ready.

#### Scenario: Not set up
- **WHEN** the check command runs for a component that has not been set up
- **THEN** it exits non-zero, naming that component, and the cluster is unchanged

### Requirement: Alert fixtures component
The `alert-fixtures` component SHALL create a dedicated namespace that the platform monitoring stack watches, and SHALL apply one alerting rule per e2e scenario, each with a fixed, documented alert name. Its setup SHALL return only after every fixture alert is firing.

#### Scenario: Fresh cluster
- **WHEN** a user with cluster-admin access sets up `alert-fixtures` on a cluster that has none of its resources
- **THEN** the namespace and rules exist, every fixture alert is firing, and the command exits 0

#### Scenario: Alerts do not fire in time
- **WHEN** a fixture alert is not firing within the setup timeout
- **THEN** the command exits non-zero and names the alerts that are not firing

### Requirement: Setup is idempotent
Setting up a component that is already set up SHALL succeed without errors and SHALL leave a single copy of each of its resources.

#### Scenario: Repeated setup
- **WHEN** setup for the same component runs twice in a row
- **THEN** both runs exit 0 and each resource exists once

### Requirement: Teardown removes only the named components
Teardown SHALL remove every resource the named components created, in reverse order, and SHALL succeed when those resources are already gone. It SHALL leave the components they depend on in place. E2E teardown SHALL remove only the components the selected suites require directly.

#### Scenario: Teardown after setup
- **WHEN** teardown runs for `alert-fixtures` after its setup
- **THEN** the fixture namespace and rules no longer exist

#### Scenario: Teardown keeps dependencies
- **WHEN** a component that requires another is torn down
- **THEN** the component it requires still exists

#### Scenario: Teardown on a clean cluster
- **WHEN** teardown runs for a component whose resources do not exist
- **THEN** it exits 0

### Requirement: Setup targets the cluster from the environment
The cluster and e2e commands SHALL act on the cluster selected by the standard kubeconfig environment (`KUBECONFIG` or the current `oc` context).

#### Scenario: Explicit kubeconfig
- **WHEN** `KUBECONFIG` points at a test cluster and setup runs
- **THEN** the selected components are set up on that cluster

#### Scenario: Not logged in
- **WHEN** no cluster credentials are available
- **THEN** the command exits non-zero with a message saying it cannot reach a cluster, before changing anything

### Requirement: Setup scripts pass shell lint
Every cluster and e2e script, including each component's, SHALL pass the repository's shell lint and SHALL NOT be listed in the shell-lint baseline.

#### Scenario: Lint check
- **WHEN** `make lint-shell` runs
- **THEN** the cluster and e2e scripts are checked and pass
