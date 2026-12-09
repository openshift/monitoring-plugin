# Tasks

## 1. Pinned tools

- [x] 1.1 Add `Makefile.tools` (D1) with `shellcheck`, `shfmt`, and `golangci-lint` installed into `bin/` as versioned binaries plus symlinks, the per-tool targets, and the `tools` and `clean-tools` targets. Include it from the root `Makefile`, remove the old `golangci-lint` variables and rule there, and add `/bin/` to `.gitignore` and `.dockerignore`. Verify:
  - `make clean-tools && make tools` installs all three tools, and `bin/shellcheck --version` and `bin/golangci-lint --version` show the pinned versions.
  - Changing `SHFMT_VERSION` and running `make tools` installs the new file.
  - `make tools` succeeds in a `ubi9/nodejs-22` container with no Go.
  - Nothing is written outside `bin/`, and `git status` stays clean.
  - `make golangci-lint` still works, and `make lint-backend` passes from a clean checkout.

## 2. Linters

- [x] 2.1 Add shell lint (D2): the root `.shellcheckrc`, the root `.editorconfig` with `[*.sh]`, `.shellignore` seeded with every existing `*.sh`, and `make lint-shell`. Verify:
  - With the full baseline, it exits 0 with "nothing to check".
  - A stub script in a new directory (for example `tools/x.sh`) is checked and passes.
  - Scripts with an unquoted `$var` or wrong indentation fail, naming the file and rule.
  - `hack/install-coo.sh` is not checked while it is listed.
  - A stale entry in `.shellignore` fails, naming the entry.
  - `node_modules` and `bin` are not scanned.
  - It works from a clean checkout, installing the tools first.
- [x] 2.2 Add Markdown lint (D3): the pinned `markdownlint-cli2` devDependency, the `"lint:md": "cd .. && markdownlint-cli2"` script, `.markdownlint-cli2.yaml` with the permanent ignores and a baseline seeded with every existing `*.md`, and `make lint-markdown`. Verify:
  - With the full baseline, it exits 0.
  - A stub `tools/README.md` is checked and passes.
  - A heading-level jump and a code fence without a language each fail, naming the file and rule.
  - The root `README.md` (while listed) and `openspec/**` are not checked.
- [x] 2.3 Remove the Markdown baseline (D3): drop the baseline `ignores`, add `.pi/**` and `.agents/skills/openspec-*/**` to the permanent ignores, disable `MD060`, and set `gitignore: true`. Fix every existing doc, with `--fix` first and then by hand. Verify: `make lint-markdown` exits 0 and checks every non-ignored doc, and a violation added to `README.md` fails.
- [x] 2.4 Add format targets and the pre-commit hook (D5): `format-shell`, `format-markdown`, the `format:md` script, `FILES=` support, and `web/.husky/pre-commit`. Verify:
  - `lint-shell` and `lint-markdown` never modify files.
  - `format-shell` fixes indentation in a non-baselined script and leaves baselined scripts untouched.
  - `format-markdown` fixes a fixable issue, and `FILES=` limits it to the listed files.
  - Committing a badly formatted staged script and doc blocks the commit and formats them in the working tree, unstaged; committing again after `git add` succeeds.
- [x] 2.5 Replace `markdownlint-cli2` with `rumdl` (D3, D5): add `rumdl` to `Makefile.tools`, point `lint-markdown` and `format-markdown` at it, replace `.markdownlint-cli2.yaml` with `.rumdl.toml`, remove the devDependency and the `lint:md` and `format:md` scripts from `web/package.json` (lockfile regenerated with Node 22), and fix the new findings in existing docs. Verify:
  - `make lint-markdown` exits 0 over the same docs, and a heading-level jump and a code fence without a language each fail, naming the file and rule.
  - `openspec/**` and the root `README.md` violations behave as before (excluded and checked, respectively).
  - It works with `web/node_modules` absent, and `make tools` installs `rumdl` in the `ubi9/nodejs-22` image.
  - `format-markdown` and the pre-commit hook still format staged docs, and `FILES=` still limits the run.
  - `web/package.json` has no Markdown tooling, and `podman build -f Dockerfile.test .` succeeds and fails on a broken doc.
