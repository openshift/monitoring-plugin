---
name: sync-markdown-guidance
description: Audit AGENTS.md, README.md, CONTRIBUTING.md, and docs/STYLEGUIDE.md against the current checkout and each other. Use when asked to refresh repository guidance; propose verified corrections as one OpenSpec change and apply it only after approval.
---

# Sync Markdown guidance

Start at the repository root. The only documentation targets are `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, and `docs/STYLEGUIDE.md`. Other files are sources of evidence, not targets. A sync corrects stale guidance; it does not rewrite code to match the docs or set new contributor policy.

## 1. Audit the current checkout (read-only)

Record `git rev-parse --short HEAD` and `git status --short` so findings refer to this checkout and later edits can be distinguished from existing work. Make a coverage list of **file + heading** for all four documents, including opening text. Group small sections together and split long documents by heading. If a target is missing or unreadable, record a coverage gap; don't silently skip or recreate it.

Delegate non-overlapping batches to a few read-only workers. Give each a fresh context with just the checkout path, its assignments, and the prompt below. Pick one available runner; for example:

- **Pi:** From the checkout, `pi -p --no-session --no-mcp --tools read,grep,find,ls "$prompt"`.
- **OpenCode:** `opencode run --dir "$repo_root" --agent "$read_only_agent" "$prompt"` with a configured read-only agent.
- **Claude Code:** Assign each batch to an Explore (read-only) subagent.

Fill in the assignments in this prompt before dispatch:

> In [checkout], check [file: headings] against the current repository. Read only; do not edit, start services, run the documented workflows, or spawn workers. Check commands in their stated working directory, paths, relative links, and claims about behavior or policy. Return the headings covered and one short row per discrepancy: `file + heading | claim | evidence path + heading/symbol | correction or unresolved question`. If nothing is stale, say so. Identify unchecked claims. Return findings, not file dumps or tool logs.

Keep the coverage list in the coordinator's context. Retry a failed batch with another worker, or use the same procedure sequentially if delegation isn't available. Only the coordinator may write files, and not during the audit.

## 2. Decide what warrants a correction

- Recheck each proposed edit against its source. For commands, inspect the actual target or script, its arguments, and what it selects. Resolve a relative link **from the document containing it**; check that the destination and any heading match the link text.
- Compare overlapping guidance across the four documents. Two different commands may both be correct in different working directories. For an actual contradiction, cite the definition or maintained policy that settles it; don't use a vote among documents.
- Distinguish facts from conventions. A legacy filename that breaks the style guide is not evidence that the policy changed. If a policy conflict or external claim can't be verified, report the question rather than invent a correction.
- Deduplicate findings by claim, retaining every affected file and heading. If there are **no verified corrections**, report coverage and any uncertainties, then stop: no edits and no OpenSpec change.

## 3. Propose one follow-up change, then stop

For verified corrections, use the [OpenSpec propose workflow](../openspec-propose/SKILL.md). Choose an unused name such as `sync-markdown-guidance-YYYY-MM-DD` (append a numeric suffix on collision). Create **one** documentation-only change for the whole audit, not one per worker or document. Use `skip_specs: true` for this non-product change.

Make the proposal and tasks usable in a fresh session: record the audited revision, affected files and headings, the evidence for each correction, and how to verify it. Keep uncertainties out of the edit checklist. Run `openspec validate <change-name> --strict`, report the actual change name and findings, and **wait for an explicit request to apply that change**. Do not edit a target document during proposal.

## 4. Apply after approval

Use the [OpenSpec apply workflow](../openspec-apply-change/SKILL.md) on the approved change name. Recheck the cited evidence before editing; if it no longer supports the plan, pause and explain the difference. Correct only the affected passages; preserve document-specific context and unrelated working-tree edits. Outside the follow-up's own OpenSpec artifacts, only the four named documents are eligible for edits.

Verify each correction against its source and check cross-document references from their respective files. Compare the diff and status with the starting state; confirm every new edit corresponds to an approved finding. Run `git diff --check` and strict OpenSpec validation. Report files changed, checks, and remaining uncertainties. Leave the result unstaged and uncommitted for review.
