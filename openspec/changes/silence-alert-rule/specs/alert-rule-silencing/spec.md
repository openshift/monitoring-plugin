# Spec Delta

## Purpose

Let users prepare a silence from an alert rule in the v2 Alert rules table without waiting for an alert to fire or copying labels by hand.

## ADDED Requirements

### Requirement: Start a silence from an individual alert rule

The v2 Alert rules table SHALL offer a **Silence alert rule** row action that opens the existing v2 create-silence form for the invoked rule without creating a silence or changing the rule.

#### Scenario: Invoke the action on an inactive rule

- **GIVEN** the user has permission to create the silence and the rule has no active alerts
- **WHEN** the user selects **Silence alert rule** from that rule's row menu
- **THEN** the create-silence form opens for that rule even if other rows are selected
- **AND** no silence is created until the user submits the form

#### Scenario: Cancel from the form

- **WHEN** the user cancels after opening the form from a rule row in the same tab
- **THEN** the user returns to the originating Alert rules view with its URL-backed filters, sorting, and pagination intact

### Requirement: Prefill rule-level matchers

The form SHALL prefill literal equality matchers for the selected rule's name (as `alertname`, regardless of any configured `alertname` label) and nonempty static alert labels. The defaults MUST exclude empty values, template-valued labels, and known OpenShift rule-management metadata keys, but MUST retain other `openshift_io_` labels with nonempty static values. The defaults MUST NOT use labels from an individual alert instance or the table's filters.

#### Scenario: Rule has labels with special characters

- **GIVEN** a rule has `severity=warning` and `service=api & worker` and its active alert also has a `pod` label not present on the rule
- **WHEN** the user opens the create-silence form from that rule
- **THEN** the form contains exact matchers for `alertname`, `severity=warning`, and `service=api & worker`
- **AND** no `pod` or rule-management metadata matcher is prefilled

#### Scenario: Rule has custom, metadata, and empty labels

- **GIVEN** a rule has `openshift_io_custom=rule-identity`, `openshift_io_prometheus_rule_namespace=owner-project`, and an empty `region` label
- **WHEN** the user opens the create-silence form from that rule
- **THEN** the form prefills an exact matcher for `openshift_io_custom=rule-identity`
- **AND** no matcher is prefilled for `openshift_io_prometheus_rule_namespace` or `region`

#### Scenario: Rule has no alert labels

- **WHEN** the user opens the create-silence form from a rule with no alert labels
- **THEN** the form is prefilled with `alertname` using the rule's name

### Requirement: Respect silence creation access and namespace scope

The row action SHALL require the existing silence creation permissions for the target scope. For namespace-only access, it SHALL require a nonempty, static alert `namespace` label rather than assume that alerts use the namespace containing the rule resource or the currently selected project.

#### Scenario: Namespace-scoped silence

- **GIVEN** a namespace-scoped user can create silences for the rule's explicit alert namespace
- **WHEN** the user invokes the action
- **THEN** the form opens scoped to that namespace and uses its existing locked namespace control

#### Scenario: Permission or target scope is unavailable

- **WHEN** access checks are pending or denied, or namespace-only access is in effect and the alert `namespace` label is missing, empty, or templated
- **THEN** the action does not open the create-silence form
