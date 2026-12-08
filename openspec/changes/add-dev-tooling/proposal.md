# Proposal

## Why

The repo has no shell or Markdown linting. Non-npm tools are installed by hand, or, for `golangci-lint`, through a one-off Makefile target that runs an unpinned installer script. This change adds pinned, project-local tools and repo-wide linters, so every new script and doc is checked from now on. Existing scripts are baselined out; existing docs are fixed in this change.

## What Changes

- **`make tools`**: a new `Makefile.tools`, included from the root `Makefile`, modeled on [perses-operator's `Makefile.tools`](https://github.com/perses/perses-operator/blob/main/Makefile.tools), which installs pinned binaries into the project's `bin/`.
  - It is the single place for pinned versions of non-npm binaries.
  - Tools install into a project-root `bin/` (git-ignored and docker-ignored), as perses-operator does, under versioned file names (for example `shellcheck-v0.11.0`) with a plain-name symlink, so bumping a version reinstalls automatically.
  - It provides `make tools` (installs every tool), `make clean-tools`, and one target per tool.
  - It holds `shellcheck`, `shfmt`, `rumdl`, `golangci-lint`, and `rg` (ripgrep, used to list the scripts to lint). `golangci-lint` moves out of the root `Makefile` and stops using golangci-lint's unpinned `install.sh` script from `master`.
- **Shell linting**: `make lint-shell` runs `shellcheck` and `shfmt -d` (through `scripts/shell-lint.sh`) over every `*.sh` in the repository except those matched by `.shellignore`, a gitignore-style list holding the never-linted directories and a baseline of directories with existing scripts that only shrinks. Both tools install on first use.
- **Markdown linting**: `make lint-markdown` runs `rumdl check` (a standalone binary from `Makefile.tools`) over every `*.md` in the repository, except dependency, build, and tool-managed directories, using a Prettier-compatible style. There is no Markdown baseline: existing docs are fixed in this change.
- **Formatting**: `make format-shell` (`shfmt -w`) and `make format-markdown` (`rumdl fmt`) apply automatic fixes over the same files lint checks. `make format` runs them together with the frontend's `lint-fix` and `format-backend` (`go mod tidy` and `golangci-lint fmt`). Lint targets only check, so CI never rewrites files; on failure they point to `make format`. Shell and Markdown lint and format run only from Make; npm scripts stay frontend-only. The existing `web/.husky/pre-push` hook also runs `make lint-shell` and `make lint-markdown`, without modifying files.
- **CI**: the existing lint image (`Dockerfile.test`) installs the tools with `make tools` and runs them through a new `make lint` target (`lint-frontend`, `lint-backend`, `lint-shell` and `lint-markdown`); `lint-frontend` itself stays limited to the frontend. The image gets Go from `ubi9/go-toolset` so `lint-backend` runs in CI, and `lint-backend` uses `go mod tidy -diff` so it only checks.
- **Scope**: both linters cover the whole repository. Scripts in `hack/` and `scripts/` are fixed; other existing scripts are baselined out by directory; existing docs are fixed. If nothing is left to check, the lint targets pass.

## Capabilities

### New Capabilities

- `dev-tooling/tool-installation`: Pinned, project-local installation of the non-npm binaries that development and CI need, through a single command.
- `dev-tooling/shell-and-markdown-lint`: Static analysis and formatting checks for bash scripts, and structural linting for Markdown docs, both across the repository (with a baseline of excluded script directories), plus separate format targets and a pre-push check.

### Modified Capabilities

<!-- None: there are no existing specs in openspec/specs/. -->

## Impact

- **New files**: `Makefile.tools`, `.rumdl.toml`, a root `.shellcheckrc`, `.shellignore`, `scripts/shell-lint.sh`, and `.editorconfig` with shell formatting settings.
- **Modified files**:
  - `Makefile`: `include Makefile.tools`, new `lint`, `lint-shell`, `lint-markdown`, `format`, `format-frontend`, `format-backend`, `format-shell`, and `format-markdown` targets, `make install` also installing the tools, and removal of the `golangci-lint` variables and install rule (`lint-backend` uses `$(GOLANGCI_LINT)` from `Makefile.tools`).
  - `.gitignore` and `.dockerignore`: add `/bin/`; directory entries end in `/`.
  - `web/.husky/pre-push`: also runs `make lint-shell` and `make lint-markdown`.
  - Existing Markdown docs: fixed to pass `lint-markdown`.
  - `Dockerfile.test`: run `make tools` and the new targets.
  - `AGENTS.md`: `make install` as the setup step, `make lint` in the pre-PR checklist, and `make format`.
- **Unchanged**: the existing lint targets, and existing scripts.
- **Follow-ups**:
  - Shrink the `.shellignore` baseline (`.agents/`, `web/i18n-scripts/`) to empty by fixing those scripts.
  - Enable `MD060` (table alignment) and reformat existing tables.
  - Pin the Go toolchain for local development (a `toolchain` line in `go.mod`), alongside the tools in `Makefile.tools`.
