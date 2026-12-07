# Tasks

## 1. Panel shell, wiring, and Details tab

- [x] 1.1 Add `pages/rules-page/hooks/useRuleDetailsSidebar.ts` modeled on `useAlertDetailsSidebar`: read `QueryParams.AlertRuleID`, accept `rules: ManagedRule[] | undefined` (undefined while loading suppresses the warning), look up the rule in the unfiltered list, warn and strip `alertRuleID`/`alertID`/`tab` only when unmatched after load, and expose `selectedRule` and `closeRuleDetails`. Verify with a hook spec covering match, loading, no-match, and close.
- [x] 1.2 Wrap the rule name cell in `RulesTable` with `Link` using `getAlertRuleDetailsSearch(location.search, rule)`; keep sorting/filtering unchanged. Verify with `RulesPage.spec.tsx`: the name is a link containing `alertRuleID` plus the current filter/sort params.
- [x] 1.3 Add `prometheusRuleName` to `ManagedRule` and set it in `toManagedRule` from `labels.openshift_io_prometheus_rule_name`; add the metadata label to `tests/fixtures/mock-responses.ts`. Verify with `rules-page/utils/rules.spec.ts` cases for label present and absent.
- [x] 1.4 Add `utils/rule-labels.ts` with `getRuleDisplayLabels` (drops `alertname` and `openshift_io_*`) and reuse it from `rules-page/utils/rules.ts` `getRuleLabelValues`. Verify with a unit test that metadata labels are excluded and user labels retained.
- [x] 1.5 Move `DetailsField` to `components/details/DetailsField.tsx` and update the alert `DetailsTab` import (verify the alert panel spec still passes), then add `components/RuleDetailsTab.tsx` using it: name (with `ResourceIcon`), description and summary (`LinkifyExternal`), source, scope, component, labels (`getRuleDisplayLabels` + `Labels`), severity (`SeverityBadge`), expression (`CodeBlock`), `for` (`formatPrometheusDuration`, `0` → `-`), runbook (`ExternalLink`), PrometheusRule; hide absent annotation and PrometheusRule fields. Verify with a component spec for a full rule and a rule missing annotations/labels.
- [x] 1.6 Add `RuleDetailsPanel.tsx` rendering the panel title and `RuleDetailsTab`, and restructure `RulesPage` to `PageWithSidepanel > PageSection > PageWithFilters` using the existing `DataTestIDs.PageWithSidepanel` hooks, rendering the panel for `selectedRule`. Verify with `RulesPage.spec.tsx`: a matching `alertRuleID` opens the panel with Details content and close clears the parameter.
- [x] 1.7 Add panel and Details field i18n keys, regenerate the catalog (`cd web && npm run i18n`), and verify `make test-translations` and `cd web && npm run test:unit -- src/features/alert-management-api` pass.

## 2. Active alerts tab

- [x] 2.1 Move `TimelineTab` to `components/timeline/TimelineTab.tsx` and generalize it to accept `{ query, ruleDuration, filterLabels? }`; update `AlertDetailsPanel` to import it and pass the alert's rule query/duration/labels. Verify the existing alert detail panel spec still passes.
- [x] 2.2 Add `components/RuleActiveAlertsTab.tsx` with the "Alerts timeline" `AlertGraph` using the rule query and duration (no label filter). Verify with a spec that the graph receives the rule expression and duration.
- [x] 2.3 Add the rule active alerts expandable list (PatternFly `DataList`) sorted by description, all rows collapsed; each expanded row shows Name, Active since, State, Value, and Resource when reported, plus a "View alert details" link to `/monitoring/v2/alerts` with `alertRuleID` and `alertID` from `computeAlertFingerprint(alert.labels)`, with `EmptyBox` for "No active alerts". Verify with a spec for collapsed/expanded rows, independent expansion, the details link, and the empty case.
- [x] 2.4 Add `Tabs` to `RuleDetailsPanel` using `useDetailsTabState(2)` (Details default, `tab` persisted in the URL) and render `RuleActiveAlertsTab` for tab 1. Verify with a panel spec that the tab switch updates the URL and the Active alerts content renders.
- [x] 2.5 Add timeline/active-alerts/empty-state i18n keys, regenerate the catalog, and verify `make test-translations` and `cd web && npm run test:unit -- src/features/alert-management-api` pass.

## 3. YAML tab

- [x] 3.1 Preserve the rule group: extend `combine-management-data.getRules` to attach `PrometheusRuleGroup.name` as `groupName`, add `groupName?: string` to `RuleWithEnablement`, and include group names in `tests/fixtures/mock-responses.ts`. Verify with a combine/`toManagedRule` unit test that `groupName` survives the mapping.
- [x] 3.2 Add `pages/rule-details/utils/rule-yaml.ts` with `toRuleYaml(rule)` using `js-yaml`: platform → `monitoring.openshift.io/v1` AlertingRule (owning name from `openshift_io_alerting_rule_name`, default `platform-alert-rules`, namespace `openshift-monitoring`); any other source → `monitoring.coreos.com/v1` PrometheusRule from the PrometheusRule labels; group from `groupName` with source defaults; rule entry with `alert`, `expr`, `for` (omitted at 0), `keep_firing_for` for non-platform rules when non-zero (the AlertingRule rule type has no such field), non-metadata labels, and annotations (declare `keepFiringFor?: number` on `RuleWithEnablement`). Durations below one second render in milliseconds. Verify with a unit test covering platform and non-platform sources, the group fallbacks, zero and sub-second durations, and label filtering.
- [x] 3.3 Add `components/RuleYamlTab.tsx` rendering `toRuleYaml` in a read-only `CodeBlock`, add the third tab to `RuleDetailsPanel` using `useDetailsTabState(3)`, and show an inline warning above the YAML when the owning resource is unknown; verify with panel/YAML-tab specs that the generated document persists in the URL and both warning states render.
- [x] 3.4 Add YAML tab i18n keys, regenerate the catalog, and verify `make test-translations` and `cd web && npm run test:unit -- src/features/alert-management-api` pass.

## 4. Integration verification

- [x] 4.1 Run `make lint-frontend`, `make test-translations`, and the alert-management unit suite; confirm no import-boundary violations from the new `pages/rule-details` files.
- [x] 4.2 Verify on a cluster with the v2 UI: open via `?alertRuleID=`, open from the rules table, close and confirm filters/sort/page persist, unknown ID warns and clears, both tab switches persist, an active alert row opens the alert detail panel on `/monitoring/v2/alerts`, and the YAML tab renders the expected resource for one platform and one user rule.
- [x] 4.3 Add a Cypress regression spec for opening the rule panel from the rules table, switching tabs, and closing it; run it against the Cypress environment. If that environment does not expose `/monitoring/v2/management/alertrules`, record the blocker and keep the manual cluster verification from 4.2 as evidence.

## Workflow follow-up

- Archive the change after the PR merges and the integration checks pass.
