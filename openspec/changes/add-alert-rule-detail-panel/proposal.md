# Proposal

## Why

The Alert Management API (v2) rules page has no alert rule detail surface. Existing links from the alerts table ("View alert rule") and the alert details panel ("Alert rule") navigate to `/monitoring/v2/management/alertrules?alertRuleID=<id>`, but the page ignores the parameter, so users hit a dead end. Older builds route the same intent to the legacy `/monitoring/alertrules/:id` page, which is visually and structurally inconsistent with v2 and is missing scope, component, and PrometheusRule.

## What Changes

- Add an alert rule detail side panel to the v2 alert rules page, matching the OU-1672 Figma drawer.
- Open the panel when `alertRuleID` is present in the rules page URL, and when a rule name is selected in the rules table.
- **Details tab**: name, description, source, alert scope, component, labels, severity, expression, `for`, summary, runbook, PrometheusRule.
- **Active alerts tab**: alerts timeline for the rule expression and a list of the rule's active alerts that links to v2 alert details.
- **YAML tab**: read-only YAML for the rule as an `AlertingRule` (platform rules) or `PrometheusRule` (user rules), including owning resource metadata, rule group, and the alert expression, duration, labels, and annotations.
- Expose the PrometheusRule name, owning AlertingRule name, rule group name, and display-safe (non-metadata) rule labels from the rule mapping instead of reading internal metadata labels in the UI.
- Deliver in three PRs: (1) panel shell, URL/selection wiring, and Details tab; (2) Active alerts tab; (3) YAML tab.
- Note: OU-1672 marks YAML as not needed for MVP; the YAML tab is included here by explicit product decision.
- Out of scope: edit/duplicate/delete actions, YAML download, changes to the legacy rule details page, and prototype-only multi-cluster fields (target clusters, notifications, receivers, creation history).

## Capabilities

### New Capabilities

- `alert-management/alert-rule-details`: Alert rule detail side panel behavior in the Alert Management UI: how it opens and closes, which rule fields it presents, how it shows a rule's active alerts and timeline, and how it renders the rule as YAML.

### Modified Capabilities

None.

## Impact

- `web/src/features/alert-management-api/pages/rules-page/` — read the selected rule, open the side panel, make the rule name a link.
- `web/src/features/alert-management-api/pages/rule-details/` — new panel, Details tab, Active alerts tab, YAML tab.
- `web/src/features/alert-management-api/utils/` and `types/types.ts` — PrometheusRule/AlertingRule identity, rule group, display labels, and YAML generation.
- `web/src/features/alert-management-api/tests/fixtures/` — PrometheusRule and AlertingRule metadata labels and rule group names in mock responses.
- Existing URL helpers in `utils/urls.ts` are reused. YAML uses the existing `js-yaml` dependency; no backend or API schema changes.
