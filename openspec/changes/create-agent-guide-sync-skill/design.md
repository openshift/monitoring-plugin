# Design

## Context

Repository skills live in `.agents/skills/<name>/SKILL.md` and can be read directly by a client that does not discover them. The existing OpenSpec propose and apply skills already define how to plan and execute a change; the new skill should orchestrate them rather than duplicate them.

## Goals / Non-Goals

Audit exactly `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, and `docs/STYLEGUIDE.md` against the checkout in a fresh session. Other files can supply evidence but are not correction targets. Group justified corrections across the four documents in one reviewable change. Installing the skill does not run a synchronization or establish a schedule.

## Decisions

1. **Delegate evidence collection, not writes.** The coordinating agent inventories sections by document path and batches non-overlapping checks across a few workers. Use an available client (Pi `pi -p`, `opencode run`, or Claude Code subagents). Include a reusable worker prompt with the checkout, assigned document and sections, read-only restrictions, and a short result format: document and section, claim, source path and heading/symbol, proposed correction or uncertainty. No recursive delegation or full transcripts. Prefer read-only tool permissions; if suitable workers are unavailable, inspect sections sequentially with the same result format.
2. **Distinguish verified drift from unknowns.** The coordinator tracks coverage across all four documents, checks relative links from the referring file, and compares overlapping instructions. Where two guides disagree, verify the claim against the source that governs it rather than assuming either guide is correct. Use executable definitions for commands and maintained documentation for contributor policy. An existing filename that violates a naming convention does not justify rewriting the convention. Deduplicate verified findings before proposing edits. Report unresolved conflicts or unverified external claims rather than editing by inference. If there are no verified corrections, stop without writing and disclose any coverage gaps.
3. **Give each sync its own change.** On verified drift, use the repository’s propose workflow with a fresh name, for example `sync-markdown-guidance-<date>` with a suffix on collision. Keep the proposal and checklist specific to those findings, use the docs-only spec opt-out, and validate the change. Stop for the user's explicit apply request. On approval, invoke the apply workflow on that exact change, recheck evidence before editing, and preserve unrelated working-tree edits. Only the affected passages in the four audit targets and the follow-up change’s own artifacts are in scope. Review the diff against the findings and report the results without staging or committing.

## Risks / Trade-offs

- Delegation can save context but miss a section or return an unsupported claim → track worker coverage, reassign failed checks, and verify citations before proposing corrections.
- A live trial during skill creation would mix the two deliverables → validate the skill's structure and walk through hypothetical clean, stale, and unverifiable cases; reserve the first live run for the separate session.
