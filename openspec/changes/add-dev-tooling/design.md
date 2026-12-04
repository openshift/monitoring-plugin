# Design

## Context

See proposal.md. These current-state facts shape the design:
- The root `Makefile` installs `golangci-lint` into `_output/tools/bin` by piping golangci-lint's `install.sh` script from `master` into `sh`. It skips the install if the file exists, so version bumps are ignored.
- `Dockerfile.test` (`ubi9/nodejs-22`, with no Go toolchain) is the CI lint image. Its entrypoint is `make lint-frontend`, and it copies only `web/` and `scripts/`.
- `.dockerignore` excludes `.git`, so file discovery cannot rely on `git ls-files`.
- The repo uses Prettier 3 (`web/.prettierrc.yml`). Existing bash scripts in `hack/` and `scripts/` use 4-space indentation.
- Project rule: Node tools run through npm scripts, never through `npx`. npm scripts are kept for frontend tooling; repository-wide shell and Markdown lint run from Make.

## Goals / Non-Goals

**Goals:** pinned and reproducible lint tools that install on first use, the same versions locally and in CI, and minimal Make code.

**Non-Goals:** fixing existing scripts, and tools that npm already manages.

## Decisions

### D1. `Makefile.tools` with versioned binaries
`Makefile.tools` is included from the root `Makefile`.

```make
LOCALBIN ?= $(CURDIR)/bin
SHELLCHECK_VERSION    ?= v0.11.0   # final versions chosen at implementation, each released ≥2 weeks earlier
SHFMT_VERSION         ?= v3.12.0
RUMDL_VERSION         ?= v0.3.4
GOLANGCI_LINT_VERSION ?= v2.11.3   # carried over from the root Makefile
SHELLCHECK    = $(LOCALBIN)/shellcheck-$(SHELLCHECK_VERSION)
SHFMT         = $(LOCALBIN)/shfmt-$(SHFMT_VERSION)
RUMDL         = $(LOCALBIN)/rumdl-$(RUMDL_VERSION)
GOLANGCI_LINT = $(LOCALBIN)/golangci-lint-$(GOLANGCI_LINT_VERSION)

$(SHELLCHECK):    ; <download release tarball for $(OS)/$(ARCH)>, extract, then ln -sf to $(LOCALBIN)/shellcheck
$(SHFMT):         ; <download release binary>, chmod +x, then ln -sf to $(LOCALBIN)/shfmt
$(RUMDL):         ; <download release tarball>, extract, then ln -sf to $(LOCALBIN)/rumdl
$(GOLANGCI_LINT): ; <download release tarball>, extract, then ln -sf to $(LOCALBIN)/golangci-lint
.PHONY: shellcheck shfmt golangci-lint tools clean-tools
shellcheck: $(SHELLCHECK)
shfmt: $(SHFMT)
golangci-lint: $(GOLANGCI_LINT)
tools: $(SHELLCHECK) $(SHFMT) $(GOLANGCI_LINT)
clean-tools: ; rm -rf $(LOCALBIN)
```

- **Location.** `bin/` at the repository root, as in perses-operator. `/bin/` is anchored in `.gitignore` so only the root folder is ignored. It is also added to `.dockerignore`, so a broad `COPY` (as in `Dockerfile.art`) can't bring a host-built binary (for example a macOS one) into the image, where Make would treat it as up to date and skip the download.
- **Targets.** As in perses-operator, there is a single command (`tools`) that installs everything, and each tool also has its own phony target. The existing `make golangci-lint` keeps working, and `lint-backend` depends on `$(GOLANGCI_LINT)`.
- **Versions in file names.** Because the file name includes the version, Make's own file-based rules reinstall on a bump. No version parsing or `validate-tools` target is needed.
- **Platform.** OS and architecture come from `uname -s` and `uname -m`, not `go env`, so tool installs do not require Go. Architecture names are mapped per tool: shellcheck and rumdl use `x86_64` and `aarch64` (rumdl as Rust target triples: `<arch>-apple-darwin`, `<arch>-unknown-linux-musl`), while shfmt and golangci-lint use `amd64` and `arm64`. golangci-lint asset names drop the `v` (`golangci-lint-2.11.3-linux-amd64.tar.gz`). Other architectures (ppc64le, s390x) are not rejected when the Makefile is parsed, because the full checkout (as in `Dockerfile.art`) contains `Makefile.tools` and multi-arch image builds run unrelated targets there; only a tool install fails, with a clear message.
- **Build contexts.** The root `Makefile` uses `-include Makefile.tools`, so image Dockerfiles copy only `Makefile` and their builder stages carry no tool definitions; only `Dockerfile.test`, which runs the lint targets, copies `Makefile.tools`.
- **Downloads.** `curl -fsSL --retry 5` into a temp file, then move into place, so an interrupted download never leaves a partial binary.

