# Design

## Context

See `proposal.md` — Why. The v2 rules page (`pages/rules-page/RulesPage.tsx`) already fetches alerting rules through `useAlertManagementData` and maps them with `toManagedRule`. The alerts page already implements the side panel pattern: `PageWithSidepanel` + a URL-driven selection hook (`useAlertDetailsSidebar`) + a tabbed panel (`AlertDetailsPanel`). URL helpers in `utils/urls.ts` already produce `alertRuleID` links, and two existing links (alerts table actions, alert details "Alert rule") already target them.

Constraints that shape the design:

- `eslint-rules/import-boundary-zones.ts` forbids a page in `pages/**` from importing another `*-page` directory (e.g. `alerts-page`, `rules-page`). Shared helpers must live in feature `utils/`, `components/`, or `shared/`.
- Rule labels carry metadata (`openshift_io_prometheus_rule_name`, `openshift_io_alerting_rule_name`, `openshift_io_alert_rule_*`) that must not be shown as user labels.
- The rules API returns normalized rule objects, not the resource text. The YAML tab must show the real owning resource, because users copy, edit, and apply it or use it to adjust GitOps sources. `js-yaml` is already a dependency.
- No backend or API schema changes are needed. The YAML tab reads the owning CR through the console's Kubernetes proxy under the user's RBAC.

## Goals / Non-Goals

**Goals:**

- A drawer that opens from `alertRuleID` and from the rules table, reusing the existing side panel behavior.
- Details content that matches the Figma field set and ordering.
- Active alerts tab with the rule timeline and the rule's current alerts.
- Read-only YAML tab for platform and user rules.
- URL state that survives reload and preserves list state.

**Non-Goals:**

- YAML download, edit/duplicate/delete/silence actions, legacy rule details page changes.
- Full-row click navigation (the Name cell is the link, matching the alerts table).
- Multi-cluster prototype fields (target clusters, notifications, receivers, history).

## Decisions

### Side panel, not a route

Reuse `PageWithSidepanel` inside `RulesPage`, mirroring `AlertsPage`:

```text
PageWithSidepanel(isOpen=selectedRule)
└── PageSection
    └── PageWithFilters
        └── Panel (rules table)
```

Alternative: a dedicated route. Rejected: OU-1672 requires a sidebar opened by a query parameter on the list page; a route would also lose list state.

### Selection state and lookup

- `pages/rules-page/hooks/useRuleDetailsSidebar.ts`, modeled on `useAlertDetailsSidebar`.
- Reads `QueryParams.AlertRuleID` via `useSearchParams`, looks up the rule in the unfiltered `managedRules` list (not the filtered/paginated rows), so changing filters never closes the panel.
- Takes `rules: ManagedRule[] | undefined`; `undefined` means rules are still loading and suppresses the unknown-rule warning, matching `useAlertDetailsSidebar`'s `!!alerts` guard. Pass `data ? managedRules : undefined`, not the `[]` default used for filtering.
- If a rule ID is present but unmatched after data loads, show a warning toast and remove `alertRuleID`, `alertID`, and `tab` (replace navigation).
- Closing removes the same three parameters. Other params (filters, sort, columns, page) are untouched.
- Rule identity uses `ManagedRule.id`, which `combine-management-data` already normalizes to the backend `openshift_io_alert_rule_id` with the legacy rule id as fallback.

### Table links preserve list state

Use `getAlertRuleDetailsSearch(location.search, rule)` from `utils/urls.ts` for the in-page Name link, so filters/sort/columns/page stay in the URL. Keep `getAlertRuleDetailsUrl(rule)` for cross-page links (alerts table, alert details). Wrap the name cell in `Link` inside `RulesTable`; keep sorting and filtering by `rule.name`.

### Details data exposure

