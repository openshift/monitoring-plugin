# Spec Delta

## Purpose

Let users control the enablement of alert rules from the v2 Alert rules table and verify the outcome of changes to a selection.

## ADDED Requirements

### Requirement: Open bulk actions from the toolbar

The v2 Alert rules toolbar SHALL display an outlined, keyboard-accessible **Actions** dropdown immediately before **Create a new alert rule**, with a selected-rule count badge between the label and caret when the selection is nonempty. **Disable** SHALL be the only menu item. Opening or dismissing the menu SHALL NOT change rules. Choosing the available **Disable** item SHALL close the menu and open the confirmation dialog.

#### Scenario: Display the selected-rule count

- **WHEN** the user selects rules across one or more pages of the result set
- **THEN** the **Actions** badge shows the total number of checked rules, including any that are not eligible for disabling
- **AND** the count updates when the selection changes

#### Scenario: Open and dismiss the Actions menu

- **WHEN** the user opens **Actions** with a pointer or keyboard
- **THEN** the menu aligns with the start of the toggle and contains only the bold **Disable** label with the smaller, muted description **Stop the rule from running and sending alerts.** on the line beneath it
- **AND** pressing Escape or clicking outside dismisses the menu without opening the dialog or changing rules

#### Scenario: Choose Disable for an eligible selection

- **WHEN** the user activates **Disable** with a pointer or keyboard
- **THEN** the menu closes, focus moves to the confirmation dialog, and no rule changes before confirmation

### Requirement: Validate selection for bulk disable

**Disable** SHALL accept 1–100 platform rules if each row ID matches its `openshift_io_alert_rule_id` label and no rule is known to be disabled or GitOps-managed. The UI SHALL NOT require a particular ID format. **Actions** SHALL be disabled for an empty selection. For any other ineligible selection, the menu SHALL open, but **Disable** SHALL be unavailable for the whole selection and explain why to keyboard and pointer users.

#### Scenario: Select rules across pages

- **GIVEN** multiple eligible rules were checked on different pages of the same result set
- **WHEN** the user chooses **Disable** from the **Actions** menu
- **THEN** the confirmation covers all checked rules, not just those on the current page
- **AND** unchecked rules are not included

#### Scenario: Selection includes an ineligible rule

- **GIVEN** the selection contains an eligible rule and a user-workload rule, a known-disabled rule, a known GitOps-managed rule, or a rule whose `openshift_io_alert_rule_id` label is missing or differs from its row ID
- **WHEN** the user views the bulk action
- **THEN** **Disable** is unavailable with an explanation
- **AND** no rules are changed

#### Scenario: Selection is empty

- **WHEN** no rules are selected
- **THEN** the **Actions** toggle is disabled and its description prompts the user to select at least one rule
- **AND** the count badge is hidden and any open Actions menu closes

#### Scenario: Selection exceeds the request limit

- **WHEN** more than 100 rules are selected
- **THEN** the **Actions** menu can open, but **Disable** is unavailable and explains the selection limit

### Requirement: Confirm before disabling rules

The UI SHALL show the count and identity of the rules to be disabled and warn that they will no longer send alert notifications while disabled. The dialog SHALL offer a count-aware **Disable** confirmation and a cancel action, and SHALL NOT offer **Silence instead**, regardless of the number of rules selected.

#### Scenario: Review or cancel a disable

- **WHEN** the user opens the dialog for an eligible selection
- **THEN** the dialog shows the mockup's title **Disable alert rules?** and subtitle **Stop the rule from running altogether.**
- **AND** it asks **Are you sure you want to disable {{count}} selected alert rules?**, using singular wording for one rule, and warns about lost notifications and undetected issues
- **AND** it lists each selected rule by name and severity, with rule details available to distinguish rules with the same name
- **AND** merely opening, cancelling, or dismissing the dialog does not change any rule or create a silence

#### Scenario: Confirm a disable

- **WHEN** the user confirms the reviewed selection
- **THEN** the system attempts to disable exactly those rules without editing labels, changing classification, or creating silences
- **AND** repeated confirmation is prevented while the request is pending

### Requirement: Report bulk disable outcomes accurately

The UI SHALL distinguish confirmed successes, per-rule failures, and request-level errors. It SHALL refresh rules and active alerts after a confirmed change and SHALL NOT automatically retry an unsuccessful or unconfirmed request.

#### Scenario: All rules are disabled successfully

- **WHEN** the API confirms every selected rule was disabled
- **THEN** the dialog closes automatically, a success toast reports the number disabled, and those rules are removed from the selection
- **AND** the table and alerts use refreshed data rather than assuming that the rule rows disappear or always report an explicit Disabled state

#### Scenario: Some rules fail

- **WHEN** the API confirms at least one success and reports one or more per-rule failures
- **THEN** the dialog stays open without a success toast, reports separate success and failure counts and identifies the failed rules with their error messages when available
- **AND** only the confirmed successes are removed from the selection and the successful changes are not rolled back

#### Scenario: No rules are confirmed disabled

- **WHEN** the request fails or every rule reports failure
- **THEN** the UI shows the applicable request-level or per-rule errors, without announcing success or clearing the selection as though it succeeded
- **AND** any new attempt requires explicit confirmation
