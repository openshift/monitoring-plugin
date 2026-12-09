# Proposal

## Why

At `aa263969` (initial `git status --short`: empty), following the MCP quick start selects the wrong plugin identity, the DevSpace instructions omit a cluster-wide side effect, and several test commands do not select the tests they claim. Contributors should be able to follow the guides without guessing which source file supersedes them.

## What Changes

- **README.md:** Correct feature registration, image and DevSpace behavior, local prerequisites, MP/MCP startup and state selection. Distinguish cluster resources from local services in the Perses, logging, troubleshooting and tracing instructions.
- **AGENTS.md:** Align feature-development pointers, source examples, test discovery and commands, backport guidance and the local bridge authorization caveat with the checkout.
- **CONTRIBUTING.md:** Correct setup and troubleshooting commands, links, code examples, test and lint scope, and the translation generation/check workflow.
- **docs/STYLEGUIDE.md:** Point out the maintained naming convention specifically for Incidents Cypress regression specs. Do not rename files or infer a general Cypress naming policy.

## Capabilities

### New Capabilities

None (`skip_specs: true`).

### Modified Capabilities

None. This documents existing behavior.

## Impact

All four documents were audited from opening text through their final headings, including examples and links. `tasks.md` lists the affected headings, corrections and source checks. Outside this change's planning artifacts only the four documents are edit targets; implementation, dependencies, generated files and contributor policy are unchanged.

**Not settled by this audit:** release support/version tables and default installation guarantees; Prow/Tide labels, title and QE requirements, CI/release ownership; the threshold for mandatory E2E coverage; live cluster/operator behavior, external setup scripts, client-specific skill invocation and Slack links. Leave these questions out of the edits. No documented workflows were run.
