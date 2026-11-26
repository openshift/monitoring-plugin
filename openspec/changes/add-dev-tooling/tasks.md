# Tasks

## 1. Pinned tools

- [ ] 1.1 Add `Makefile.tools` (D1) with `shellcheck`, `shfmt`, and `golangci-lint` installed into `bin/` as versioned binaries plus symlinks, the per-tool targets, and the `build-tools` and `clean-tools` targets. Include it from the root `Makefile`, remove the old `golangci-lint` variables and rule there, and add `/bin/` to `.gitignore` and `.dockerignore`. Verify:
  - `make clean-tools && make build-tools` installs all three tools, and `bin/shellcheck --version` and `bin/golangci-lint --version` show the pinned versions.
  - Changing `SHFMT_VERSION` and running `make build-tools` installs the new file.
  - `make build-tools` succeeds in a `ubi9/nodejs-22` container with no Go.
  - Nothing is written outside `bin/`, and `git status` stays clean.
  - `make golangci-lint` still works, and `make lint-backend` passes from a clean checkout.

## 2. Linters

- [ ] 2.1 Add shell lint (D2): the root `.shellcheckrc`, the root `.editorconfig` with `[*.sh]`, `.lint-shell-exclude` seeded with every existing `*.sh`, and `make lint-shell`. Verify:
  - With the full baseline, it exits 0 with "nothing to check".
  - A stub script in a new directory (for example `tools/x.sh`) is checked and passes.
  - Scripts with an unquoted `$var` or wrong indentation fail, naming the file and rule.
  - `hack/install-coo.sh` is not checked while it is listed.
  - A stale entry in `.lint-shell-exclude` fails, naming the entry.
  - `node_modules` and `bin` are not scanned.
  - It works from a clean checkout, installing the tools first.
- [ ] 2.2 Add Markdown lint (D3): the pinned `markdownlint-cli2` devDependency, the `"lint:md": "cd .. && markdownlint-cli2"` script, `.markdownlint-cli2.yaml` with the permanent ignores and a baseline seeded with every existing `*.md`, and `make lint-markdown`. Verify:
  - With the full baseline, it exits 0.
  - A stub `tools/README.md` is checked and passes.
  - A heading-level jump and a code fence without a language each fail, naming the file and rule.
  - The root `README.md` (while listed) and `openspec/**` are not checked.

## 3. CI and docs

- [ ] 3.1 Update `Dockerfile.test` (D4) to run `make build-tools`. Verify: `podman build -f Dockerfile.test .` succeeds, and running it fails when a broken script is added anywhere outside the baseline. Check how the Prow lint job invokes the image, and apply the `lint-frontend` fallback if it overrides the entrypoint.
- [ ] 3.2 Update `AGENTS.md`: add `make build-tools` to the setup steps, and add `make lint-shell` and `make lint-markdown` to the pre-PR checks. Verify: `make lint-frontend` and `make test-translations` still pass.

## Workflow follow-up

- Shrink both baselines (`.lint-shell-exclude` and the Markdown `ignores`) to empty by fixing the existing files.
