# Alert Management Notes

This document covers alert management behavior and prerequisites for the monitoring plugin.

For metrics, client certificate authentication, and operator prerequisites, see
[Backend metrics](metrics.md).

## User workload monitoring prerequisites

To include **user workload** alerts and rules in `/api/v1/alerting/alerts` and `/api/v1/alerting/rules`, the user workload monitoring stack must be enabled. Follow the OpenShift documentation for enabling and configuring UWM:

<https://docs.redhat.com/en/documentation/monitoring_stack_for_red_hat_openshift/4.20/html/configuring_user_workload_monitoring/configuring-alerts-and-notifications-uwm>

### How the plugin reads user workload alerts/rules

The plugin prefers **Thanos tenancy** for user workload alerts/rules (RBAC-scoped, requires a namespace parameter). When the client does not provide a `namespace` filter, the plugin discovers candidate namespaces and queries Thanos tenancy per-namespace, using the end-user bearer token.

Routes in `openshift-user-workload-monitoring` are treated as **fallbacks** (and are also used for some health checks and pending state retrieval).

If you want to create the user workload Prometheus route (optional), you can expose the service:

```shell
oc -n openshift-user-workload-monitoring expose svc/prometheus-user-workload-web --name=prometheus-user-workload-web --port=web
```

If the route is missing/unreachable but tenancy is healthy, the plugin should still return user workload data and suppress route warnings.

### Alert states

- `/api/v1/alerting/alerts?state=pending`: pending alerts come from Prometheus.
- `/api/v1/alerting/alerts?state=firing`: firing alerts come from Alertmanager when available.
- `/api/v1/alerting/alerts?state=silenced`: silenced alerts come from Alertmanager (requires an Alertmanager endpoint).

## Alertmanager routing choices

OpenShift supports routing user workload alerts to:

- The **platform Alertmanager** (default instance)
- A **separate Alertmanager** for user workloads
- **External Alertmanager** instances

This is a cluster configuration choice and does not change the plugin API shape. The plugin reads alerts from Alertmanager (for firing/silenced) and Prometheus (for pending), then merges platform and user workload results when available.

The plugin intentionally reads from only the in-cluster Alertmanager endpoints. Supporting multiple external Alertmanagers would introduce ambiguous alert state and silencing outcomes because each instance can apply different routing, inhibition, and silence configurations.

## Managing alert rules via the Management API

`GET /api/v1/alerting/rules` includes `alertingRuleEnabled` on every alerting
rule. It is `false` when the current platform alert relabel configuration drops
the rule's labels (including `alertname`), and `true` otherwise.
`alertingRuleEnabled: false` means the rule's own labels do not pass the
platform alert relabeling rules. Prometheus continues evaluating the rule;
this flag does not disable rule evaluation. This status is independent of
whether the rule has active alerts.
The status reflects the rule's own labels: each alert is filtered by its own
labels, including labels derived from the expression such as `instance` or
`pod`. An alert whose labels satisfy a keep configuration can therefore still
be returned for a rule whose `alertingRuleEnabled` is `false`.
Dropped rules remain in unfiltered responses, so clients can identify them for
restore. An alerting rule includes `openshift_io_alert_rule_id` only when
the cache confirms its identity using the labels before relabeling. Rule
labels override inherited group labels. Platform and user rules are matched
separately. If namespace enforcement makes user rules indistinguishable,
they remain visible without a management ID. If no unique match is available,
the rule remains listed without an ID. Existing alert-state and alert-label
filters still apply.
User workload rules always report `true` because platform relabeling does not
apply to them. Their `labels.namespace` is the namespace served by Prometheus,
even if the original rule specifies a different label value. Recording rules
do not include `alertingRuleEnabled`.

A platform drop, and platform label/classification updates, use the rule's
effective labels, including group defaults. If the plugin cannot distinguish
the target from another same-name platform rule through the replayed relabel
steps, the request returns
`409 Conflict` without changing the relabel configuration. This conflict
follows from the rules' labels, not from concurrency: retrying the same
request keeps returning `409` until the rules are made distinguishable.

When inherited group labels change, stamp reconciliation preserves the stored
stamp and logs a warning if preceding relabel configurations prevent the rebuilt
stamp from matching the target.

Restore only changes drops scoped to `openshift_io_alert_rule_id` in
plugin-owned AlertRelabelConfigs. A matching drop in a foreign configuration
returns `409 Conflict` without modifying any configuration; remove it manually.
GitOps-managed configurations must still be changed in Git.
Restore revalidates matching configurations against the live API. Concurrent
changes cause a conflict rather than overwriting or deleting a changed object.

Identical rule copies share an ID. Their canonical write target and metadata
come from the first origin ordered by namespace, PrometheusRule name, and group.

