# Alert Rule Classification - Design and Usage

## Overview
The backend classifies Prometheus alerting rules into a "component" and an "impact layer". It:
- Computes an `openshift_io_alert_rule_id` per alerting rule.
- Determines component/layer based on matcher logic and rule labels.
- Allows operator-managed classification overrides via AlertRelabelConfigs (ARCs) for platform
  rules.
- Enriches the Alerts API response with `openshift_io_alert_rule_id`, `openshift_io_alert_component`, and `openshift_io_alert_layer`.

This document explains how it works, how to override, and how to test it.


## Terminology
- openshift_io_alert_rule_id: Identifier for an alerting rule. Computed from a canonicalized view of the rule definition and encoded as `rid_` + base64url(nopad(sha256(payload))). Independent of `PrometheusRule` name.
- component: Logical owner of the alert (e.g., `kube-apiserver`, `etcd`, a namespace, etc.).
- layer: Impact scope. Allowed values:
  - `cluster`
  - `namespace`

Notes:
- **Stability**:
  - The id is **always derived from the rule spec**. If the rule definition changes (expr/for/business labels/name), the id may change.
  - For **platform rules**, this API currently only supports label updates via `AlertRelabelConfig` (not editing expr/for), so the id is effectively stable unless the upstream operator changes the rule definition.
  - For **user-defined rules**, the API stamps the computed id into the `PrometheusRule` rule labels. If you update the rule definition, the API returns the **new** id and migrates any existing classification override to the new id.
- Layer values are validated as `cluster|namespace` when set. To remove an override, set the field to `null` via the API; empty/invalid values are ignored at read time.

## Rule ID computation (openshift_io_alert_rule_id)
Location: `pkg/alert_rule/alert_rule.go`

The backend computes a specHash-like value from:
- `kind`/`name`: `alert` + `alert:` name or `record` + `record:` name
- `expr`: trimmed with consecutive whitespace collapsed
- `for`: trimmed (duration string as written in the rule)
- `labels`: only non-system labels
  - excludes labels with `openshift_io_` prefix and the `alertname` label
  - drops empty values
  - keeps only valid Prometheus label names (`[a-zA-Z_][a-zA-Z0-9_]*`)
  - sorted by key and joined as `key=value` lines

Annotations are intentionally ignored to reduce id churn on documentation-only changes.

## Classification Logic (How component/layer are determined)
Location: `pkg/alertcomponent/matcher.go`

1) The code adapts `cluster-health-analyzer` matchers:
   - CVO-related alerts (update/upgrade) → component/layer based on known patterns
   - Virtualization: alerts carrying `kubernetes_operator_part_of="kubevirt"` (VM vs operator split by `operator_health_impact`); platform alerts fired in a virtualization operator namespace (`openshift-cnv`, `kubevirt-hyperconverged`) are mapped to the same `openshift-virtualization-operator` component via the core rules
   - Compute / node-related alerts
   - Core control plane components (layer set to `cluster`)
   - Workload/namespace-level alerts (layer set to `namespace`)
   - Operator-namespace fallback: an alert fired in an `openshift-*` namespace that no other matcher claims is attributed to that namespace as its component instead of `others`, so platform alerts about operators installed in unmapped namespaces still get a meaningful component; the layer is left unmatched and derived from the alert source in the fallback below (`cluster` for platform, `namespace` otherwise)

   Namespace-based matching applies to the labels the classification step sees. When an alert is correlated with its alerting rule (`classifyFromRule`) and the rule does not pin an explicit `namespace` label, the alert's firing namespace (the namespace of the affected entity) takes precedence over the PrometheusRule's own namespace; the rule's namespace is used only when the alert carries no namespace itself (for example, cluster-scoped rules). This keeps general platform rules classified by what they fired for instead of where the rule is stored: `KubePodCrashLooping` (defined in `openshift-monitoring`) firing in `openshift-cnv` classifies as `openshift-virtualization-operator` / `cluster`, whether linked to its rule or not. A rule can still pin its scope with an explicit `namespace` label, and can opt in to classification from the alert's own labels with the dynamic `_from` labels described below: for example, `openshift_io_alert_rule_component_from: namespace` makes the firing alert's `namespace` label value the component.

