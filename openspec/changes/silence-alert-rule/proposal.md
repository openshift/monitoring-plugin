# Proposal

## Why

To make managing alerts easier the new v2 Alert Rules table should allow a user to silence all alerts coming from it's rule without needing to manually create one or wait for a firing alert.

## What Changes

- Make **Silence alert rule** in an individual row's action menu open the existing v2 create-silence form.
- Prefill exact matchers from the rule's name and nonempty static alert labels, excluding rule-management metadata.
- Preserve the existing silence permission checks, namespace handling, and explicit submission. Cancel after in-app navigation returns to the originating Alert rules view.

## Capabilities

### New Capabilities

- `alert-rule-silencing`: Open a prefilled silence form from an individual row in the v2 Alert rules table.

### Modified Capabilities

## Impact

- Frontend only, in the monitoring-plugin's v2 Alert Management API UI (`web/src/features/alert-management-api/`).
- Reuses the existing v2 silence route and form.
