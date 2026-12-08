# Tasks

## 1. Selection and confirmation

- [x] 1.1 Update the secondary PatternFly **Actions** dropdown to match the mockup: place the selected-rule count badge between the label and the caret, align the menu with the start of the toggle, and show only the bold **Disable** item with its smaller, muted description **Stop the rule from running and sending alerts.** Do not render placeholder items or a divider. Verify the badge counts selections across pages, updates when selection changes, and is hidden at zero. Test that matching fixture IDs pass the ID check and missing or mismatched management labels block the entire selection. Preserve platform source, enablement, GitOps, stale-row, and 100-rule limit checks and existing pagination/filter behavior. Verify with browser component tests that pointer and keyboard users can open and dismiss the menu and discover why **Disable** is unavailable for an ineligible selection.
- [x] 1.2 Compose the disable confirmation from `BulkActionDialog` and `ImpactedItemsSection`, with the localized warning, count, names, severity, distinguishing details, and cancel/confirm controls. Test menu dismissal and focus transfer when **Disable** opens the dialog by keyboard or pointer, single- and multi-rule review, dismissal without a write, revalidation when the reviewed selection becomes stale, and absence of **Silence instead**; verify new strings with `make test-translations`.

## 2. Mutation and feedback

- [x] 2.1 Wire the reviewed IDs to one `useBulkUpdateAlertRules` request with `alertingRuleEnabled: false`. Test the exact payload, no mutation before confirmation, and no duplicate submission while pending.
- [x] 2.2 Render full, partial, and failed outcomes; match results to requested IDs, preserve unconfirmed selections, invalidate rules and alerts on confirmed success, and refresh before retrying an uncertain outcome. Test successful, mixed, forbidden, missing-result, and transport-error responses, including no automatic retry and no optimistic state change.

## 3. Integration verification

- [x] 3.1 Cover the v2 Rules flow with Vitest using the real dropdown and dialog, shared rule fixtures, and a mocked API: select rules across pages, verify the badge and the single described **Disable** item, cancel without a PATCH, then confirm and verify the exact PATCH, automatic dialog dismissal, success toast, and refreshed rows. Compare the open menu with the mockup and verify localized dropdown copy and singular/plural dialog wording. Run the focused Vitest unit and browser component suites, `make lint-frontend`, and translation extraction for the new dropdown text.