2) Fallback:
   - Unmatched components are reported as `others`.
   - If no valid override or matcher supplies a layer, it is derived:
       - an alert about an entity in a namespace that is not part of the platform (not `openshift-*`, not `kube-system`) → `namespace`, even when a platform stack evaluated the rule (for example `TargetDown` firing for a managed-cluster or user namespace)
       - otherwise from source:
           - `openshift_io_alert_source=platform` → `cluster`
           - `openshift_io_prometheus_rule_namespace=openshift-monitoring` → `cluster`
           - `prometheus` label starting with `openshift-monitoring/` → `cluster`
           - otherwise → `namespace`

3) Result:
   - Each alerting rule is assigned a `(component, layer)` tuple following the above logic.

## Developer Overrides via Rule Labels (Recommended)
If you want explicit component/layer values and do not want to rely on the matcher, set
these labels on each rule in your `PrometheusRule`:
- `openshift_io_alert_rule_component`
- `openshift_io_alert_rule_layer`

Both are validated the same way as API overrides:
- `component`: 1-253 chars, alphanumeric + `._-`, must start/end alphanumeric
- `layer`: `cluster` or `namespace`

When these labels are present and valid, they override matcher-derived values.
`DetermineComponent` applies these overrides independently: a component override
does not require a layer override, and vice versa. They take precedence over
`kubernetes_operator_component` and `operator_health_impact`. Missing or invalid
values fall back to the matchers; an unmatched layer falls back to the alert source
in the management API.

This precedence holds within the matcher step. In the alerts API enrichment
(`pkg/management/get_alerts.go`), two later steps can still replace these values:
- `ClusterOperatorDown` and `ClusterOperatorDegraded` alerts are re-classified by
  `classifyCvoAlert` (component taken from the alert's `name` label, or `version`;
  layer `cluster`), overwriting any static classification labels.
- Dynamic `_from` labels (see below) are resolved last and take precedence over
  both the static labels and the CVO classification.

## Classification Override Storage

Location: `pkg/management/update_classification.go`, `pkg/management/get_alerts.go`

Classification overrides are stored differently depending on the rule type:

### Platform rules → AlertRelabelConfig (ARC)

For operator-managed platform rules (rules whose `PrometheusRule` is registered as a
platform resource), overrides are stored in an `AlertRelabelConfig` (ARC) CR in the
`openshift-monitoring` namespace.

- **ARC naming**: `arc-<sanitized-pr-name>-<short-hash-of-rule-id>`
  (generated by `k8s.GetAlertRelabelConfigName`)
- **ARC namespace**: `openshift-monitoring`
- **Shared ARC**: classification labels are written into the same ARC that the platform
  alert management path uses for other label changes (severity, Drop/Restore). This avoids
  creating separate CRs per concern.
- **Labels on the ARC**:
  - `monitoring.openshift.io/prometheus-rule-name`: name of the source `PrometheusRule`
  - `monitoring.openshift.io/alert-name`: alert name
- **Annotation on the ARC**:
  - `monitoring.openshift.io/alert-rule-id`: the `openshift_io_alert_rule_id`

The ARC contains `RelabelConfig` entries that:
1. Match the rule by its original labels (alert name + all non-namespace labels) and
   stamp `openshift_io_alert_rule_id` via a `Replace` action.
2. Apply each classification label as a `Replace` action keyed on `openshift_io_alert_rule_id`.

When all overrides are removed, the ARC is deleted.

**AlertingRule CR distinction:** Some platform alerts are defined via `AlertingRule` CRs,
which the cluster-monitoring-operator reconciles into `PrometheusRule` resources.
Classification overrides always use the ARC path regardless of `AlertingRule`
management status — this endpoint never writes directly to `AlertingRule` CRs.
(Other management endpoints, such as severity updates, may write to unmanaged
`AlertingRule` CRs directly, but classification is ARC-only.)

### User-defined workload rules

