## Alert Management Notes

This document covers alert management behavior and prerequisites for the monitoring plugin.

### User workload monitoring prerequisites

To include **user workload** alerts and rules in `/api/v1/alerting/alerts` and `/api/v1/alerting/rules`, the user workload monitoring stack must be enabled. Follow the OpenShift documentation for enabling and configuring UWM:

https://docs.redhat.com/en/documentation/monitoring_stack_for_red_hat_openshift/4.20/html/configuring_user_workload_monitoring/configuring-alerts-and-notifications-uwm

#### How the plugin reads user workload alerts/rules

The plugin prefers **Thanos tenancy** for user workload alerts/rules (RBAC-scoped, requires a namespace parameter). When the client does not provide a `namespace` filter, the plugin discovers candidate namespaces and queries Thanos tenancy per-namespace, using the end-user bearer token.

Routes in `openshift-user-workload-monitoring` are treated as **fallbacks** (and are also used for some health checks and pending state retrieval).

If you want to create the user workload Prometheus route (optional), you can expose the service:

```shell
oc -n openshift-user-workload-monitoring expose svc/prometheus-user-workload-web --name=prometheus-user-workload-web --port=web
```

If the route is missing/unreachable but tenancy is healthy, the plugin should still return user workload data and suppress route warnings.

#### Alert states

- `/api/v1/alerting/alerts?state=pending`: pending alerts come from Prometheus.
- `/api/v1/alerting/alerts?state=firing`: firing alerts come from Alertmanager when available.
- `/api/v1/alerting/alerts?state=silenced`: silenced alerts come from Alertmanager (requires an Alertmanager endpoint).

### Alertmanager routing choices

OpenShift supports routing user workload alerts to:

- The **platform Alertmanager** (default instance)
- A **separate Alertmanager** for user workloads
- **External Alertmanager** instances

This is a cluster configuration choice and does not change the plugin API shape. The plugin reads alerts from Alertmanager (for firing/silenced) and Prometheus (for pending), then merges platform and user workload results when available.

The plugin intentionally reads from only the in-cluster Alertmanager endpoints. Supporting multiple external Alertmanagers would introduce ambiguous alert state and silencing outcomes because each instance can apply different routing, inhibition, and silence configurations.

### Managing alert rules via the Management API

`GET /api/v1/alerting/rules` includes `alertingRuleEnabled` on every alerting
rule. It is `false` when the current platform alert relabel configuration drops
the rule's labels (including `alertname`), and `true` otherwise.
`alertingRuleEnabled: false` means alerts are suppressed by platform alert
relabeling. Prometheus continues evaluating the rule; this flag does not disable
rule evaluation. This status is independent of whether the rule has active alerts.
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

A platform drop uses the rule's effective labels, including group defaults.
If the plugin cannot distinguish the target from another same-name platform
rule, the drop returns `409 Conflict` without changing the relabel configuration.

Every alerting rule also includes `alertComponent` and `alertLayer`, derived
from the same classification as alerts (see
[alert rule classification](alert-rule-classification.md)). Rules use static
classification only; `_from` labels are resolved per alert on the alerts
endpoint. Recording rules do not include these fields.

| Operation | Single | Bulk |
|---|---|---|
| Create | `POST /api/v1/alerting/rules` | n/a |
| Update (labels, drop/restore, classification) | `PATCH /api/v1/alerting/rules/{ruleId}` | `PATCH /api/v1/alerting/rules` |
| Delete | `DELETE /api/v1/alerting/rules/{ruleId}` | `DELETE /api/v1/alerting/rules` |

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

### Managing user-defined alert rules

| Rule ownership | Editable? | Classification? | Drop/Restore? |
|---|---|---|---|
| User-owned | Yes (direct PR mutation) | Yes (set labels directly) | No (ARC not supported) |
| Operator-managed | No (reconciled) | No | No |
| GitOps-managed | No (reconciled) | No | No |

**User-owned** rules can be fully edited (labels, severity, expr, annotations)
via the update API, which mutates the PrometheusRule directly.

**Operator-managed** and **GitOps-managed** user-defined rules cannot be edited
because the owning controller would reconcile the change. These alerts can only
be **silenced** via Alertmanager silences.

ARC-based operations (classification overrides, drop/restore) are not available
for any user-defined rule because the user workload stack does not process
AlertRelabelConfigs. If this capability is needed, open an RFE against CMO.