- [x] 2.6 Make `.shellignore` gitignore-style (D2): move the hardcoded `find` exclusions into it, add `scripts/shell-files.sh` to resolve the patterns, and use it from `lint-shell` and `format-shell`. Verify:
  - `make lint-shell` passes, linting only the new script, and the file list matches the previous logic.
  - A script under an excluded directory (for example `node_modules/`, at any depth) is skipped, including when passed with `FILES=`.
  - A new script next to baselined ones (for example `hack/new.sh`) is checked.
  - A stale file entry fails naming it; a missing excluded directory (`/web/dist/`) does not.
  - Works in the CI image, which has no `.git`.
- [x] 2.7 Lint OpenSpec planning docs (D3): drop `openspec/**` from the `.rumdl.toml` excludes, keeping the generated prompts and skills excluded, and fix the findings. Verify: `make lint-markdown` checks the `openspec/` docs and passes, a violation there fails, and `openspec validate` and the task progress are unchanged after `make format-markdown`.
- [x] 2.8 Exclude `web/cypress/`, which is being removed, from both linters: `/web/cypress/` in the permanent section of `.shellignore` and `web/cypress/**` in the `.rumdl.toml` excludes. Verify: `make lint-shell` and `make lint-markdown` pass and list nothing under `web/cypress/`.
- [x] 2.9 Fix the `hack/` and `scripts/` scripts and switch the `.shellignore` baseline to directories (D2). Verify: `make lint-shell` passes, `scripts/start-console.sh` builds identical container commands before and after, and `make test-translations` keeps its exit codes.

## 3. CI and docs

- [x] 3.1 Update `Dockerfile.test` (D4) to run `make tools`. Verify: `podman build -f Dockerfile.test .` succeeds, and running it fails when a broken script is added anywhere outside the baseline. Check how the Prow lint job invokes the image, and apply the `lint-frontend` fallback if it overrides the entrypoint.
- [x] 3.2 Update `AGENTS.md`: add `make tools` to the setup steps, and add `make lint-shell` and `make lint-markdown` to the pre-PR checks, and document `make format-shell` and `make format-markdown`. Verify: `make lint-frontend` and `make test-translations` still pass.

## 4. Review feedback

- [x] 4.1 Replace `scripts/shell-files.sh` with ripgrep (D2): add `rg` to `Makefile.tools`, and move the `lint-shell`/`format-shell` logic into `scripts/shell-lint.sh`. Verify: `make lint-shell` lists the same scripts as before, a broken script outside the baseline fails it, and `make tools` installs `rg`.
- [x] 4.2 Move the hook to pre-push (D5): delete `web/.husky/pre-commit`, and run `make lint-shell lint-markdown` from `web/.husky/pre-push` without modifying files.
- [x] 4.3 Add `make format`, `format-frontend` and `format-backend` (D5), and have `lint-backend`, `lint-shell` and `lint-markdown` point to `make format` on failure. Verify: a fixable violation fails lint with the hint, and `make format` fixes it.
- [x] 4.4 `make install` installs the tools; update `AGENTS.md` and `CONTRIBUTING.md` (setup, `make lint`, `make format`, pre-push troubleshooting) and remove the duplicated husky paragraph.
- [x] 4.5 Use one path style across `.shellignore`, `.gitignore` and `.dockerignore` (D2).
- [x] 4.6 Enable `MD060` with the `aligned` style in `.rumdl.toml` (D3), and reformat the existing tables with `make format-markdown`. Verify: `make lint-markdown` passes, and a misaligned table fails it and is fixed by `make format-markdown`.

## Workflow follow-up

- Shrink the `.shellignore` baseline (`.agents/`, `web/i18n-scripts/`) to empty by fixing those scripts.
- Pin the Go toolchain for local development (a `toolchain` line in `go.mod`).
