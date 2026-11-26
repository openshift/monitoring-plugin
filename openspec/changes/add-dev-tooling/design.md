# Design

## Context

See proposal.md. These current-state facts shape the design:
- The root `Makefile` installs `golangci-lint` into `_output/tools/bin` by piping golangci-lint's `install.sh` script from `master` into `sh`. It skips the install if the file exists, so version bumps are ignored.
- `Dockerfile.test` (`ubi9/nodejs-22`, with no Go toolchain) is the CI lint image. Its entrypoint is `make lint-frontend`, and it copies only `web/` and `scripts/`.
- `.dockerignore` excludes `.git`, so file discovery cannot rely on `git ls-files`.
- The repo uses Prettier 3 (`web/.prettierrc.yml`). Existing bash scripts in `hack/` and `scripts/` use 4-space indentation.
- Project rule: Node tools run through npm scripts, never through `npx`.

## Goals / Non-Goals

**Goals:** pinned and reproducible lint tools that install on first use, the same versions locally and in CI, and minimal Make code.

**Non-Goals:** fixing existing scripts or docs, and tools that npm already manages.

## Decisions

### D1. `Makefile.tools` with versioned binaries
`Makefile.tools` is included from the root `Makefile`.

```make
LOCALBIN ?= $(CURDIR)/bin
SHELLCHECK_VERSION    ?= v0.11.0   # final versions chosen at implementation, each released ≥2 weeks earlier
SHFMT_VERSION         ?= v3.12.0
GOLANGCI_LINT_VERSION ?= v2.11.3   # carried over from the root Makefile
SHELLCHECK    = $(LOCALBIN)/shellcheck-$(SHELLCHECK_VERSION)
SHFMT         = $(LOCALBIN)/shfmt-$(SHFMT_VERSION)
GOLANGCI_LINT = $(LOCALBIN)/golangci-lint-$(GOLANGCI_LINT_VERSION)

$(SHELLCHECK):    ; <download release tarball for $(OS)/$(ARCH)>, extract, then ln -sf to $(LOCALBIN)/shellcheck
$(SHFMT):         ; <download release binary>, chmod +x, then ln -sf to $(LOCALBIN)/shfmt
$(GOLANGCI_LINT): ; <download release tarball>, extract, then ln -sf to $(LOCALBIN)/golangci-lint
.PHONY: shellcheck shfmt golangci-lint build-tools clean-tools
shellcheck: $(SHELLCHECK)
shfmt: $(SHFMT)
golangci-lint: $(GOLANGCI_LINT)
build-tools: $(SHELLCHECK) $(SHFMT) $(GOLANGCI_LINT)
clean-tools: ; rm -rf $(LOCALBIN)
```

- **Location.** `bin/` at the repository root, as in perses-operator. `/bin/` is anchored in `.gitignore` so only the root folder is ignored. It is also added to `.dockerignore`, so `COPY . .` can't bring a host-built binary (for example a macOS one) into the image, where Make would treat it as up to date and skip the download.
- **Targets.** As in perses-operator, `build-tools` is the single command that installs everything, and each tool also has its own phony target. The existing `make golangci-lint` keeps working, and `lint-backend` depends on `$(GOLANGCI_LINT)`.
- **Versions in file names.** Because the file name includes the version, Make's own file-based rules reinstall on a bump. No version parsing or `validate-tools` target is needed.
- **Platform.** OS and architecture come from `uname -s` and `uname -m`, not `go env`, because the CI image has no Go. Architecture names are mapped per tool: shellcheck uses `x86_64` and `aarch64`, while shfmt and golangci-lint use `amd64` and `arm64`. golangci-lint asset names drop the `v` (`golangci-lint-2.11.3-linux-amd64.tar.gz`).
- **Downloads.** `curl -fsSL --retry 5` into a temp file, then move into place, so an interrupted download never leaves a partial binary.

