# Proposal

## Why

Contributors rely on `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, and `docs/STYLEGUIDE.md` for overlapping guidance. A single audit should identify where these documents disagree with the checkout or each other, without requiring one agent to load every supporting source.

## What Changes

- Create one repository skill, `.agents/skills/sync-markdown-guidance/SKILL.md`, for use in a future agent session. It splits the four documents into read-only checks by file and section, then reconciles the findings against current sources.
- When invoked, the skill proposes one documentation-only OpenSpec change covering only documents with verified discrepancies. After explicit approval to apply it, it executes that change and verifies the diff. If no corrections are justified, it creates no change.

## Capabilities

### New Capabilities

None at the product level. This adds a contributor workflow.

### Modified Capabilities

None.

## Impact

The only implementation file for **this** change is the skill. Do not invoke it, edit any of the four documents, open the follow-up change, or make a commit while delivering it. The maintainer will commit the skill and its OpenSpec artifacts before invoking it independently. No new runtime or tooling dependency is required.
