# Contributing to OpenShift Monitoring Plugin

Thank you for your interest in contributing to the OpenShift Monitoring Plugin! This document provides guidelines for contributing code, submitting pull requests, and maintaining code quality.

## Table of Contents

- [Getting Started](#getting-started)
- [Agent Workflows](#agent-workflows)
- [Pull Request Process](#pull-request-process)
  - [PR Requirements](#pr-requirements)
  - [Labels and Review Process](#labels-and-review-process)
  - [Branch and Commit Guidelines](#branch-and-commit-guidelines)
- [Code Conventions](#code-conventions)
  - [Naming Conventions](#naming-conventions)
  - [React Component Patterns](#react-component-patterns)
  - [TypeScript Best Practices](#typescript-best-practices)
  - [Go Backend Guidelines](#go-backend-guidelines)
- [Testing Requirements](#testing-requirements)
- [Internationalization (i18n)](#internationalization-i18n)
- [Troubleshooting](#troubleshooting)
- [Getting Help](#getting-help)

---

## Getting Started

### Development Environment

Before you start contributing, ensure you have the following tools installed:

- [Node.js 22+](https://nodejs.org/en/) and [npm](https://www.npmjs.com/)
- Make and a [Go](https://go.dev/dl/) toolchain supporting the version in [go.mod](go.mod).
- [oc CLI](https://mirror.openshift.com/pub/openshift-v4/clients/oc/)
- [podman 3.2.0+](https://podman.io) or [Docker](https://www.docker.com/)
- An OpenShift cluster (for testing)

### Local Setup

1. **Clone the repository**:

   ```bash
   git clone https://github.com/openshift/monitoring-plugin.git
   cd monitoring-plugin
   ```

2. **Install dependencies**:

   ```bash
   make install
   ```

3. **Verify setup**:

   ```bash
   make lint
   ```

For detailed setup instructions, see [README.md](./README.md#local-development).

---

## Agent Workflows

Shared AI-agent workflows are stored as Agent Skills under `.agents/skills/`.
Use `$skill-name` in Codex and `/skill-name` in Claude Code or Cursor. For
example:

```text
$backport release-4.18 abc123
/cypress-run headless incidents
```

Clients without skill discovery can be directed to read
`.agents/skills/<name>/SKILL.md`. Tool permissions, approvals, and native
invocation syntax remain client-specific; the workflow body is shared.

---

## Pull Request Process

This project uses [Prow](https://docs.prow.k8s.io/) for CI/CD automation. Pull requests require specific labels to be merged, which are applied based on reviews from team members.

### PR Requirements

1. **Title format**: `JIRA_ISSUE: [release-x.y] Description`

   - Example: `OU-1234: [release-4.19] Add support for custom dashboards`
   - Example: `COO-456: Add support for custom datasources`

2. **Before submitting**, run the following checks locally and address any errors:

   ```bash
   make lint             # ESLint, TypeScript, Go, shell and Markdown checks
   make test-translations # Verify i18n keys
   make test-backend     # Go unit tests
   make test-frontend    # Vitest unit tests
   ```

3. **Required checks must pass** in CI before merging.

### Labels and Review Process

The Prow bot manages labels based on reviews. The following labels are required for a PR to be merged:

| Label          | Description            | How to Obtain                                                                |
| -------------- | ---------------------- | ---------------------------------------------------------------------------- |
| `/lgtm`        | Code review approval   | Wait for a reviewer to comment `/lgtm`, reviewers are automatically assigned |
| `/qe-approved` | QE verification passed | Applied when QE team reviews (if applicable)                                 |

### Example PR Review Flow

1. Contributor opens PR with proper title format
2. CI runs automatically (lint, tests, build)
3. Reviewer reviews code and comments `/lgtm`
4. If significant feature: QE team tests and applies `/qe-approved`
5. Prow bot merges the PR when all required labels are present

### Branch and Commit Guidelines

#### Branch Naming

Use descriptive branch names that reference the JIRA issue:

```text
ou-1234-feature-description
coo-1234-fix-bug-description
ou-1234-refactor-component
```

#### Commit Messages

- Use the format from <https://www.conventionalcommits.org/en/v1.0.0/>
- Reference the JIRA issue if applicable
- Keep commits focused and atomic
- Prefer multiple focused commits over one large commit

**Good commit message**:

```text
feat(alerts): add filter by severity

Add dropdown to filter alerts by severity level on the alerts page.
Users can now select critical, warning, or info severity filters.

Fixes OU-1234
```

**Avoid**:

```text
fixed stuff
update
changes
```

---

## Code Conventions

### Naming Conventions

#### Components

| Type              | Convention                    | Example                                                                                   |
| ----------------- | ----------------------------- | ----------------------------------------------------------------------------------------- |
| React Components  | PascalCase                    | `AlertsDetailsPage`, `SilenceForm`, `QueryBrowser`, `LoadingBox`, `EmptyBox`, `StatusBox` |
| Page Components   | PascalCase with `Page` suffix | `MetricsPage`, `TargetsPage`                                                              |
| HOCs              | camelCase with `with` prefix  | `withFallback`                                                                            |
| Regular functions | camelCase                     | `formatAlertLabel`, `buildPromQuery`, `handleNamespaceChange`                             |

#### Files

File naming conventions (TypeScript, Go, shell scripts, CSS, and more) are defined in the canonical **[Style Guide](docs/STYLEGUIDE.md)**. All new and renamed files must conform to those rules.

#### File Placement

The frontend source is split into two top-level directories under `web/src/`:

- **`web/src/features/`** — one subdirectory per product feature. Each feature directory follows an internal structure of `components/`, `pages/`, `hooks/`, `utils/`, `types/`, and `assets/` as needed. New feature-specific code goes here. Each new feature directory needs its own `OWNERS` file.
- **`web/src/shared/`** — code that is used by more than one feature. Organized by kind:

| Directory            | Contents                                     | Example files                                         |
| -------------------- | -------------------------------------------- | ----------------------------------------------------- |
| `shared/components/` | Reusable UI components                       | `Labels.tsx`, `SeverityBadge.tsx`, `QueryBrowser.tsx` |
| `shared/hooks/`      | Shared custom hooks                          | `useBoolean.ts`, `useAlerts.ts`, `usePerspective.tsx` |
| `shared/store/`      | Redux store, actions, reducers, thunks       | `store.ts`, `actions.ts`, `reducers.ts`               |
| `shared/contexts/`   | React contexts                               | `MonitoringContext.tsx`                               |
| `shared/constants/`  | Shared constants                             | `data-test.ts`, `query-params.ts`                     |
| `shared/types/`      | Shared TypeScript types                      | `types.ts`                                            |
| `shared/utils/`      | Shared pure utility functions                | `utils.ts`, `react-router-7-adapter.ts`               |
| `shared/assets/`     | Static assets (fonts, images)                | `codicon.ttf`                                         |
| `shared/console/`    | Vendored/adapted OpenShift Console internals | `utils/safe-fetch-hook.ts`, `graphs/`                 |

**Decision rules**:

- If a file is only ever imported by code inside a single feature directory, it belongs in that feature. If it is (or may be) imported by multiple features, it belongs in `shared/`.
- If a component or utility is only used by a single page, it should be co-located inside that page's own subdirectory rather than the feature-level `components/` or `utils/` folder. For example, `AggregateAlertTableRow.tsx` lives inside `features/alerts/pages/alerts-page/` because it is only used by `AlertsPage.tsx`. A page that has page-scoped files should be promoted to its own subdirectory (e.g. `alerts-page/AlertsPage.tsx`) rather than being a standalone file at the `pages/` level.

| Feature                                  | Directory                        |
| ---------------------------------------- | -------------------------------- |
| Alert Management API                     | `features/alert-management-api/` |
| Alerting (alerts, silences, alert rules) | `features/alerts/`               |
| Incidents                                | `features/incidents/`            |
| Legacy Dashboards                        | `features/legacy-dashboards/`    |
| Logging                                  | `features/logging/`              |
| Metrics / PromQL                         | `features/metrics/`              |
| Overview                                 | `features/overview/`             |
| Perses Dashboards                        | `features/perses-dashboards/`    |
| Targets                                  | `features/targets/`              |
| Tracing                                  | `features/tracing/`              |
| Troubleshooting panel (Korrel8r)         | `features/troubleshooting/`      |

#### Types and Interfaces

| Type            | Convention                                       | Example                                                 |
| --------------- | ------------------------------------------------ | ------------------------------------------------------- |
| Type aliases    | PascalCase                                       | `MonitoringResource`, `TimeRange`, `AlertSource`        |
| Interface names | PascalCase with Props suffix for component props | `SilenceFormProps`, `TypeaheadSelectProps`              |
| Enum values     | PascalCase or SCREAMING_SNAKE_CASE               | `AlertSource.Platform`, `ActionType.AlertingSetLoading` |

```typescript
// ✅ Good: Type definitions
export type MonitoringResource = {
  group: string;
  resource: string;
  abbr: string;
  kind: string;
  label: string;
  url: string;
  virtUrl: string;
};

type SilenceFormProps = {
  defaults: SilenceFormDefaults;
  Info?: ComponentType;
  title: string;
  isNamespaced: boolean;
  onSuccess: (silenceID: string) => void;
  onCancel: () => void;
};

export const enum AlertSource {
  Platform = "platform",
  User = "user",
}
```

#### Hooks

| Type         | Convention                  | Example                                         |
| ------------ | --------------------------- | ----------------------------------------------- |
| Custom hooks | camelCase with `use` prefix | `useBoolean`, `usePerspective`, `useMonitoring` |
| Hook files   | camelCase with `use` prefix | `useBoolean.ts`, `usePerspective.tsx`           |

```typescript
// ✅ Good: Hook definition
export const useBoolean = (initialValue = false) => {
  const [value, setValue] = useState(initialValue);
  const toggle = useCallback(() => setValue((v) => !v), []);
  const setTrue = useCallback(() => setValue(true), []);
  const setFalse = useCallback(() => setValue(false), []);
  return { value, setValue, setTrue, setFalse, toggle };
};
```

#### Constants

| Type                 | Convention           | Example                                            |
| -------------------- | -------------------- | -------------------------------------------------- |
| Constants            | SCREAMING_SNAKE_CASE | `PROMETHEUS_BASE_PATH`, `QUERY_CHUNK_SIZE`         |
| Resource definitions | PascalCase           | `AlertResource`, `RuleResource`, `SilenceResource` |

```typescript
// ✅ Good: Constants
export const QUERY_CHUNK_SIZE = 24 * 60 * 60 * 1000;
export const PROMETHEUS_BASE_PATH = window.SERVER_FLAGS.prometheusBaseURL;

export const AlertResource: MonitoringResource = {
  group: "monitoring.coreos.com",
  resource: "alertingrules",
  kind: "Alert",
  label: "Alert",
  url: "/monitoring/alerts",
  virtUrl: "/virt-monitoring/alerts",
  abbr: "AL",
};
```

#### Test IDs

Use the centralized `DataTestIDs` object in `web/src/shared/constants/data-test.ts`:

```typescript
// ✅ Good: Test ID definitions
export const DataTestIDs = {
  AlertCluster: "alert-cluster",
  AlertResourceIcon: "alert-resource-icon",
  CancelButton: "cancel-button",
  // Group related IDs using nested objects
  SilencesPageFormTestIDs: {
    AddLabel: "add-label",
    Comment: "comment",
    Creator: "creator",
  },
};
```

### React Component Patterns

#### Component Definition

Use functional components with explicit type annotations:

```typescript
// ✅ Good: Functional component with FC type and named export
import type { FC } from "react";

type ErrorAlertProps = {
  error: Error;
};

export const ErrorAlert: FC<ErrorAlertProps> = ({ error }) => {
  return (
    <Alert isInline title={error.name} variant="danger">
      {error.message}
    </Alert>
  );
};
```

#### Translations (i18n)

Always use the `useTranslation` hook for user-facing strings, this allows the translation
strings to be extracted and localized:

```typescript
// ✅ Good: Using translations with named export
import { useTranslation } from "react-i18next";

export const MyComponent: FC = () => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <EmptyState>
      <Title>{t("No data available")}</Title>
      <EmptyStateBody>{t("Please try again later")}</EmptyStateBody>
    </EmptyState>
  );
};
```

### TypeScript Best Practices

#### Type Imports

Use `type` imports for types that are only used for type checking:

```typescript
// ✅ Good: Type-only imports
import type { FC, ReactNode, ComponentType } from "react";
import { useState, useCallback, useEffect } from "react";
```

#### Avoid `any`

Use proper types instead of `any` when possible:

```typescript
// ❌ Bad
const handleData = (data: any) => { ... };

// ✅ Good
type DataResponse = {
  results: PrometheusResult[];
  status: string;
};
const handleData = (data: DataResponse) => { ... };
```

#### Utility Types

Leverage TypeScript utility types:

```typescript
// ✅ Good: Using utility types
type AugmentedColumnStyle = ColumnStyle & {
  className?: string;
};

type PartialMetric = Partial<Metric>;
type RequiredFields = Required<Pick<Config, "name" | "url">>;
```

### Go Backend Guidelines

The backend that serves plugin assets and proxies APIs is written in Go (see `/cmd` and `/pkg`). The main packages under `pkg/` are `pkg/server/` (HTTP server and plugin handler) and `pkg/monitoring/` (proxy and API sanitization).
Follow these Go-specific conventions in addition to the general naming rules:

#### Files and Packages

- **File names**: lowercase with underscores only when required (e.g., `plugin_handler.go`, `server_test.go`).
- **Packages**: short, all lowercase, no underscores or mixedCaps (e.g., `monitoring`, `server`).
- **Tests**: co-locate `_test.go` files next to the implementation and keep table-driven tests when feasible.

#### Variables and Constants

- **Exported identifiers** use `MixedCaps` starting with an uppercase letter (`PluginServer`, `DefaultTimeout`).
- **Unexported identifiers** use `mixedCaps` starting lowercase (`proxyClient`, `requestCtx`).
- Favor descriptive names over abbreviations; keep short-lived loop variables concise (`i`, `tc`).
- Group related constants using `const (...)` blocks.

#### Functions and Methods

- Exported functions and methods must have doc comments beginning with the function name.
- Function names follow `MixedCaps` (`StartServer`, `newProxyHandler`).
- Keep parameter order consistent (ctx first, dependencies before data structs) and return `(value, error)` pairs.
- Ensure all files pass `go fmt ./...` and `go vet ./...` before submitting.

#### Structs and Interfaces

- Struct names are `MixedCaps` (e.g., `ProxyConfig`, `TLSBundle`).
- Exported struct fields must be capitalized if used by other packages or JSON marshaling. Always add JSON tags for serialized types:

  ```go
  type ProxyConfig struct {
      TargetURL string `json:"targetURL"`
      Timeout   time.Duration `json:"timeout"`
  }
  ```

- Interfaces describe behavior (`MetricsFetcher`, `ClientProvider`) and live near their consumers.
- Keep files focused: one primary struct or related set of functions per file to ease reviews.

---

## Testing Requirements

### Unit Tests

- **Frontend**: Co-locate `*.spec.ts(x)` or `*.spec.tsx` with source in `web/`.
- **Backend**: Use Go's testing package with `_test.go` suffix

```bash
# Run all tests
make test-backend
make test-frontend

# Run frontend tests with watch mode
(cd web && npm run test:unit:watch)
```

### E2E Tests (Cypress)

For significant UI changes, add or update Cypress tests:

- Test files: `web/cypress/e2e/`
- Documentation: `web/cypress/CYPRESS_TESTING_GUIDE.md`

```bash
# Run specs under regression/ directories
cd web
npm run cypress:run -- --spec 'cypress/e2e/**/regression/**'
```

### Component Tests (Vitest Browser Mode)

For testing individual React components in isolation (no cluster required):

- Test files: co-located `*.browser.spec.tsx` files in `web/src/`

```bash
cd web

npx playwright install chromium

npm run test:component
npm run test:component -- Labels.browser.spec.tsx
```

---

## Internationalization (i18n)

All user-facing strings must be translatable:

1. Use the `t()` function from `useTranslation`
2. From the repository root run `make i18n-frontend`, then review the generated changes in `web/locales/en/plugin__monitoring-plugin.json`.
3. `make test-translations` reruns extraction and expects an empty `git status --porcelain` afterward

```typescript
// ✅ Good
const { t } = useTranslation(process.env.I18N_NAMESPACE);
return <Title>{t("Alerting rules")}</Title>;

// ❌ Bad - hardcoded string
return <Title>Alerting rules</Title>;
```

---

## Troubleshooting

### Common Issues

#### Lint failures on push

The shell, Markdown and frontend linters run automatically from a `pre-push` hook
(`web/.husky/pre-push`). To check manually before pushing, and to apply the automatic
fixes, run:

```bash
make lint
make format
```

`make format` stops at the first target that fails, such as an ESLint error that
`--fix` cannot resolve. Run `make -k format` to apply the remaining fixes anyway, or run
the individual targets (`format-frontend`, `format-backend`, `format-shell`,
`format-markdown`).

#### Pushes fail with `cannot open web/.husky/_/husky.sh`

In a checkout where husky (git hook definitions) was never generated (a fresh clone or
new worktree, or after `npm ci --ignore-scripts`), `git push` will fail. Install it with:

```bash
make install-frontend
```

#### Tests failing locally but passing in CI

Check `node --version` against [Development Environment](#development-environment). Use the tracked lockfile to reinstall locally:

```bash
cd web
npm ci
```

#### Reinstalling frontend dependencies

If you encounter issues after switching branches or pulling main:

```bash
cd web
rm -rf dist
npm ci
npm run lint
npm run build
```

Confirm Node and npm versions are correct:

```bash
node --version   # Compare with Development Environment above
npm --version    # Matches Node release
which npm        # Ensure expected binary is used
```

#### Clearing cache when testing locally

When running local unit tests, clear caches first:

```bash
cd web
npm cache clean --force
rm -rf node_modules/.cache
npm run test:unit -- --clearCache
```

#### Translation key errors

Check that any user-facing strings are passed to `t()` in the source, then regenerate the catalog with `make i18n-frontend`. If the catalog is up to date but `make test-translations` still fails, check `git status` for unrelated changes. See [Internationalization](#internationalization-i18n).

#### Build failures

Ensure all dependencies are installed:

```bash
make install
```

Check the Makefile targets available:

```bash
grep "^\.PHONY" Makefile | sed 's/.PHONY: //'
```

#### Port conflicts

The default ports are 9001 for webpack, 9443 for the backend, and 9000 for the Console bridge. Identify the listener before deciding whether to stop it:

```bash
lsof -nP -iTCP:9001 -sTCP:LISTEN  # Substitute the conflicting port
```

---

## Getting Help

| Topic               | Resource                                                                       |
| ------------------- | ------------------------------------------------------------------------------ |
| Plugin Architecture | [AGENTS.md](./AGENTS.md)                                                       |
| Development Setup   | [README.md](./README.md)                                                       |
| Cypress Testing     | [web/cypress/CYPRESS_TESTING_GUIDE.md](./web/cypress/CYPRESS_TESTING_GUIDE.md) |
| Console Plugin SDK  | [OpenShift Console SDK](https://github.com/openshift/console)                  |

For questions, reach out via:

- Slack: `#forum-cluster-observability-operator` (Red Hat internal)
- GitHub Issues: [openshift/monitoring-plugin](https://github.com/openshift/monitoring-plugin/issues)