*Alternatives considered:*
- *perses-style "skip if the file exists".* Rejected because version bumps would be silently ignored until `clean-tools`. Today's `golangci-lint` rule has this problem.
- *perses-style `go install` for Go tools (`shfmt`, `golangci-lint`).* Rejected because the CI lint image has no Go toolchain. Release downloads, which perses-operator already uses for shellcheck, work everywhere.
- *golangci-lint's `install.sh`.* Rejected because the script is fetched unpinned from `master` and piped into `sh`.
- *A container-image fallback.* Rejected because it needs a container runtime and keeps versions in a second place.
- *The npm `shellcheck` wrapper.* Rejected because it downloads at install time, which breaks hermetic Konflux builds.

### D2. Shell lint
- The root `.shellcheckrc` sets `shell=bash` and `external-sources=true`, so sourced libraries are followed. shellcheck searches parent directories for its config, so the settings apply to every script, including in editors.
- The root `.editorconfig` holds the `shfmt` settings under `[*.sh]`: 4-space indent (matching existing scripts), switch-case indent, and binary operators at line start.
- `.lint-shell-exclude` lists repo-relative script paths, one per line, that are temporarily excluded. It is seeded at implementation with every existing `*.sh` and only shrinks.
- `lint-shell: $(SHELLCHECK) $(SHFMT)`:
  1. Collects files with `find . \( -path ./.git -o -path '*/node_modules' -o -path ./bin -o -path ./web/dist \) -prune -o -name '*.sh' -print`.
  2. Fails, naming the entry, if any path in `.lint-shell-exclude` does not exist.
  3. Filters out excluded paths (`grep -vxFf`).
  4. If nothing is left, prints "nothing to check" and exits 0. Otherwise runs `$(SHELLCHECK) --severity=style` and `$(SHFMT) -d`.

*Alternative considered:* scoping shell lint by directory. Rejected because new scripts outside those directories would go unlinted.

### D3. Markdown lint
- `markdownlint-cli2` is pinned as a `web/` devDependency, with `"lint:md": "cd .. && markdownlint-cli2"`. npm still puts `web/node_modules/.bin` on `PATH`, so the tool runs from the repository root and picks up the root config, without `npx`.
- The root `.markdownlint-cli2.yaml` sets `globs: ["**/*.md"]`, extends `markdownlint/style/prettier`, and disables `MD013` (line length). Its `ignores` has two parts:
  - Permanent: `**/node_modules/**`, `bin/**`, `web/dist/**`, `openspec/**`, and `.claude/**`, which hold dependency, build, or tool-managed docs.
  - Baseline: every existing doc, seeded at implementation. It only shrinks.
- `lint-markdown` runs `cd web && npm run lint:md`. If no files match, it exits 0.

*Alternatives considered:*
- *Prettier alone for Markdown.* Rejected because it formats but misses structural issues.
- *Linting only the directories new docs go into.* Rejected for the same reason as shell lint: new docs elsewhere would go unlinted.

### D4. CI wiring
`Dockerfile.test` additionally copies `Makefile.tools` and runs `make build-tools`. After the npm-install layer, it copies the repository (`COPY . .`, relying on `.dockerignore`) instead of only `web/` and `scripts/`, so every script and config file is present. It sets its entrypoint to `make lint-frontend lint-shell lint-markdown`. If the Prow job overrides the entrypoint instead of using it, `lint-frontend` calls the two new targets, so enforcement doesn't depend on a release-repo change.

## Risks / Trade-offs

- **[Risk] Release asset names change.** → Mitigation: one explicit download rule per tool. The CI image build fails loudly.
- **[Risk] The Prow job overrides the image entrypoint.** → Mitigation: the D4 fallback through `lint-frontend`.
- **[Trade-off] Baselined scripts and docs stay unlinted** until they are removed from `.lint-shell-exclude` or the Markdown `ignores`. → Accepted to avoid unrelated churn. Both lists are visible and only shrink.
- **[Trade-off] markdownlint-cli2 doesn't report stale `ignores` entries.** → Unlike the shell baseline, a stale Markdown entry goes unnoticed. It is harmless, and is cleaned up when the baseline shrinks.

## Migration Plan

Independent of other changes, with no ordering constraint. Rollback is to delete `Makefile.tools`, the config files, and the targets, and to revert `Dockerfile.test` and the root `Makefile`'s `golangci-lint` rule. Contributors can delete their old `_output/tools/bin`. `_output/` stays in `.gitignore`.
