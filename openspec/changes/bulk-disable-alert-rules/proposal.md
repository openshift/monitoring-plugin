# Proposal

## Why

The v2 Alert rules table supports row selection, but users cannot disable selected rules together. [OU-1677](https://redhat.atlassian.net/browse/OU-1677) adds a confirmation step so users can review the affected rules before suppressing their alert notifications.

## What Changes

- Replace the Alert rules toolbar's placeholder button with an outlined **Actions** dropdown that shows the selected-rule count. Match the mockup's descriptive **Disable** item, the only item in this change. It opens a confirmation dialog that shows a warning, the selected rules, and their count. No changes are made until the user confirms.
- Reuse the bulk dialog introduced by [OU-1681](https://redhat.atlassian.net/browse/OU-1681) and the existing platform-rule disable API. Explain when the selection cannot be submitted, distinguish successes from per-rule failures, and refresh the affected data.
- Omit **Silence instead** for all selections. It can be revisited once a bulk silence action exists. Bulk editing, deletion, restoration, and changes to individual row actions are out of scope.

## Capabilities

### New Capabilities

- `alert-rule-enablement`: Manage alert-rule enablement from the v2 Alert rules table, starting with disabling selected rules in bulk.

### Modified Capabilities

None.

## Impact

- v2 Alert rules page, shared bulk-action dialog components, and localized UI text.
- Existing Alert Management API bulk `PATCH /api/v1/alerting/rules`, generated mutation client, and rules/alerts queries. No backend, API schema, or feature flag changes.
