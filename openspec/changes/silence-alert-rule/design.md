# Design

## Context

In `rules-page/components/RulesTable.tsx`, `RuleActions` renders **Silence alert rule** through the same debug-only path as the unimplemented actions. Each row already has a `ManagedRule` with rule-level labels from the management API. The v2 individual-alert flow already provides a URL builder (`getCreateSilenceUrl`), navigation with history state (`useSilenceAlertNavigation`), and a create page that decodes URL labels into exact matchers.

## Goals / Non-Goals

**Goals:** Use the v2 silence flow as-is and make the row-to-matcher mapping independently testable.

**Non-Goals:** Add a new form or API, determine which alert instances will match, or introduce matching by management rule ID.

## Decisions

1. **Derive defaults from the row's rule.** Build a new label map from `rule.labels`, excluding only the management metadata keys listed in `metadataLabels` (`combine-management-data.ts`), empty values, and unevaluated Prometheus templates. Other `openshift_io_` labels can distinguish rules and are retained if they have nonempty static values. Omit empty values so the existing form does not prefill a matcher whose required value is blank. Treat an empty or templated `namespace` as unresolved for tenancy checks. Always set `alertname` from `rule.name`, because Prometheus uses the rule name even when a conflicting label is configured. Keep the remaining static values unmodified and let the existing URL builder encode them. Do not use labels from an alert instance; the defaults must work for inactive rules without limiting the silence to one pod or other instance.
2. **Use the existing silence link and navigation pattern.** Keep the current menu label and position, but wire the item to `getCreateSilenceUrl` and `useSilenceAlertNavigation`, as in the individual-alert menu. Ordinary activation uses the in-app navigation state so Cancel goes back; modified clicks can use the encoded link directly. Do not pass table search params to the form because it treats query keys as matcher names. The other menu items keep their current behavior.
3. **Review access for the scope the form will use.** Follow the existing individual-alert action's permission checks: `prometheusrules` create in the explicit alert namespace when using tenancy, and `alertmanagers/api` create on `main` in `openshift-monitoring` otherwise. Reuse the access-reviewed dropdown behavior and keep the action non-navigable while checks are pending or denied. In tenancy mode, an absent or non-concrete namespace disables this rule action instead of inheriting the current project or translating rule ownership metadata into an alert label. Keep the existing enforcement on form submission unchanged.

## Risks / Trade-offs

- Different rules can produce the same alert name and labels → The existing form exposes editable matcher defaults for review; this action does not claim to match only one rule ID.
- Some namespace-scoped users can see rules whose alert namespace cannot be determined from rule labels → Do not guess and open a silence for the wrong project; test the disabled action in that case.
- A rule can carry OpenShift metadata or label values with URL delimiters → Test the filtered label set and its round trip into the create form.

## Migration Plan

No data or route migration. Deploy through the existing v2 monitoring-plugin UI; reverting the row-action wiring does not affect saved silences.
