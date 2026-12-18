# Tasks

## 1. Wire the individual rule action

- [x] 1.1 Reuse `nonMetadataLabelEntries` in `utils/combine-management-data.ts` without changing alert deduplication. For silence defaults, also exclude empty values and template-valued labels, retain custom `openshift_io_` labels, and always set `alertname` to `rule.name`. Pass the filtered `PrometheusLabels` to `getCreateSilenceUrl` through the existing silence flow; the form builds the matchers. Use Vitest coverage to verify that the rule name overrides conflicting labels, nonempty static values stay literal, and empty values, templates, metadata, and alert-instance labels are excluded.
- [x] 1.2 Connect only **Silence alert rule** in `RulesTable.tsx` to the existing link and `useSilenceAlertNavigation` so ordinary activation uses React Router. Update `RulesPage.spec.tsx` to verify that the invoked row supplies the defaults even when it has no active alerts and another row is selected. Retain the debug-only expectations for the remaining actions.
- [x] 1.3 Reuse the existing access-reviewed action behavior. Verify in Vitest component tests that the action requests the correct cluster-wide or namespace-scoped permission and does not navigate while checks are pending or denied, or when namespace-only access is in effect and the alert namespace is missing, empty, or templated.
- [x] 1.4 Verify in Vitest component tests that encoded label values reach the form as literal equality matchers, tenancy uses the explicit alert namespace, and opening the form does not submit a silence. Document the action and matcher defaults in `docs/alert-management.md`.
- [x] 1.5 Add a Vitest Browser Mode test that opens the form from a rule row and checks that the existing document stays loaded, not just that the URL changes. Verify that Cancel restores the originating rules URL, including its filters, sorting, and pagination.

## 2. Integration checks

- [x] 2.1 Run the affected Vitest component suites and the new Vitest Browser Mode test, plus `make lint-frontend`.