*Alternatives considered:*
- *perses-style "skip if the file exists".* Rejected because version bumps would be silently ignored until `clean-tools`. Today's `golangci-lint` rule has this problem.
- *perses-style `go install` for Go tools (`shfmt`, `golangci-lint`).* Rejected because tool installation must not require a Go toolchain. Release downloads, which perses-operator already uses for shellcheck, work everywhere.
- *golangci-lint's `install.sh`.* Rejected because the script is fetched unpinned from `master` and piped into `sh`.
- *A container-image fallback.* Rejected because it needs a container runtime and keeps versions in a second place.
- *The npm `shellcheck` wrapper.* Rejected because it downloads at install time, which breaks hermetic Konflux builds.

### D2. Shell lint
- The root `.shellcheckrc` sets `shell=bash` and `external-sources=true`, so sourced libraries are followed. shellcheck searches parent directories for its config, so the settings apply to every script, including in editors.
- The root `.editorconfig` holds the `shfmt` settings under `[*.sh]`: 4-space indent (matching existing scripts), switch-case indent, and binary operators at line start.
- `.shellignore` holds every shell lint exclusion as gitignore-style patterns (no `!` negation): `dir/` excludes everything under a directory, a pattern without a slash matches at any depth, a leading or middle slash anchors it to the repository root, and `*`/`**/` glob. It has two parts:
  - Permanent: `/.git/`, `node_modules/`, `/bin/`, `/web/dist/`, and `**/.husky/_/` (generated or dependency scripts), plus `/web/cypress/`, which is being removed from the repository.
  - Baseline: directories whose existing scripts are not yet lint-clean (`.agents/`, `web/i18n-scripts/`). Folder entries keep the list short, but new scripts added to those directories are not linted either until the entry is removed. Scripts in `hack/` and `scripts/` were fixed and are linted. The baseline only shrinks.
- `scripts/shell-files.sh` converts the patterns to regular expressions with gitignore semantics (`*` and `?` never match `/`, `**/` matches zero or more directories, a trailing `/**` matches everything inside) and prints the scripts to lint: the whole repository, or only its arguments (relative to the caller, or absolute). In a git checkout, candidates come from `git ls-files --cached --others --exclude-standard`, so gitignored files and nested worktrees are skipped; the CI image has no `.git`, so there the tree is walked with `find`. A file passed explicitly is linted even when gitignored, and an argument that does not exist is an error. Literal patterns also prune the `find` walk, so dependency directories such as `node_modules` are never traversed; every pattern is then matched in bash against the file and each of its parent directories. It fails, naming the entry, when an exact file entry (anchored, no glob, no trailing slash) does not exist; directory and glob entries are not checked, as with gitignore.
- `lint-shell: $(SHELLCHECK) $(SHFMT)` runs the script; if nothing is left it prints "nothing to check" and exits 0, otherwise it runs `$(SHELLCHECK) --severity=style` and `$(SHFMT) -d`.

*Alternative considered:* scoping shell lint by directory. Rejected because new scripts outside those directories would go unlinted.

### D3. Markdown lint
- `rumdl` (MIT, Rust) is installed by `Makefile.tools` like the other tools: a release tarball per OS and architecture, with the static musl build on Linux. It implements markdownlint's rules under the same IDs, plus newer rules such as cross-file link checks (MD057), and provides `rumdl check` and `rumdl fmt`.
- The root `.rumdl.toml`:
  - disables `MD013` (line length), `MD060` (table pipe alignment), and the rules in markdownlint's `prettier` style, listed by ID because rumdl has no preset for it;
  - sets `MD024` to `siblings-only`;
  - keeps `respect_gitignore = true`, so git-ignored local docs are skipped;
  - `exclude`s only dependency, build, and tool-managed paths: `**/node_modules/**`, `bin/**`, `web/dist/**`, `.claude/**`, `.pi/**`, and `.agents/skills/openspec-*/**` (prompts and skills regenerated by `openspec init`/`update`), plus `web/cypress/**`, which is being removed from the repository. OpenSpec changes and specs under `openspec/` are authored docs and are linted; `rumdl fmt` keeps them valid for `openspec validate`.
- There is no baseline: existing docs are fixed in this change, with `rumdl fmt` first and then by hand.
- `lint-markdown: $(RUMDL)` runs `rumdl check .` from the repository root. If no files match, it exits 0.