Every alerting rule also includes `alertComponent` and `alertLayer`, derived
from the same classification as alerts (see
[alert rule classification](alert-rule-classification.md)). Rules use static
classification only; `_from` labels are resolved per alert on the alerts
endpoint. Recording rules do not include these fields.

| Operation                                     | Single                                   | Bulk                            |
| --------------------------------------------- | ---------------------------------------- | ------------------------------- |
| Create                                        | `POST /api/v1/alerting/rules`            | n/a                             |
| Update (labels, drop/restore, classification) | `PATCH /api/v1/alerting/rules/{ruleId}`  | `PATCH /api/v1/alerting/rules`  |
| Delete                                        | `DELETE /api/v1/alerting/rules/{ruleId}` | `DELETE /api/v1/alerting/rules` |

**Single update** (`PATCH /rules/{ruleId}`):
- Request body uses `UpdateAlertRuleRequest` (labels and/or classification, or
  `alertingRuleEnabled` alone for drop/restore).
- Success: HTTP `200` with `UpdateAlertRuleResult` (`statusCode: 204`). The
  returned `id` may differ from the path `ruleId` when labels change the stable ID.
- Failure: standard `ErrorResponse` with the corresponding HTTP status
  (400/401/403/404/405/409/413/500). Errors include a message so callers can act on them.
- Non-atomic combined updates: when both `classification` and `labels` are set,
  classification is applied first, then labels. If the label step fails, the
  classification change may already be persisted and the request still returns
  an error. Retry or inspect cluster state before re-applying classification.

**Bulk update** (`PATCH /rules`):
- Request body includes `ruleIds` (1–100) plus the same mutation fields.
- Always returns HTTP `200` with per-rule `statusCode`/`message` entries so
  partial success is visible.
- Same non-atomic classification-then-labels behavior as single update; a failed
  label step is reported on that rule's result while classification may remain.

**Single delete** (`DELETE /rules/{ruleId}`):
- Success: HTTP `204`.
- Failure: `ErrorResponse` with HTTP status (400/401/403/404/405/409/500).

**Bulk delete** (`DELETE /rules`):
- Request body includes `ruleIds` (1–100).
- Always returns HTTP `200` with per-rule results.

## Managing user-defined alert rules

| Rule ownership   | Editable?                | Classification?           | Drop/Restore?          |
| ---------------- | ------------------------ | ------------------------- | ---------------------- |
| User-owned       | Yes (direct PR mutation) | Yes (set labels directly) | No (ARC not supported) |
| Operator-managed | No (reconciled)          | No                        | No                     |
| GitOps-managed   | No (reconciled)          | No                        | No                     |

**User-owned** rules can be fully edited (labels, severity, expr, annotations)
via the update API, which mutates the PrometheusRule directly.

**Operator-managed** and **GitOps-managed** user-defined rules cannot be edited
because the owning controller would reconcile the change. These alerts can only
be **silenced** via Alertmanager silences.

ARC-based operations (classification overrides, drop/restore) are not available
for any user-defined rule because the user workload stack does not process
AlertRelabelConfigs. If this capability is needed, open an RFE against CMO.

### Create alert rule wizard

Frontend for `POST /api/v1/alerting/rules`, at
`/monitoring/v2/management/alertrules/~new` in the v2 alerting UI, reached from
"Create a new alert rule" on the alert rules page.

| Step                       | Fields                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alert rules details        | Alert name (1–49 ASCII letters, either case), expression, firing (immediately / after N + unit), severity (required), source (Platform \| User), alert scope, affected component, append to |
| Metadata and notifications | Summary (required), description, labels (`key=value` chips; spaces or commas separate them; `severity` and `openshift_io_alert_rule_*` are set by their own fields), optional runbook URL   |
| Review and create          | Read-only summary with per-section "Edit step" links, then Create                                                                                                                           |

**Source** decides where the rule lands.

`Platform` writes into the shared `platform-alert-rules` `AlertingRule` CR in
`openshift-monitoring` (the backend creates it if missing).

`User` opens a grouped `PrometheusRule` picker: rules from every project the
user can see are listed under their namespace, searchable by name or project,
with a "Create a new PrometheusRule" row that opens a dialog for a name and
project. Adding in the dialog only stages the target — the backend creates the
`PrometheusRule` (or appends to it) when the alert is submitted. Projects
labelled `openshift.io/cluster-monitoring=true` are not offered, because the
backend refuses user rules in platform-managed `PrometheusRule`s.

**Alert scope** and **affected component** accept `Automatic`, a static value, or
`From label`, which writes `openshift_io_alert_rule_layer_from` /
`openshift_io_alert_rule_component_from`. Everything else about classification is
unchanged — see [alert-rule-classification.md](alert-rule-classification.md).

**Decisions** where the ticket (OU-1435), the prototype and the mockups disagree or
say nothing:

