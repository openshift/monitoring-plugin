# Spec Delta

## Purpose

Defines how the Alert Management UI presents a single alert rule in a details side panel, including rule metadata, active alerts, the rule's metric timeline, and its YAML representation.

## ADDED Requirements

### Requirement: Open rule details from the rules page URL

The alert rules page SHALL open an alert rule details panel for the rule identified by the `alertRuleID` query parameter. Closing the panel SHALL remove rule-selection parameters and preserve the current list query state (filters, sort, columns, pagination).

#### Scenario: Rule ID in the URL
- **WHEN** the rules page URL contains `alertRuleID` matching a loaded rule
- **THEN** the details panel opens and presents that rule

#### Scenario: Unknown rule ID
- **WHEN** `alertRuleID` does not match any loaded rule after rules finish loading
- **THEN** no panel is shown, the user is warned that the rule was not found, and `alertRuleID` is removed from the URL

#### Scenario: Close the panel
- **WHEN** the user closes the details panel
- **THEN** the panel closes and the rules list keeps its filters, sort, columns, and pagination

### Requirement: Open rule details from the rules table

Selecting a rule name in the rules table SHALL open that rule's details panel without discarding the current list query state.

#### Scenario: Select a rule
- **WHEN** the user selects a rule name in the rules table
- **THEN** `alertRuleID` is set for that rule and the details panel opens

### Requirement: Details tab content

The Details tab SHALL present name, description, source, alert scope, component, labels, severity, expression, `for`, summary, runbook, dashboards, and PrometheusRule for the selected rule. The PrometheusRule value MUST include the rule namespace when known. Labels MUST exclude internal metadata labels (`alertname` and labels prefixed with `openshift_io_`). Optional annotation fields MUST be omitted when absent.

#### Scenario: Full rule
- **WHEN** a rule has annotations and a PrometheusRule label
- **THEN** description, summary, runbook, and PrometheusRule are displayed with the rule's name, source, scope, component, labels, severity, expression, and `for` duration

#### Scenario: Missing annotations
- **WHEN** a rule has no `description`, `summary`, or `runbook_url` annotation
- **THEN** those fields are not rendered and the remaining fields still display

#### Scenario: Metadata labels
- **WHEN** a rule carries internal metadata labels such as `openshift_io_alert_rule_component` or `alertname`
- **THEN** the Labels field shows only non-metadata rule labels

### Requirement: Active alerts tab

The details panel SHALL provide an Active alerts tab, with the Details tab selected by default. The Active alerts tab SHALL show the rule's active alerts as an expandable list of alert rows, all collapsed on first render. Expanding a row SHALL reveal the alert's name, active since, state, value, resource when reported, and a link to that alert's details in the alerts page.

#### Scenario: Rule has active alerts
- **WHEN** the selected rule has active alerts
- **THEN** the Active alerts tab lists them by description, each collapsed, and expanding one shows its name, active since, state, value, and resource, plus a "View alert details" link to that alert

#### Scenario: Multiple expanded alerts
- **WHEN** the user expands more than one alert
- **THEN** each expanded alert keeps its own content visible independently

#### Scenario: Rule has no active alerts
- **WHEN** the selected rule has no active alerts
- **THEN** the Active alerts tab shows an empty state

#### Scenario: Active alerts tab selection
- **WHEN** the user selects the Active alerts tab
- **THEN** the selected tab is reflected in the URL and restored when the page is reloaded

### Requirement: Rule timeline

The Active alerts tab SHALL render a metric timeline for the rule expression using the existing query browser behavior, covering a time window derived from the rule's `for` duration.

#### Scenario: Timeline for a rule
- **WHEN** the Active alerts tab is shown for a rule with an expression and duration
- **THEN** the timeline queries that expression and spans at least the rule's configured duration

### Requirement: YAML tab availability

The details panel SHALL always provide a read-only YAML tab. When the rule's owning resource cannot be determined, the tab MUST show an explicit warning alongside the YAML.

#### Scenario: Unknown owning resource
- **WHEN** a non-platform rule reports no owning PrometheusRule name
- **THEN** the YAML tab shows a warning that the owning PrometheusRule could not be determined, and the document omits `metadata.name`

#### Scenario: Known owning resource
- **WHEN** the rule's owning resource is known (always true for platform rules)
- **THEN** the YAML tab shows no warning

### Requirement: YAML tab resource identity

Platform rules MUST render as a `monitoring.openshift.io/v1` AlertingRule in `openshift-monitoring`, named after the owning AlertingRule or `platform-alert-rules` when none is reported. User rules MUST render as a `monitoring.coreos.com/v1` PrometheusRule using the rule's reported PrometheusRule name and namespace; when it is not reported the document omits `metadata.name` and carries a warning.

#### Scenario: Platform rule YAML
- **WHEN** the YAML tab is shown for a platform rule
- **THEN** the document is an AlertingRule whose metadata uses the owning AlertingRule name

#### Scenario: User rule YAML
- **WHEN** the YAML tab is shown for a user rule
- **THEN** the document is a PrometheusRule whose metadata name and namespace come from the rule's PrometheusRule metadata

### Requirement: YAML rule content

The YAML document MUST contain the rule in a group whose name is the group reported by the rule source, falling back to `platform-alert-rules` or `user-defined-rules` by source. The rule MUST include its alert name, expression, `for` duration, user labels (excluding `alertname` and `openshift_io_*`), and annotations.

#### Scenario: Rule fields in YAML
- **WHEN** the YAML tab is shown for a rule with labels and annotations
- **THEN** the rule entry contains `alert`, `expr`, `for`, the non-metadata labels, and the annotations

#### Scenario: Keep firing duration
- **WHEN** the YAML tab is shown for a non-platform rule that reports a keep-firing duration
- **THEN** the rule entry contains `keep_firing_for`, and platform rules never include it

#### Scenario: Sub-second duration
- **WHEN** the rule's `for` or keep-firing duration is below one second
- **THEN** the rule entry renders it in milliseconds (for example `500ms`)

#### Scenario: Group fallback
- **WHEN** the rule source does not report a group name
- **THEN** the generated rule uses the default group for its source
