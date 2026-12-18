# Spec Delta

## Purpose

Lists the monitoring user flows the e2e suite verifies against a real cluster: flows that cross pages or depend on real Alertmanager and Prometheus state, which component tests cannot cover.

## ADDED Requirements

### Requirement: Silence scenarios own their alerts and run one after another
Every e2e scenario that changes the silence state of an alert SHALL use a fixture alert that no other scenario uses, and the silence scenarios SHALL run one after another, because they change shared Alertmanager state.

#### Scenario: Silence scenarios in one run
- **WHEN** the silence lifecycle and rule-page scenarios run
- **THEN** they run sequentially in one worker, and each one sees only its own alert change state

### Requirement: Silence lifecycle through the UI
The e2e suite SHALL verify, in one test and through the UI only, that a user can create a silence for a firing alert, edit it, and expire it, and that the alert's state follows. The test SHALL NOT create the silence through an API.

#### Scenario: Create, edit and expire
- **WHEN** the user filters the alerts list to the lifecycle fixture alert, opens Silence alert, and submits the prefilled form
- **THEN** the silence details page shows an active silence, and the alert details show the alert as silenced
- **WHEN** the user returns to the silence, edits its comment and saves
- **THEN** the silence details page shows the new comment
- **WHEN** the user expires the silence from its details page
- **THEN** the silence is shown as expired, and the alert is listed as firing on the Alerting page

### Requirement: Silence from the alerting rule page
The e2e suite SHALL verify that a user can silence an alert from its alerting rule details page.

#### Scenario: Silence from rule details
- **WHEN** the user opens the alerting rule of its fixture alert and chooses Silence alert
- **THEN** the silence form is prefilled with matchers for that alert, and submitting it creates an active silence

### Requirement: Alert to Metrics navigation
The e2e suite SHALL verify the path from an alert to its query: alert details, alerting rule details, and Inspect, which opens the Metrics page with the rule's expression.

#### Scenario: Inspect an alert's expression
- **WHEN** the user opens the navigation fixture alert, follows its alerting rule link, returns to the alert, and chooses Inspect
- **THEN** the Metrics page opens with the rule's expression in the query input

### Requirement: Console navigation into monitoring
The e2e suite SHALL verify that the console's navigation reaches every monitoring page and that console pages outside the plugin link into it.

#### Scenario: Observe menu
- **WHEN** the user opens each Observe menu item in turn (Alerting, Metrics, Dashboards, Targets) and the Silences tab
- **THEN** each page loads with its expected title

#### Scenario: Overview status card
- **WHEN** the user chooses View alerts in the Overview page's status card
- **THEN** the Alerting page opens

#### Scenario: Overview cluster utilization
- **WHEN** the user opens the CPU utilization link on the Overview page
- **THEN** the Metrics page opens with a project selector

### Requirement: Pages open from a direct URL
Monitoring pages SHALL render when opened directly from their URL, as from a bookmark or a shared link, including before the console has registered the plugin's state. The e2e suite SHALL open pages by URL where a flow starts on them.

#### Scenario: Filtered alerts list from a link
- **WHEN** the user opens the Alerting page URL with an alert name filter in a new page load
- **THEN** the alerts list shows that alert

### Requirement: Dashboards show cluster data
The e2e suite SHALL verify that a dashboard shipped with OpenShift renders data from the cluster's Prometheus, and that a panel's Inspect link opens its query on the Metrics page.

#### Scenario: Panel data and Inspect
- **WHEN** the user selects the Kubernetes / Compute Resources / Cluster dashboard on the Dashboards page
- **THEN** its CPU Usage panel draws a chart instead of the "No datapoints found" message
- **WHEN** the user chooses Inspect on that panel
- **THEN** the Metrics page opens with the panel's query in the query input, and draws a chart

### Requirement: Namespace scoping
The e2e suite SHALL verify that selecting a namespace limits the alerts shown to that namespace.

#### Scenario: Select the fixture namespace
- **WHEN** the user selects the fixture namespace on the Alerting page
- **THEN** only alerts from that namespace are listed, and the fixture alerts are among them
