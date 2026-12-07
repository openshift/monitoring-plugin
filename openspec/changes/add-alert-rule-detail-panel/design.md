# Design

## Context

See `proposal.md` — Why. The v2 rules page (`pages/rules-page/RulesPage.tsx`) already fetches alerting rules through `useAlertManagementData` and maps them with `toManagedRule`. The alerts page already implements the side panel pattern: `PageWithSidepanel` + a URL-driven selection hook (`useAlertDetailsSidebar`) + a tabbed panel (`AlertDetailsPanel`). URL helpers in `utils/urls.ts` already produce `alertRuleID` links, and two existing links (alerts table actions, alert details "Alert rule") already target them.

Constraints that shape the design:

- `eslint-rules/import-boundary-zones.ts` forbids a page in `pages/**` from importing another `*-page` directory (e.g. `alerts-page`, `rules-page`). Shared helpers must live in feature `utils/`, `components/`, or `shared/`.
- Rule labels carry metadata (`openshift_io_prometheus_rule_name`, `openshift_io_alerting_rule_name`, `openshift_io_alert_rule_*`) that must not be shown as user labels.
- YAML must be assembled client-side: the rules API returns normalized rule objects and group metadata, not the resource text. `js-yaml` is already a dependency. The unmerged `OU-1458-yaml-download` branch has a draft-based generator (`create-alert-rule-page/utils/yaml.ts`) that can be used as a reference, not imported directly (different input and page).
- No backend or API schema changes are needed.

## Goals / Non-Goals

**Goals:**

- A drawer that opens from `alertRuleID` and from the rules table, reusing the existing side panel behavior.
- Details content that matches the Figma field set and ordering.
- Active alerts tab with the rule timeline and the rule's current alerts.
- Read-only YAML tab for platform and user rules.
- URL state that survives reload and preserves list state.
- Three reviewable PRs: shell + wiring + Details, Active alerts, YAML.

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

- PR 1 adds the panel shell, `RuleDetailsTab`, and renders the tab directly (no `Tabs` yet).
- PR 2 introduces `Tabs` with `useDetailsTabState(2)`: Details (default), Active alerts.
- PR 3 adds the YAML tab and switches to `useDetailsTabState(3)`. Tab order: Details, Active alerts, YAML.
- Panel title: "Alert rule details".
- `DetailsField` is shared with the alert panel and moves to `components/details/DetailsField.tsx` in PR 1.
- Field order (Figma, with ticket fields slotted next to related content):

| Field | Source | Notes |
|---|---|---|
| Name | `rule.name` | `ResourceIcon` + name, like the rules table |
| Description | `annotations.description` | hidden when absent |
| Summary | `annotations.summary` | hidden when absent |
| Source | `rule.source` | `getSourceKey(startCase(...), t)` |
| Alert scope | `rule.scope` | translated `Cluster` / `Namespace` |
| Component | `rule.component` | plain value; label text "Component" per Figma |
| Labels | `getRuleDisplayLabels(rule.labels)` | `Labels` component |
| Severity | `rule.severity` | `SeverityBadge` |
| Expression | `rule.query` | `CodeBlock`; no Inspect link in v2 |
| For | `rule.duration` | `formatPrometheusDuration(duration * 1000)`; `0` → `-` |
| Runbook | `annotations.runbook_url` | `ExternalLink`; hidden when absent |
| PrometheusRule | `rule.prometheusRuleName` | hidden when empty |

- `For` follows the repository's Prometheus duration formatting (`1m`) rather than the mock's prose (`60 seconds`); the mock value is illustrative and the existing legacy page uses the same formatter.

### Reuse inventory

No existing higher-level alert-rule details component exists: the legacy full-page details and the v2 alert panel are the nearest, and only their primitives transfer. Use these instead of writing new equivalents:

