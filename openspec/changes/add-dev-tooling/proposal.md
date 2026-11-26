# Proposal

## Why

The repo has no shell or Markdown linting. Non-npm tools are installed by hand, or, for `golangci-lint`, through a one-off Makefile target that runs an unpinned installer script. This change adds pinned, project-local tools and repo-wide linters with a baseline of existing files, so every new script and doc is checked from now on without reformatting what already exists.

## What Changes

- **`make build-tools`**: a new `Makefile.tools`, included from the root `Makefile`, modeled on perses-operator's `Makefile.tools`.
  - It is the single place for pinned versions of non-npm binaries.
  - Tools install into a project-root `bin/` (git-ignored and docker-ignored), following perses-operator, under versioned file names (for example `shellcheck-v0.11.0`) with a plain-name symlink, so bumping a version reinstalls automatically.
  - It provides `make build-tools` (installs every tool), `make clean-tools`, and one target per tool.
  - It holds `shellcheck`, `shfmt`, and `golangci-lint`. `golangci-lint` moves out of the root `Makefile` and stops using golangci-lint's unpinned `install.sh` script from `master`.
- **Shell linting**: `make lint-shell` runs `shellcheck` and `shfmt -d` over every `*.sh` in the repository except those listed in `.lint-shell-exclude`, a baseline of existing scripts that only shrinks. Both tools install on first use.
- **Markdown linting**: `make lint-markdown` runs `markdownlint-cli2` (an npm devDependency in `web/`) over every `*.md` in the repository, except tool-managed directories and a baseline of existing docs listed in the `ignores` of `.markdownlint-cli2.yaml`, using a Prettier-compatible style.
- **CI**: the existing lint image (`Dockerfile.test`) installs the tools with `make build-tools` and runs the new lint targets with `lint-frontend`.
- **Scope**: both linters cover the whole repository, with existing files baselined out, so this change reformats nothing that already exists. If nothing is left to check, the lint targets pass.

## Capabilities

### New Capabilities

- `dev-tooling/tool-installation`: Pinned, project-local installation of the non-npm binaries that development and CI need, through a single command.
- `dev-tooling/shell-and-markdown-lint`: Static analysis and formatting checks for bash scripts, and structural linting for Markdown docs, both across the repository with a baseline of excluded existing files.

### Modified Capabilities

<!-- None: there are no existing specs in openspec/specs/. -->

## Impact

- **New files**: `Makefile.tools`, `.markdownlint-cli2.yaml`, a root `.shellcheckrc`, `.lint-shell-exclude`, and `.editorconfig` with shell formatting settings.
- **Modified files**:
  - `Makefile`: `include Makefile.tools`, new `lint-shell` and `lint-markdown` targets, and removal of the `golangci-lint` variables and install rule (`lint-backend` uses `$(GOLANGCI_LINT)` from `Makefile.tools`).
  - `.gitignore` and `.dockerignore`: add `/bin/`.
  - `web/package.json`: the `markdownlint-cli2` devDependency and a `lint:md` script.
  - `Dockerfile.test`: run `make build-tools` and the new targets.
  - `AGENTS.md`: `make build-tools` as a setup step, and the new lint commands in the pre-PR checklist.
- **Unchanged**: the existing lint targets, and existing scripts and docs.
- **Follow-ups**:
  - Shrink both baselines (`.lint-shell-exclude` and the Markdown `ignores`) to empty by fixing the existing files.
