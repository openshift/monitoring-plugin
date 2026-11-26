# Spec Delta

## Purpose

Catches defects and formatting drift in the repository's bash scripts and Markdown docs before they merge, without forcing changes to existing files.

## ADDED Requirements

### Requirement: Shell scripts are statically analyzed and format-checked
Every bash script in the repository that is not listed in the shell lint exclusion baseline SHALL pass a static shell analyzer and a shell formatting check, run through one Make target.

#### Scenario: Shell defect
- **WHEN** a checked script expands a variable without quotes where the analyzer flags it
- **THEN** the shell lint target exits non-zero and names the file, line, and rule

#### Scenario: Unformatted script
- **WHEN** a checked script does not match the configured formatting
- **THEN** the shell lint target exits non-zero and prints the diff to apply

#### Scenario: Sourced libraries
- **WHEN** a script sources a shared library from the same directory tree
- **THEN** the analyzer follows the sourced file instead of reporting it as missing

### Requirement: Markdown documents are linted
Every Markdown document in the repository that is not excluded by the Markdown baseline or a tool-managed directory SHALL pass a Markdown linter whose style is compatible with the repository's existing formatter, run through one Make target.

#### Scenario: Markdown defect
- **WHEN** a checked document skips a heading level or has a fenced code block without a language
- **THEN** the Markdown lint target exits non-zero and names the file, line, and rule

### Requirement: Shell lint covers the repository with a shrinking baseline
The shell linter SHALL check every bash script in the repository except paths listed in a version-controlled exclusion baseline. Generated and dependency directories SHALL NOT be scanned. Every baseline entry SHALL refer to an existing file.

#### Scenario: New script anywhere
- **WHEN** a pull request adds a script in a directory that had no scripts before (for example `tools/x.sh`)
- **THEN** the shell lint target checks it

#### Scenario: Baselined script
- **WHEN** an existing script such as `hack/install-coo.sh` is listed in the baseline
- **THEN** the shell lint target does not check it

#### Scenario: Stale baseline entry
- **WHEN** the baseline lists a path that no longer exists
- **THEN** the shell lint target exits non-zero and names the stale entry

#### Scenario: Nothing to check
- **WHEN** every script in the repository is baselined
- **THEN** the shell lint target exits zero, reporting that there was nothing to check

### Requirement: Markdown lint covers the repository with a shrinking baseline
The Markdown linter SHALL check every Markdown document in the repository except paths listed in a version-controlled baseline. Dependency, build, and tool-managed directories SHALL NOT be checked.

#### Scenario: New doc anywhere
- **WHEN** a pull request adds a Markdown document in a directory that had none before (for example `tools/README.md`)
- **THEN** the Markdown lint target checks it

#### Scenario: Baselined doc
- **WHEN** an existing doc such as `README.md` is listed in the baseline
- **THEN** the Markdown lint target does not check it

#### Scenario: Tool-managed docs
- **WHEN** the Markdown lint target runs
- **THEN** documents under `openspec/` are not checked

#### Scenario: Nothing to check
- **WHEN** every document in the repository is excluded
- **THEN** the Markdown lint target exits zero

### Requirement: Lint is enforced in CI
The CI lint job SHALL run the shell and Markdown lint targets alongside the existing frontend lint.

#### Scenario: Failing file in a pull request
- **WHEN** a pull request adds a non-baselined script or doc anywhere in the repository that fails either linter
- **THEN** the CI lint job fails