| Existing component / helper | Reused for | Action |
|---|---|---|
| `components/layout/PageWithSidepanel` + `DataTestIDs.PageWithSidepanel` | Drawer layout, backdrop, close, resize | Reuse as-is |
| `hooks/useDetailsTabState` | Tab selection persisted in the URL | Reuse as-is |
| `DetailsField` (currently under `pages/alert-details/details-tab/`) | Label/value rows | Move to `components/details/DetailsField.tsx`; update the alert panel import |
| `AlertDetailsPanel` | Tabbed panel structure | Mirror its structure; do not generalize (different content and tab counts) |
| `AlertGraph` (wraps `QueryBrowser`) | Rule timeline | Reuse as-is; it already owns timespan/poll controls, so do not add `TimeRangeSelect` or `DropdownPollInterval` |
| `TimelineTab` (currently under `pages/alert-details/timeline-tab/`) | Timeline layout shared by both panels | Generalize and move to `components/timeline/TimelineTab.tsx` in PR 2 |
| `Labels` | Labels field | Reuse as-is |
| `SeverityBadge` | Severity field | Reuse as-is |
| `ExternalLink` / `LinkifyExternal` | Runbook link and linkified description/summary | Reuse; do not use legacy `PrometheusTemplate` (cross-feature import and legacy template semantics) |
| `ResourceIcon` | Rule kind badge next to the name | Reuse as-is |
| `CodeBlock` / `CodeBlockCode` | Expression and YAML | Reuse as-is |
| `AlertState` | State column in the active alerts table | Reuse as-is |
| `StateTimestamp` | "Active since" cell (subtle label + `Timestamp`) | Reuse as-is |
| `alertDescription` (shared utils) | Active alert description and sort key | Reuse as-is |
| `EmptyBox` | Empty active alerts state | Reuse as-is |
| `computeAlertFingerprint`, `getAlertDetailsSearch` | Active alert detail links | Reuse as-is |
| `ResourceLink` (SDK) | Namespace / PrometheusRule links | Optional; keep PrometheusRule as plain text per Figma |
| `AlertRuleState` | Rule enablement/state badge | Not required by the spec; do not add |
| Legacy `ActiveAlerts`, `PrometheusTemplate` | — | Not reusable: cross-feature import boundary and legacy route/template coupling |

- Shared presentational pieces move out of the alert page when they gain a second consumer: `DetailsField` in PR 1, generalized `TimelineTab` in PR 2. Importing across pages is technically allowed today (neither directory is a `*-page` zone), but coupling two page directories is avoidable.
- The alert `DetailsTab` is not a field-set template for rules: alert values come from instance labels, rule values from rule metadata. Reuse its primitives, not its composition.

### Active alerts tab (PR 2)

- Generalize `pages/alert-details/timeline-tab/TimelineTab.tsx` to accept `{ query, ruleDuration, filterLabels? }` instead of an `Alert`; `AlertDetailsPanel` passes `alert.rule.query`, `alert.rule.duration`, `alert.labels`. The rule tab passes the rule's query/duration with no label filter.
- Active alerts list: expandable PatternFly `DataList` in `components/` — the alert description is the row content, all rows start collapsed, and expanding a row reveals a definition list with Name, Active since, State, Value, and Resource when the alert reports it, followed by a "View alert details" link.
  - Multiple rows can be expanded independently; expansion state is local to the tab.
  - The "View alert details" link goes to `/monitoring/v2/alerts` with `alertRuleID` and `alertID` built from `computeAlertFingerprint(alert.labels)`, matching `getAlertDetailsSearch`.
  - Empty state when `rule.alerts` is empty.
  - Alternatives rejected: importing legacy `ActiveAlerts` (cross-feature import is forbidden and it is wired to legacy routes); moving v2 `AlertsTable` to `components/` and adding a `detailsPath` prop (larger refactor, and its 7 default columns do not fit a ~550 px drawer). The accordion matches the Figma drawer, which the legacy table layout did not.
- `rule.alerts` are already merged/deduplicated by `combineAlertsAndRules` and emptied for disabled rules.

### YAML tab (PR 3)

Data to preserve:

- `combine-management-data.getRules` currently flattens groups through `getAlertsAndRules`, dropping `PrometheusRuleGroup.name` and `file`. Extend it to attach `groupName` to each rule; add `groupName?: string` to `RuleWithEnablement` (and therefore `ManagedRule`).
- Owning resource identity comes from existing labels:
  - Platform: `openshift_io_alerting_rule_name` (default `platform-alert-rules`), namespace `openshift-monitoring`.
  - User: `openshift_io_prometheus_rule_name` / `openshift_io_prometheus_rule_namespace` (already used for the PrometheusRule field).