For **user-owned** rules, classification labels can be set directly on the rule
(via `UpdateAlertRuleLabels` or `UpdateUserDefinedAlertRule`) — the same way any
other label is updated. This mutates the PrometheusRule directly without needing
ARCs.

The ARC-based `UpdateAlertRuleClassification` endpoint returns `NotAllowedError`
for user-defined rules because CMO does not process AlertRelabelConfigs in the
user workload stack.

**Operator-managed** user-defined rules cannot be edited at all (the operator
would reconcile the change). Those alerts can only be **silenced** via
Alertmanager silences. If ARC-based management for these rules is needed, please
open an RFE against CMO to add AlertRelabelConfig support in the user workload
stack.

### Dynamic classification (`_from` labels)

Two special labels allow deriving component/layer dynamically from the alert itself
at query time:
- `openshift_io_alert_rule_component_from`: name of an alert label whose value
  becomes the component (e.g., `"name"` → use the alert's `name` label).
- `openshift_io_alert_rule_layer_from`: same pattern for layer.

These `_from` labels are stored in the ARC alongside static classification labels.
At read time, `ApplyDynamicClassification` resolves them against the alert's labels.

### Read path

The read path is unified regardless of storage mechanism:
1. The relabeled rules cache (`k8s.RelabeledRules().Get`) returns each rule with all
   ARC relabel configs already applied. This means classification labels (whether set
   via ARC or directly on the `PrometheusRule`) are available as rule labels.
2. `ApplyDynamicClassification` checks for `_from` labels on the relabeled rule and
   resolves them against the alert's own labels to produce the final component/layer.

Notes:
- `_from` values must be valid Prometheus label names (`[a-zA-Z_][a-zA-Z0-9_]*`).
- If a `_from` label is present but the alert does not carry that label or the derived
  value is invalid, the backend falls back to static values (if present) or defaults.
- If all overrides are removed, the ARC is deleted.


## Alerts API Enrichment
Location: `pkg/management/get_alerts.go`, `pkg/k8s/prometheus_alerts.go`

- Endpoint: `GET /api/v1/alerting/alerts` (prom-compatible schema)
- The backend fetches active alerts and enriches each alert with:
  - `openshift_io_alert_rule_id`
  - `openshift_io_alert_component`
  - `openshift_io_alert_layer`
  - `prometheusRuleName`: name of the PrometheusRule resource the alert originates from
  - `prometheusRuleNamespace`: namespace of that PrometheusRule resource
  - `alertingRuleName`: name of the AlertingRule CR that generated the PrometheusRule (empty when the PrometheusRule is not owned by an AlertingRule CR)
- Prometheus compatibility:
  - Base response matches Prometheus `/api/v1/alerts`.
  - Additional fields are additive and safe for clients like Perses.

## Rules API Enrichment
Location: `pkg/management/get_rules.go`

- Endpoint: `GET /api/v1/alerting/rules`
- Every alerting rule is enriched with `alertComponent` and `alertLayer` using
  the same matcher tables as alerts. Rules use one static label set per rule,
  rather than each firing alert's labels. The tables run against the
  cached post-relabel labels when a rule matches the cache (so ARC-stored
  override labels apply). When no cache match is established, classification
  uses the served labels without adding cached overrides. For matched user
  workload rules the served namespace replaces the cached value, or is removed
  when absent, before classification. The classifier uses the
  namespace taken from `openshift_io_prometheus_rule_namespace` when the rule
  carries no `namespace` label.
- User workload rows with extra business labels are shown without a management
  ID when the API cannot distinguish labels added by Thanos from labels on an
  older rule definition. Those rows cannot be edited or deleted through this API.
- Static classification only: `_from` labels are not resolved on rules because
  they need live alert label values; per-alert resolution stays on the alerts
  endpoint.
  Rules and their alerts can also differ even without `_from` overrides:
  a platform `TargetDown` rule can have layer `cluster`, while an alert firing
  for an entity in a user namespace has layer `namespace`.
- Rules that match no component classify as `others` with the layer derived from the
  rule's source (platform or `openshift-monitoring` → `cluster`, otherwise
  `namespace`).

## Prometheus/Thanos Sources
Location: `pkg/k8s/prometheus_alerts.go`

