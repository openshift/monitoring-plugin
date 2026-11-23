# Backend metrics

The backend serves Prometheus metrics at `/metrics` on its HTTPS listener.
Go and process metrics are available regardless of the `alert-management-api`
feature. With that feature enabled, the endpoint also exposes cleanup metrics
and the effective and dropped alert timestamp metrics described below.

Authentication and authorization follow the [OpenShift metrics conventions](https://github.com/openshift/enhancements/blob/master/CONVENTIONS.md#handling-kube-apiserver-disruption).
The endpoint authorizes `system:serviceaccount:openshift-monitoring:prometheus-k8s`
using the client CA configured below. Other plugin routes, including `/health`,
continue to accept connections without a client certificate.

## Operator integration

The deploying operator must configure the following independently of the alert
management feature:

- HTTPS with the plugin's serving certificate and key.
- Mount the `openshift-monitoring/metrics-client-ca` ConfigMap at
  `/etc/tls/client` and set `--client-ca-file=/etc/tls/client/client-ca.crt`.
  The backend reloads the mounted CA bundle when it rotates; no additional
  Kubernetes API permissions are needed for metrics authentication. The new
trust bundle applies to new TLS handshakes, not established connections.
- A ServiceMonitor selecting the plugin service, for example:

  ```yaml
  apiVersion: monitoring.coreos.com/v1
  kind: ServiceMonitor
  metadata:
    name: monitoring-plugin
    namespace: openshift-monitoring
  spec:
    endpoints:
    - port: https
      scheme: https
      honorLabels: true
      tlsConfig:
        serverName: monitoring-plugin.openshift-monitoring.svc
    scrapeClass: tls-client-certificate-auth
    selector:
      matchLabels:
        app.kubernetes.io/name: monitoring-plugin
        app.kubernetes.io/component: monitoring-plugin
  ```

  The `tls-client-certificate-auth` scrape class supplies the Prometheus
  client certificate from `openshift-monitoring/metrics-client-certs` and
  validates the plugin's serving certificate. The scrape class does not set a
  server name: Prometheus discovers pod endpoint addresses, but the serving
  certificate is valid for the service DNS name, so the endpoint needs
  `tlsConfig.serverName: monitoring-plugin.openshift-monitoring.svc` for TLS
  verification to succeed against the discovered pod IPs. The metric
  exposes the alert's own labels, which can collide with the scrape
  target's labels such as `namespace`, `pod`, or `instance`: `honorLabels:
  true` makes the exposed labels win, so rules can rely on the alert's
  `namespace` instead of the plugin's. Target labels the alert does not
  define are still attached, so a
  series whose alert lacks `instance` or `pod` carries the plugin pod's
  target labels and changes identity when the leader moves to another pod.
  The companion CMO ServiceMonitor omits `honorLabels` and uses the default
  (`false`), so query colliding alert labels as `exported_<label>` (for
  example, `exported_namespace`).

When alert management is enabled, the plugin service account also needs `get`,
`create`, and `update` on coordination API Leases in `openshift-monitoring`.
The alert collector uses the `monitoring-plugin-metrics` Lease so only the
leader emits both alert metric families. Lease election tolerates API disruption
using the OpenShift timing defaults, and replicas rejoin after losing a lease.
On SIGTERM or SIGINT, the leader stops emitting alert samples and waits for
in-flight scrapes to drain before attempting
to release its Lease. If release fails, takeover waits for Lease expiry. General
and cleanup metrics remain available on every replica, but the orphan cleanup
itself runs only on the lease holder so replicas do not double-count cleanup
work; if the Lease cannot be read, the cleanup is skipped and retried
after a short delay, so it never widens beyond the confirmed holder. A new
leadership term starts with an empty alert snapshot, and fetches from
previous terms are ignored. The collector refreshes each source once per
interval (30 seconds by default) whether or not it is scraped, and a source's
series expire two refresh intervals after the start of its last successful
refresh: the
slack of one interval tolerates a single slow or failed fetch, while a source
whose fetches stop disappears from the metric. Slow fetches cannot extend
freshness. Sources are tracked independently: if either retrieval fails,
its series expire on the same limit while the other source's series continue
to refresh. When querying user namespaces through Thanos, a forbidden
namespace does not prevent refreshes for namespaces the caller can read.
If alert-metric initialization fails, the server exits instead
of serving without alert metrics.

## Alert management metrics

`alerts_effective_active_at_timestamp_seconds` contains each alert that survives
ARC relabeling. Its value is the active timestamp in Unix seconds,
with labels after relabeling, classification labels, and `alertstate`.
Alerts whose effective labels and state are identical produce one series, and
within a source snapshot the earliest timestamp wins. Overlapping backends
are deduplicated with Alertmanager preferred over Prometheus and Thanos, and
the preferred backend's activation time is kept: sources are observed at
different times, so an earlier timestamp from another source can belong to a
previous occurrence of the same alert. Thanos-only user-workload alerts are retained. The collector skips Thanos
tenancy copies that match only platform rules before relabeling. Ambiguous
matches are retained to avoid hiding workload alerts. Alerts without an
active timestamp are excluded.

Its `alertstate` label can be `firing`, `pending`, or `silenced`.

`alerts_dropped_active_at_timestamp_seconds` separately exposes platform
instances rejected by an AlertRelabelConfig while they remain active or pending
in Prometheus, even after they disappear from Alertmanager. Its `alertstate`
label retains the original `pending` or `firing` state. The value is the original
`activeAt` timestamp, and labels include changes made before the rejecting
relabel rule. Drop decisions evaluate the delivered label set, including
external labels Prometheus adds before relabeling, so a rule matching an
external label also rejects the instance. Those external labels are read from a
short-lived delivery-config cache, so after Prometheus reloads a changed
external label, drop decisions keep using the previous value until a
refresh successfully reads the new settings from the cache and publishes the
resulting snapshot. The cache interval bounds only how long the cache can
serve the old settings, not when the correction becomes visible: until that
refresh completes, the dropped family can keep reporting the previous
decision. Platform instances identified as
dropped are excluded from the effective metric. Once a complete refresh no
longer reports the instance, its dropped series is removed. Disabled rules
with no active instance produce no series. If live Prometheus data or the
delivery settings cannot be read, the previous dropped snapshot can expire
but is not refreshed from Alertmanager alone. Alertmanager records retain
their delivered labels and remain effective unless every matching live firing
instance is rejected. The alerts API omits rejected
instances and warns when delivery settings are unavailable rather than
returning pending platform alerts it cannot evaluate.

To match Alertmanager timestamps to Prometheus `activeAt`, the plugin reads
Prometheus's `/api/v1/status/config` endpoint and applies its alert relabeling
rules to the matching key. The plugin's service account
must be allowed to read that endpoint. Parsed configurations and non-auth
service-account failures are cached for 30 seconds per backend. Concurrent
fetches are shared only between callers using the same credentials, have a
one-second timeout, and do not inherit an individual caller's cancellation. If
configuration cannot be read, only exact label matches are enriched until the
next refresh; unmatched alerts retain Alertmanager's `startsAt`.

Alert and configuration requests are separate, and load balancing can send
them to different Prometheus replicas, so external label values learned from
the configuration cannot be trusted for a specific alert. Matching simulates
delivery: it applies the alert relabeling rules to the alert's labels and
compares the result with the Alertmanager alert's labels, excluding on both
sides the external labels the alert does not carry and that no relabeling
rule reads or drops. The Alertmanager alert must carry a non-empty value for
every excluded name; only a unique match enriches the timestamp, otherwise
Alertmanager's `startsAt` is kept.

For example, with external labels `cluster="prod"` and
`prometheus_replica="0"` and no alert relabeling rules, a firing alert
`{alertname="HighCPU", namespace="app"}` is delivered as
`{alertname="HighCPU", namespace="app", cluster="prod",
prometheus_replica="0"}`. The plugin excludes `cluster` and
`prometheus_replica` from the comparison and matches the alert whichever
replica served the configuration. If a relabeling rule reads an external
label the alert does not carry, the delivered identity depends on an
unverifiable value and the alert is not enriched; the same happens when more
than one excluded-label combination matches. Both matching and ARC evaluation
use captured upstream labels so plugin metadata cannot change delivery
decisions or hide genuine upstream values under the reserved source/backend
names.

Prometheus reports the condition start as `activeAt` and sends the firing
time to Alertmanager as `startsAt`: an alert configured with `for` spends that
duration pending first, so `activeAt` includes the pending period and is the
earlier timestamp. The effective metric therefore reports when the alert's
condition became true rather than when it fired. Only firing Prometheus
instances can enrich Alertmanager timestamps. If a matching instance's
`activeAt` is later than `startsAt`, the plugin retains `startsAt`: a new
occurrence and clock skew are both possible. Pending instances never overwrite
an older firing occurrence.
Timestamp matching leaves the returned alert labels unchanged: enrichment only
replaces the timestamp value, so when a match alternates between refreshes the
series identity stays stable and its value moves between `startsAt` and
`activeAt`.

The alerting rules that consume `alerts_effective_active_at_timestamp_seconds`
will be supplied by CMO in its own
PrometheusRule resources (CNV-87536); this repository does not install them.
They alert on the exposed series and are separate from any health monitoring
of the plugin component itself.

Cleanup exposes these additional metrics:

- `monitoring_plugin_alert_relabel_config_gc_list_total`: all cleanup list
  attempts, including failures.
- `monitoring_plugin_alert_relabel_config_gc_list_errors_total`: failed cleanup
  list operations.
- `monitoring_plugin_alert_relabel_config_gc_delete_total`: all orphan deletion
  attempts, including failures.
- `monitoring_plugin_alert_relabel_config_gc_delete_errors_total`: failed
  deletions of orphaned configurations.
- `monitoring_plugin_alert_relabel_config_gitops_orphans`: GitOps-managed
  configurations whose associated rule is absent. They require manual cleanup.

The cleanup feature logs errors and GitOps warnings even when these metrics are
not scraped. Non-GitOps orphans are marked with
`monitoring.openshift.io/orphaned-since` and retained for at least 15 minutes.
When the associated rule returns, the marker is cleared. A scheduled retry
ensures cleanup continues even if no more rule events arrive.

## E2E testing

The metrics E2E tests require a kubeconfig that can read
`openshift-monitoring/metrics-client-certs` and manage routes in
`openshift-monitoring`. The tests fetch a route before creating it and poll
it afterwards (`get` and `create`), update a pre-existing route that lacks
the load-balancing annotation they set (`update`), and delete their route on
cleanup so an otherwise successful run cannot fail (`delete`). They use
the secret's `tls.crt` and `tls.key` for
scrapes. `PLUGIN_URL` usually points at a reencrypt route, which terminates
TLS at the router and cannot forward the scrape client certificate, so the
tests create their own passthrough route to the plugin service and scrape
through it. As with the existing test framework, serving certificate
validation is disabled for that route and its certificates.

Run `make test-e2e` against that backend, with `KUBECONFIG` and `PLUGIN_URL`
set; the framework rejects an unset `KUBECONFIG` even when the default
kubeconfig is valid. A CI runner that starts the backend
over plain HTTP must enable TLS and update `PLUGIN_URL` before running this
suite.

Effective-alert and cleanup tests also require `alert-management-api` enabled.
The leader-election test additionally reads the plugin deployment, pods, and
the `monitoring-plugin-metrics` Lease, and opens port forwards to the plugin
pods. The orphan cleanup test creates and deletes a Role and RoleBinding in
the namespace under test and updates AlertRelabelConfigs and PrometheusRules,
so the kubeconfig needs those write permissions. The leader-election test
skips deployments with fewer than
two desired replicas and does not change the replica count.
The orphan cleanup test verifies the initial marker, then ages it to exercise
deletion without waiting 15 minutes.

## Development and testing

When TLS is disabled for local development, `/metrics` is available without
client certificate authorization. HTTPS deployments always verify the client
certificate; the `--client-ca-file` option requires TLS to be enabled and the
server refuses to start otherwise.

Backend unit tests cover certificate authorization, client CA rotation, and
metrics availability without the alert management feature. End-to-end coverage
belongs in CMO, where the deployed ServiceMonitor and Prometheus scrape client
certificate are configured together.
