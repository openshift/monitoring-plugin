# alert-rule-details Specification

## Purpose

Defines how the Alert Management UI presents a single alert rule in a details side panel, including rule metadata, active alerts, the rule's metric timeline, and the YAML of the resource that defines it.

## Requirements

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

The details panel SHALL provide a read-only YAML tab only when the rule's owning resource is known and has been fetched from the cluster. The UI MUST NOT reconstruct the resource from rule data.

#### Scenario: Owning resource fetched
- **WHEN** the rule reports its owning resource and the user can read it
- **THEN** the panel offers the YAML tab

#### Scenario: Owning resource unavailable
- **WHEN** the rule reports no owning resource, the resource is still loading, or it cannot be fetched (for example forbidden or not found)
- **THEN** the panel does not render the YAML tab, and a `tab` parameter selecting it falls back to Details

### Requirement: YAML tab resource identity

The YAML tab MUST show the resource a user edits to change the rule: the `monitoring.openshift.io/v1` AlertingRule named by `openshift_io_alerting_rule_name` when the rule's PrometheusRule was generated by one, otherwise the `monitoring.coreos.com/v1` PrometheusRule named by `openshift_io_prometheus_rule_name`. Both resolve in the namespace from `openshift_io_prometheus_rule_namespace`.

#### Scenario: Rule generated by an AlertingRule
- **WHEN** the YAML tab is shown for a rule that reports an owning AlertingRule
- **THEN** the document is that AlertingRule as stored in the cluster

#### Scenario: Rule defined in a PrometheusRule
- **WHEN** the YAML tab is shown for a rule that reports no owning AlertingRule
- **THEN** the document is its PrometheusRule as stored in the cluster

### Requirement: YAML content

The YAML document MUST be the fetched resource unchanged except that `metadata.managedFields` is omitted, matching `oc get -o yaml`.

#### Scenario: Fetched resource in YAML
- **WHEN** the YAML tab is shown
- **THEN** the document contains the resource's `apiVersion`, `kind`, `metadata` (without `managedFields`), `spec`, and any other fields the cluster returned
