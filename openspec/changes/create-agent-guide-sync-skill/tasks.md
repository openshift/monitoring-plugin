# Tasks

## 1. Write the skill

- [x] 1.1 Create `.agents/skills/sync-markdown-guidance/SKILL.md`. Verify the frontmatter name matches its directory and the instructions identify exactly four audit targets: `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, and `docs/STYLEGUIDE.md`. Other files are evidence only.
- [x] 1.2 Describe how to assign every section of each target document to a read-only worker by file and heading, including a bounded prompt and concise evidence format. Verify the instructions support Pi, OpenCode, or Claude Code as alternatives, cover failed or unavailable workers, and leave all writes to the coordinator.
- [x] 1.3 Write the coordinator's decision and OpenSpec handoff steps. Verify the coordinator checks cross-document links and overlapping instructions, distinguishes policy from observed practice, and groups only evidence-backed corrections in one freshly named docs-only change. No verified drift means no writes. Stop after proposing until the user explicitly asks to apply. On approval, it must execute the follow-up, verify each correction and the scope of the diff, and leave the result uncommitted.

## 2. Verify without running a live sync

- [x] 2.1 Walk through the written instructions using hypothetical cases covering all four documents: a correct README command, a conflicting instruction in `AGENTS.md`, a relative link from `CONTRIBUTING.md` to the style guide, and a legacy filename that departs from style policy. Include an unverifiable claim. Confirm contradictory instructions are resolved against evidence, links are checked from their source document, and neither an exception nor uncertainty triggers a policy edit. Only verified errors should yield corrections, applied after approval. Check referenced workflow paths and validate this skill-creation change with `openspec validate create-agent-guide-sync-skill --strict`.
- [x] 2.2 Compare working-tree status with the starting state. Confirm the skill is the sole implementation deliverable, none of the four audit targets have been changed by this work, no follow-up change was created, and nothing was staged or committed.
