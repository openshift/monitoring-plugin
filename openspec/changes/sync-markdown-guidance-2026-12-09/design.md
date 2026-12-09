# Design

## Context

The audit was static at `aa263969`. Coverage below includes the opening text and every child heading in each range. The ranges identify what was checked, not a mandate to rewrite those sections.

| Document           | Heading coverage (inclusive)                                                                                                                                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AGENTS.md          | Opening and Quick Start; Common Tasks & Workflows through Technical Documentation; Release & Testing (PR, unit, Cypress, browser and release sections); Skills through Additional Resources and closing text                                                                              |
| README.md          | Opening and Feature Flags; monitoring-plugin (Docker image through Local Development Troubleshooting, including the empty Deployment on cluster heading); monitoring-console-plugin (Dependencies through Distributed Tracing, including the Perses install and port-forward subsections) |
| CONTRIBUTING.md    | Opening and Table of Contents; Getting Started through Pull Request Process; Code Conventions (Naming through Go Backend Guidelines); Testing Requirements through Getting Help                                                                                                           |
| docs/STYLEGUIDE.md | Opening, File Naming Conventions and Existing files                                                                                                                                                                                                                                       |

## Goals / Non-Goals

Make the documented command, its working directory, its selection and its side effects agree. Do not turn developer defaults into claims about an operator deployment, change CI or cluster state, or expand style policy based on legacy filenames.

## Decisions

- **Keep MP and MCP startup examples distinct.** The frontend and bridge each select an identity; choosing the COO backend alone does not select MCP. Prefer a reference to the Make variable over another literal copy of a changing default feature set.
- **Keep test examples useful but narrow.** Describe what each glob selects rather than silently replacing a path filter with a tag suite. The tag scripts have independent exclusions. Refer to the dependency manifests where an exact version adds little value.
- **Use the maintained exception, not an inferred one.** The Incidents test guide names the regression spec pattern explicitly. Link to that narrow rule; ESLint's narrower enforcement scope does not exempt every unlinted file from the style guide.
- **Use static verification for operational examples.** Follow the target into its recipe or script, inspect the arguments and paths, and resolve each link in its containing document. Running an image push, cluster purge, dependency cleanup or test suite is neither necessary nor appropriate to verify this documentation patch.

## Risks / Trade-offs

- **Branch drift:** Re-read the evidence in each task immediately before editing. If it no longer supports the planned correction, stop rather than updating a command by guesswork.
- **Partial external evidence:** A local companion checkout is not proof of a published branch, supported version or deployed configuration. Explain distinctions established in this repo and leave the external links and policy questions reported in the proposal for separate confirmation.