- Order of candidates:
  1) Thanos Route `thanos-querier` at `/api` + `/v1/alerts` (oauth-proxied)
  2) In-cluster Thanos service `https://thanos-querier.openshift-monitoring.svc:9091/api/v1/alerts`
  3) In-cluster Prometheus `https://prometheus-k8s.openshift-monitoring.svc:9091/api/v1/alerts`
  4) In-cluster Prometheus (plain HTTP) `http://prometheus-k8s.openshift-monitoring.svc:9090/api/v1/alerts` (fallback)
  5) Prometheus Route `prometheus-k8s` at `/api/v1/alerts`

- TLS and Auth:
  - Bearer token: service account token from in-cluster config.
  - CA trust: system pool + `SSL_CERT_FILE` + `/var/run/configmaps/service-ca/service-ca.crt`.

RBAC:
- Read routes in `openshift-monitoring`.
- Access `prometheuses/api` as needed for oauth-proxied endpoints.

## Updating Rules Classification
APIs:
- Single update:
  - Method: `PATCH /api/v1/alerting/rules/{ruleId}`
  - Request body:
    ```json
    {
      "classification": {
        "openshift_io_alert_rule_component": "team-x",
        "openshift_io_alert_rule_layer": "namespace",
        "openshift_io_alert_rule_component_from": "name",
        "openshift_io_alert_rule_layer_from": "layer"
      }
    }
    ```
    - `openshift_io_alert_rule_layer`: `cluster` or `namespace`
    - To remove a classification override, set the field to `null` (e.g. `"openshift_io_alert_rule_layer": null`).
    - Do not combine `classification` with `alertingRuleEnabled` in the same request.
  - Response:
    - HTTP `200` with `UpdateAlertRuleResult` (`statusCode` is `204` on success).
    - Standard `ErrorResponse` body on failure (400 validation, 403 forbidden,
      404 not found, 405 not allowed for user-defined rules, 409 conflict, etc.).
- Bulk update:
  - Method: `PATCH /api/v1/alerting/rules`
  - Request body:
    ```json
    {
      "ruleIds": ["<id-a>", "<id-b>"],
      "classification": {
        "openshift_io_alert_rule_component": "etcd",
        "openshift_io_alert_rule_layer": "cluster"
      }
    }
    ```
  - Response:
    - HTTP `200` with per-rule results (same `UpdateAlertRuleResult` shape).
      Clients should handle partial failures via per-rule `statusCode`/`message`.

Direct K8s (supported for power users/GitOps):
- For platform rules: create or update the `AlertRelabelConfig` CR in `openshift-monitoring`
  with the appropriate relabel configs (respect `resourceVersion` for optimistic concurrency).
- UI should check update permissions with SelfSubjectAccessReview before showing an editor.

Notes:
- Classification overrides for platform rules are applied via AlertRelabelConfig.
  User-defined rules reject ARC-based classification updates (`405`).
- To update other rule fields (labels/etc.), use the same
  `PATCH /api/v1/alerting/rules/{ruleId}` endpoint with a `labels` body (or the
  bulk `PATCH /rules` variant). `alertingRuleEnabled` cannot be combined with
  `labels` or `classification` in one request; issue separate calls when needed.
- When a request includes both `classification` and `labels`, classification is
  applied first, then labels. The two steps are not atomic: if labels fail after
  classification succeeded, the classification override may already be persisted
  while the API still returns an error (or a per-rule failure in bulk).

## Security Notes
- Classification overrides are stored in AlertRelabelConfig CRs in `openshift-monitoring`,
  subject to standard Kubernetes RBAC.
- No secrets or sensitive data are persisted in classification metadata.

## Testing and Ops
Unit tests:
- `pkg/management/update_classification_test.go`
  - ARC-based classification for platform rules, not-allowed for user-defined
    rules, dynamic `_from` label resolution.
- `pkg/management/get_alerts_test.go`
  - Alert enrichment with classification labels, `_from` label behavior, fallback behavior.

## Future Work
- Optional composite update API if we need to update rule fields and classification atomically.
- De-duplication/merge logic when aggregating alerts across sources.