*Alternatives considered:*
- *`markdownlint-cli2` as a `web/` devDependency.* Used first, then replaced: it ran Markdown lint through npm scripts, and its version lived outside `Makefile.tools`.
- *`mdl` (Ruby markdownlint).* Rejected because it needs a Ruby runtime rather than a single binary.
- *Prettier alone for Markdown.* Rejected because it formats but misses structural issues.
- *Linting only the directories new docs go into.* Rejected for the same reason as shell lint: new docs elsewhere would go unlinted.

### D4. CI wiring
`Dockerfile.test` additionally copies `Makefile.tools` and runs `make tools`. After the npm-install layer, it copies the repository (`COPY . .`) instead of only `web/` and `scripts/`, so every script, doc and config file is present. `.dockerignore` mirrors `.gitignore`, so the build context matches a clean checkout: local files such as the bridge token and CA files written by `start-console.sh`, editor and agent settings, and build output never reach the image. New local or secret files must be added to both files. It copies the Go toolchain from `ubi9/go-toolset:1.26` (the image `Dockerfile` builds with, matching `go.mod`) with `GOTOOLCHAIN=local` and `CGO_ENABLED=0`, and caches modules with `go mod download`, so `lint-backend` runs with the golangci-lint that `make tools` installs. `lint-backend` runs `go mod tidy -diff`, which fails on an untidy `go.mod` without rewriting it. The entrypoint is `make lint`, a new target that runs `lint-frontend`, `lint-backend`, `lint-shell` and `lint-markdown`. `lint-frontend` does not call the new targets, so a shell or Markdown failure (or a tool download failure) never hides ESLint and TypeScript results. Patterns in `.dockerignore` are anchored to the repository's own paths (`web/node_modules`, `/tasks/`, ...) instead of `**/`, because `Dockerfile.art` also copies the `$REMOTE_SOURCES` Go module cache, where an any-depth pattern would drop dependency directories named, for example, `dist` or `tasks`.

### D5. Format targets and pre-commit hook
- Lint targets only check. `format-shell: $(SHFMT)` runs `shfmt -w` over the same file list as `lint-shell` (baseline applied), and `format-markdown: $(RUMDL)` runs `rumdl fmt`. Both accept `FILES="a b"` to limit the run: scripts for the shell targets (the baseline still applies) and docs for the Markdown targets, passed straight to rumdl, whose `.rumdl.toml` excludes still apply. The Makefile does no Markdown file selection of its own; rumdl rejects non-Markdown paths, so the pre-commit hook splits staged files by type.
- `format-markdown` exits 0 after applying fixes even if unfixable issues remain (`rumdl fmt`'s formatter-style exit codes); `lint-markdown` reports those.
- `web/.husky/pre-commit` (husky's hooks path is `web/.husky`) runs `make lint-shell` and `make lint-markdown` with `FILES=` set to the staged `*.sh` and `*.md` files, so it checks exactly what CI checks. If a check fails, it runs the matching format target on those files and blocks the commit; the developer reviews the fixes, stages them and commits again. It never stages anything itself, which keeps it simple and avoids committing unreviewed changes. File names with spaces are not supported, since `FILES=` is split on spaces. The hooks source husky's generated, gitignored `_/husky.sh`, so every fresh clone or worktree needs `make install-frontend` before committing; this is documented in `CONTRIBUTING.md`. `git commit --no-verify` bypasses the hook.

*Alternatives considered:*
- *A hook that formats but never blocks.* Used first, then replaced: unfixable issues only showed up in CI, costing another push and CI run.
- *Lint targets that fix in place.* Rejected because CI would silently fix fixable issues in its container and pass.

## Risks / Trade-offs

- **[Risk] rumdl is younger than markdownlint and releases almost daily.** → Mitigation: the version is pinned in `Makefile.tools` and bumped deliberately; rule IDs match markdownlint, so switching back only needs a config translation.
- **[Risk] Release asset names change.** → Mitigation: one explicit download rule per tool. The CI image build fails loudly.
- **[Risk] The Prow job overrides the image entrypoint** with `make lint-frontend`, skipping the backend, shell and Markdown checks. → Mitigation: point the job at `make lint`.
- **[Trade-off] Baselined directories stay unlinted**, including new scripts added to them, until they are removed from `.shellignore`. → Accepted to avoid behavior changes in scripts and keep the list short. The list is visible and only shrinks.
- **[Trade-off] Fixing existing docs is churn.** → Accepted so every doc is linted now. The fixes are structural (code-fence languages, headings, URLs) and do not change meaning.

## Migration Plan

Independent of other changes, with no ordering constraint. Rollback is to delete `Makefile.tools`, the config files, and the targets, and to revert `Dockerfile.test` and the root `Makefile`'s `golangci-lint` rule. Contributors can delete their old `_output/tools/bin`. `_output/` stays in `.gitignore`.