- Add `prometheusRuleName` to `ManagedRule`, set in `toManagedRule` from `labels.openshift_io_prometheus_rule_name` (empty when absent).
- Add `features/alert-management-api/utils/rule-labels.ts` exporting `getRuleDisplayLabels(labels)`; it strips `alertname` and `openshift_io_*`. `rules-page/utils/rules.ts` reuses it for `getRuleLabelValues` so table filters and the panel cannot diverge. The `prometheus` label is retained (same semantics as today's filters).
- Update `tests/fixtures/mock-responses.ts` to add `openshift_io_prometheus_rule_name`.

### Panel structure

```text
pages/rule-details/
├── RuleDetailsPanel.tsx
├── components/
│   ├── RuleDetailsTab.tsx
│   ├── RuleActiveAlertsTab.tsx
│   └── RuleYamlTab.tsx
└── utils/
    └── rule-yaml.ts
```

- The panel renders `Tabs` with `useDetailsTabState(3)`. Tab order: Details (default), Active alerts, YAML; the selected tab is persisted in the URL.
- Panel title: "Alert rule details".
- `DetailsField` is shared with the alert panel and lives in `components/details/DetailsField.tsx`.
- Field order (Figma, with ticket fields slotted next to related content):

| Field          | Source                              | Notes                                                  |
| -------------- | ----------------------------------- | ------------------------------------------------------ |
| Name           | `rule.name`                         | `ResourceIcon` + name, like the rules table            |
| Description    | `annotations.description`           | hidden when absent                                     |
| Summary        | `annotations.summary`               | hidden when absent                                     |
| Source         | `rule.source`                       | `getSourceKey(startCase(...), t)`                      |
| Alert scope    | `rule.scope`                        | translated `Cluster` / `Namespace`                     |
| Component      | `rule.component`                    | plain value; label text "Component" per Figma          |
| Labels         | `getRuleDisplayLabels(rule.labels)` | `Labels` component                                     |
| Severity       | `rule.severity`                     | `SeverityBadge`                                        |
| Expression     | `rule.query`                        | `CodeBlock`; no Inspect link in v2                     |
| For            | `rule.duration`                     | `formatPrometheusDuration(duration * 1000)`; `0` → `-` |
| Runbook        | `annotations.runbook_url`           | `ExternalLink`; hidden when absent                     |
| PrometheusRule | `rule.prometheusRuleName`           | hidden when empty                                      |

- `For` follows the repository's Prometheus duration formatting (`1m`) rather than the mock's prose (`60 seconds`); the mock value is illustrative and the existing legacy page uses the same formatter.

### Reuse inventory

No existing higher-level alert-rule details component exists: the legacy full-page details and the v2 alert panel are the nearest, and only their primitives transfer. Use these instead of writing new equivalents:

| Existing component / helper                                             | Reused for                                        | Action                                                                                                         |
| ----------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `components/layout/PageWithSidepanel` + `DataTestIDs.PageWithSidepanel` | Drawer layout, backdrop, close, resize            | Reuse as-is                                                                                                    |
| `hooks/useDetailsTabState`                                              | Tab selection persisted in the URL                | Reuse as-is                                                                                                    |
| `DetailsField` (currently under `pages/alert-details/details-tab/`)     | Label/value rows                                  | Move to `components/details/DetailsField.tsx`; update the alert panel import                                   |
| `AlertDetailsPanel`                                                     | Tabbed panel structure                            | Mirror its structure; do not generalize (different content and tab counts)                                     |
| `AlertGraph` (wraps `QueryBrowser`)                                     | Rule timeline                                     | Reuse as-is; it already owns timespan/poll controls, so do not add `TimeRangeSelect` or `DropdownPollInterval` |
| `TimelineTab` (currently under `pages/alert-details/timeline-tab/`)     | Timeline layout shared by both panels             | Generalize and move to `components/timeline/TimelineTab.tsx`                                                   |
| `Labels`                                                                | Labels field                                      | Reuse as-is                                                                                                    |
| `SeverityBadge`                                                         | Severity field                                    | Reuse as-is                                                                                                    |
| `ExternalLink` / `LinkifyExternal`                                      | Runbook link and linkified description/summary    | Reuse; do not use legacy `PrometheusTemplate` (cross-feature import and legacy template semantics)             |
| `ResourceIcon`                                                          | Rule kind badge next to the name                  | Reuse as-is                                                                                                    |
| `CodeBlock` / `CodeBlockCode`                                           | Expression and YAML                               | Reuse as-is                                                                                                    |
| `AlertState`                                                            | State field in the expanded alert row             | Reuse as-is                                                                                                    |
| `StateTimestamp`                                                        | "Active since" field (subtle label + `Timestamp`) | Reuse as-is                                                                                                    |
| `alertDescription` (shared utils)                                       | Active alert description and sort key             | Reuse as-is                                                                                                    |
| `EmptyBox`                                                              | Empty active alerts state                         | Reuse as-is                                                                                                    |
| `computeAlertFingerprint`, `getAlertDetailsSearch`                      | Active alert detail links                         | Reuse as-is                                                                                                    |
| `ResourceLink` (SDK)                                                    | Namespace / PrometheusRule links                  | Optional; keep PrometheusRule as plain text per Figma                                                          |
| `AlertRuleState`                                                        | Rule enablement/state badge                       | Not required by the spec; do not add                                                                           |
| Legacy `ActiveAlerts`, `PrometheusTemplate`                             | —                                                 | Not reusable: cross-feature import boundary and legacy route/template coupling                                 |

- Shared presentational pieces move out of the alert page when they gain a second consumer: `DetailsField` and the generalized `TimelineTab`. Importing across pages is technically allowed today (neither directory is a `*-page` zone), but coupling two page directories is avoidable.
- The alert `DetailsTab` is not a field-set template for rules: alert values come from instance labels, rule values from rule metadata. Reuse its primitives, not its composition.

### Active alerts tab

- Generalize `pages/alert-details/timeline-tab/TimelineTab.tsx` to accept `{ query, ruleDuration, filterLabels? }` instead of an `Alert`; `AlertDetailsPanel` passes `alert.rule.query`, `alert.rule.duration`, `alert.labels`. The rule tab passes the rule's query/duration with no label filter.
- Active alerts list: expandable PatternFly `DataList` in `components/` — the alert description is the row content, all rows start collapsed, and expanding a row reveals a definition list with Name, Active since, State, Value, and Resource when the alert reports it, followed by a "View alert details" link.
  - Multiple rows can be expanded independently; expansion state is local to the tab.
  - The "View alert details" link goes to `/monitoring/v2/alerts` with `alertRuleID` and `alertID` built from `computeAlertFingerprint(alert.labels)`, matching `getAlertDetailsSearch`.
  - Empty state when `rule.alerts` is empty.
  - Alternatives rejected: importing legacy `ActiveAlerts` (cross-feature import is forbidden and it is wired to legacy routes); moving v2 `AlertsTable` to `components/` and adding a `detailsPath` prop (larger refactor, and its 7 default columns do not fit a ~550 px drawer). The accordion matches the Figma drawer, which the legacy table layout did not.
- `rule.alerts` are already merged/deduplicated by `combineAlertsAndRules` and emptied for disabled rules.

### YAML tab

Owning resource identity comes from labels the backend sets on every rule (`pkg/k8s/relabeled_rules.go`):

- `openshift_io_alerting_rule_name`: set when the rule's PrometheusRule has a controller owner reference to an AlertingRule. That AlertingRule is the resource to edit; owner references are namespace-local, so it lives in the PrometheusRule's namespace.
- `openshift_io_prometheus_rule_name` / `openshift_io_prometheus_rule_namespace`: the PrometheusRule containing the rule (already used for the PrometheusRule field).

Fetching and rendering:

- `pages/rule-details/utils/rule-yaml.ts` exports `getRuleResourceWatch(rule)`, which returns a single-resource `WatchK8sResource`: the AlertingRule (`monitoring.openshift.io/v1`) when one owns the rule, otherwise the PrometheusRule (`monitoring.coreos.com/v1`). It returns `null` when the namespace or both names are missing. It also exports `toResourceYaml(resource)`, which serializes with `js-yaml` `dump({ noRefs: true, lineWidth: -1, sortKeys: false })` and drops `metadata.managedFields`, like `oc get -o yaml`.
- `RuleDetailsPanel` calls `useK8sWatchResource(getRuleResourceWatch(rule))`. The YAML tab is rendered only when the watch has loaded without error and returned a resource. Otherwise it renders two tabs (`useDetailsTabState(2)`), so a `tab=2` URL shows Details until the resource arrives. The watch keeps the YAML live while the panel is open.
- `RuleYamlTab` takes the fetched resource and renders it read-only in `CodeBlock` (`CodeBlockCode`), consistent with the drawer prototype. No `CodeEditor` (Monaco) inside the drawer.
- Alternatives considered:
  - Reconstruct the AlertingRule/PrometheusRule from the API's rule data. Rejected in review: users treat the YAML as truth and copy, change, and apply it. A reconstruction loses fields, other rules in the resource, and GitOps metadata.
  - Show the YAML tab with an empty body and a warning when the resource is unavailable. Rejected: a tab with no content adds nothing; hiding it is clearer.
  - Slice only the selected rule out of the fetched resource. Rejected: the copied document would not be an applicable resource.

### Delivery

Delivered as a single PR: the panel ships with all three tabs and the shared helpers already extracted, so no empty-drawer state is merged.

## Risks / Trade-offs

- [Alert link may not resolve on the alerts page] → Reuse the same `combineAlertsAndRules` identity and `computeAlertFingerprint`; the alerts page already handles unmatched IDs by warning and clearing selection.
- [`openshift_io_prometheus_rule_name` / `openshift_io_prometheus_rule_namespace` absent] → No resource is watched and the YAML tab is hidden; the PrometheusRule field is hidden too.
- [User cannot read the owning AlertingRule/PrometheusRule, or it was deleted] → The watch errors and the YAML tab is hidden; the other tabs are unaffected.
- [Import boundary violations] → Keep the panel under `pages/rule-details/` and import helpers from feature `utils/`, own panel files, `shared/`, and `alert-details` (not a zone target).
- [Tab parameter collision with the alerts page] → Both panels use the numeric `tab` parameter but live on different routes; each validates its own tab count.
- [Backend rule IDs change when a rule definition changes] → Existing behavior; a stale `alertRuleID` falls into the unknown-rule path and is cleared.

## Migration Plan

Additive UI change behind the existing v2 rules route; no backend, schema, or data migration. Rollback is reverting the change; the rules page remains functional.

## Open Questions

None; YAML download, actions, and the legacy page were explicitly excluded.