- Group fallback: `platform-alert-rules` for platform rules, `user-defined-rules` for user rules, matching backend defaults (`pkg/management/create_*_alert_rule.go`).

Generation:

- New `pages/rule-details/utils/rule-yaml.ts` exporting `toRuleYaml(rule: ManagedRule)` returning `{ apiVersion, kind, ... }` serialized with `js-yaml` `dump({ noRefs: true, lineWidth: -1, sortKeys: false })`.
- Resource per source: platform → `monitoring.openshift.io/v1` `AlertingRule`; user → `monitoring.coreos.com/v1` `PrometheusRule`.
- Rule entry: `alert: rule.name`, `expr: rule.query`, `for` formatted from `duration` when > 0 (omitted at 0), `keep_firing_for` when the API reports a non-zero value, `labels` from `getRuleDisplayLabels`, `annotations` as returned. The SDK `Rule` type omits `keepFiringFor`, so `RuleWithEnablement` declares `keepFiringFor?: number`; the API response already carries it and `getAlertsAndRules` spreads it through.
- Any source other than `platform` uses the PrometheusRule shape and the `user-defined-rules` group fallback; there is no third resource shape for extension sources.
- Render read-only in `CodeBlock` (`CodeBlockCode`), consistent with the drawer prototype. No `CodeEditor` (Monaco) inside the drawer.
- Alternatives considered:
  - Fetch the PrometheusRule/AlertingRule CR with `useK8sWatchResource` and slice the rule out. Rejected: new RBAC/data path, and platform rules may not expose the raw CR; the v2 feature is API-only.
  - Import `toAlertRuleYaml` from the unmerged create wizard. Rejected: it takes a draft and assumes a fixed platform resource; the read path needs the source-reported group and owning resource. Its serialization shape is the reference.
- The generated YAML is a reconstruction of the rule resource, not the literal CR text: normalized labels/annotations and formatting may differ from the source file. Acceptable for a read-only preview; stated in the tab only if the team wants a disclaimer (no spec requirement).

### PR split

1. **PR 1 — shell, wiring, and Details tab**: selection hook, `PageWithSidepanel` in `RulesPage`, Name link, `prometheusRuleName`, display-label helper, `RuleDetailsPanel`/`RuleDetailsTab` and fields.
2. **PR 2 — Active alerts tab**: `Tabs` (Details/Active alerts), generalized timeline, alerts table and links.
3. **PR 3 — YAML tab**: group preservation, `rule-yaml` generator, YAML tab and third tab.

The shell is bundled with Details so every PR lands user-visible behavior and no empty-drawer UI is merged.

## Risks / Trade-offs

- [Alert link may not resolve on the alerts page] → Reuse the same `combineAlertsAndRules` identity and `computeAlertFingerprint`; the alerts page already handles unmatched IDs by warning and clearing selection.
- [`openshift_io_prometheus_rule_name` / `openshift_io_alerting_rule_name` absent] → Platform rules fall back to the default AlertingRule name; a non-platform rule without an owning PrometheusRule name hides the PrometheusRule field and the YAML tab.
- [YAML diverges from the actual CR] → Document that it is a reconstruction; cover platform and user shapes plus labels/annotations in unit tests.
- [Import boundary violations] → Keep the panel under `pages/rule-details/` and import helpers from feature `utils/`, own panel files, `shared/`, and `alert-details` (not a zone target).
- [Tab parameter collision with the alerts page] → Both panels use the numeric `tab` parameter but live on different routes; each validates its own tab count.
- [Backend rule IDs change when a rule definition changes] → Existing behavior; a stale `alertRuleID` falls into the unknown-rule path and is cleared.

## Migration Plan

Additive UI change behind the existing v2 rules route; no backend, schema, or data migration. Rollback is reverting PR 3, then 2, then 1; each earlier state leaves the page functional.

## Open Questions

None; YAML download, actions, and the legacy page were explicitly excluded.