- **Labels**: spaces, commas and newlines separate entries; Enter or leaving the
  field adds the valid ones as chips. Invalid entries stay in the input with their
  error and block Next and Create: no `=`, an invalid key, an empty value, a repeated
  key, or `severity` / `openshift_io_alert_rule_*`, which come from their own fields.
  The field is optional, although both mockups mark it required.
- **Stricter than the server**: severity is required, firing "after" needs a positive
  whole number of a unit, and a ticked runbook URL is required and must be http(s).
- **PrometheusRule target**: the picker lists rules per project instead of asking
  for a namespace first. The dialog accepts a DNS-subdomain name (each dot-separated
  label of at most 63 characters) and defaults the project to the wizard's current
  or the console's active namespace when the loaded project list offers it; it does
  not create the resource, so an alert pointing at a name that already exists
  appends to it when submitted. Externally managed (GitOps/operator) rules are not
  listed. The cluster-wide listing is tried first and falls back to per-project
  listings (25 at a time) when it is denied; a failed project is reported (a
  warning when others succeeded, an error when none did), never silently dropped.
  A failed *project* listing is reported as such, separately from a failed rule
  listing.
- **Create** is enabled only while every step is valid: earlier steps stay editable
  from the step nav after the review step is reached.
- **Feature placement**: the wizard lives in `features/alert-management-api/`
  because it writes through the management API and sits on the v2 routes, both
  owned by that feature; `features/alerts/` reads Prometheus and Alertmanager
  through the console proxies.

Code layout (`web/src/features/alert-management-api/pages/create-alert-rule-page/`):

- `utils/` — pure model: `draft.ts` (shape + steps), `validate.ts`, `labels.ts`,
  `payload.ts` (draft → `CreateAlertRuleRequest`), `targets.ts`, `errors.ts`.
  Validators return message *keys* that the UI translates at display, so every
  key stays a literal the i18n extractor can resolve
- `components/` — one component per step
- `components/PrometheusRulePicker.tsx` and `CreatePrometheusRuleModal.tsx` — the
  user-target picker and its create dialog; `hooks/usePrometheusRuleTargets.ts`
  lists rules with one cluster-wide request when permitted, falling back to a
  bounded per-project fan-out
- `hooks/useRuleDraft.ts` — draft state. Steps, navigation and the footer are
  PatternFly's `Wizard`; the page uses PatternFly components only, no custom CSS

Deferred: edit mode (OU-1462), target-cluster (fleet) selection, notification
receivers, the YAML toggle and Download YAML, the expression editor with PromQL
highlighting and "Run query" (OU-1459, together with the query graph), "Affected
component" as one creatable typeahead (its own ticket), and Cypress coverage.

### Management API proxy

The frontend calls the management API at
`/api/proxy/plugin/monitoring-plugin/backend/api/v1/alerting`
(`ALERT_MANAGEMENT_API_BASE_PATH`). This uses the `backend` service proxy declared
by CMO in the `monitoring-plugin` `ConsolePlugin`, with `UserToken` authorization
so the backend receives the end-user bearer token for RBAC checks.

Unlike the GET-only `/api/plugins/<name>/` asset proxy, the service proxy supports
management API writes (`POST`/`PATCH`/`DELETE`) as well as reads. The proxy
declaration is maintained in
[CMO's monitoring-plugin component](https://github.com/openshift/cluster-monitoring-operator/blob/main/jsonnet/components/monitoring-plugin.libsonnet).
Older CMO releases without the `backend` proxy alias need an update or backport.

For local development, `scripts/start-console.sh` registers the same
`/api/proxy/plugin/monitoring-plugin/backend/` route with `BRIDGE_PLUGIN_PROXY`,
forwarding the remaining `/api/v1/alerting/...` path to the plugin backend.
Restart `make start-console` after changing it. Alert and rule reads are mocked
under `NODE_ENV=development`, so successful reads alone do not verify the proxy.

### Local development: the backend caches the plugin manifest

`pkg/server/plugin_handler.go` reads `web/dist/plugin-manifest.json` **once at
startup** and serves that patched copy forever. Webpack (dev server or a
production build) rewrites `dist/plugin-manifest.json` with a new `buildHash` and
a new `loadScripts` entry file whenever it rebuilds, so after any rebuild the
running backend serves a manifest that points at an entry file which no longer
exists. The console then reports the plugin as degraded and its navigation
(`Observe`, `Alerting`, …) disappears. The bridge logs:

```text
GET request for "monitoring-plugin" plugin failed with status code 404
```

Restart `make start-backend` to pick the manifest up again. Check with:

```sh
curl -s http://localhost:9443/plugin-manifest.json | python3 -c 'import json,sys; print(json.load(sys.stdin)["loadScripts"])'
python3 -c 'import json; print(json.load(open("web/dist/plugin-manifest.json"))["loadScripts"])'
```

A manifest handler that re-reads the file per request would remove this trap.
