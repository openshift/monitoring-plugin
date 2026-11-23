# Backend metrics

The backend serves Prometheus metrics at `/metrics` on its HTTPS listener.
Go and process metrics are available regardless of the `alert-management-api`
feature. With that feature enabled, the endpoint also exposes the effective
alert timestamp metrics described below.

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
  Kubernetes API permissions are needed for metrics authentication.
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
      relabelings:
      - action: labeldrop
        regex: pod|namespace|service|container|endpoint
      - targetLabel: instance
        replacement: monitoring-plugin
    scrapeClassName: tls-client-certificate-auth
    selector:
      matchLabels:
        app.kubernetes.io/name: monitoring-plugin
        app.kubernetes.io/component: monitoring-plugin
  ```

  The `tls-client-certificate-auth` scrape class supplies the Prometheus
  client certificate from `openshift-monitoring/metrics-client-certs` and
  validates the plugin's serving certificate. The relabelings drop the
  scrape target's discovery labels and pin `instance` to the service name,
  so a series carries the alert's effective labels, the reserved
  `openshift_io_alert_source` label, and only the stable `job` and
  `instance` scrape labels. `honorLabels: true` makes the alert's own
  labels win over the remaining scrape labels, and the series identity is
  stable when the leader moves to another replica.

When alert management is enabled, the plugin service account also needs `get`,
`create`, and `update` on coordination API Leases in `openshift-monitoring`.
The alert collector uses the `monitoring-plugin-metrics` Lease so only the
leader emits alert metrics. Lease election tolerates API disruption
using the OpenShift timing defaults, and replicas rejoin after losing a lease.
When the server shuts down gracefully, the leader releases the Lease so
a replacement can take over without waiting for the Lease to expire. A new
leadership term starts with an empty alert snapshot, and fetches from
previous terms are ignored. The collector refreshes each source once per
interval (30 seconds by default) whether or not it is scraped, and a source's
series expire two refresh intervals after its last successful refresh: the
slack of one interval tolerates a single slow or failed fetch, while a source
whose fetches stop disappears from the metric. Slow fetches cannot extend
freshness. Sources are tracked independently: if either retrieval fails,
its series expire on the same limit while the other source's series continue
to refresh. If alert-metric initialization fails, the server exits instead
of serving without alert metrics.

## Alert management metrics

`alerts_effective_active_at_timestamp_seconds` contains each alert that survives
ARC relabeling. Its value is the earliest active timestamp in Unix seconds,
with labels after relabeling, classification labels, and `alertstate`.
Alerts whose effective labels and state
are identical produce one series with the earliest timestamp. Overlapping backends
are deduplicated with Alertmanager preferred over Prometheus and Thanos;
Thanos-only user-workload alerts are retained. Alerts without an active
timestamp are excluded.

Its `alertstate` label can be `firing`, `pending`, or `silenced`.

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

## E2E testing

The metrics E2E tests require a kubeconfig that can read
`openshift-monitoring/metrics-client-certs`, get the
`monitoring-plugin-metrics` Lease and plugin pods, and create
`pods/portforward` in `openshift-monitoring`. They use the secret's `tls.crt`
and `tls.key` for scrapes. `PLUGIN_URL` usually points at a reencrypt route,
which terminates TLS at the router and cannot forward the scrape client
certificate, so the tests port-forward to the Lease holder pod (the only
replica serving the alert metrics) and scrape it directly. Serving certificate
validation is disabled for that connection.

Run `make test-e2e` against that backend. A CI runner that starts the backend
over plain HTTP must enable TLS and update `PLUGIN_URL` before running this
suite.

Effective-alert and cleanup tests also require `alert-management-api` enabled.
The leader-election test additionally reads the plugin deployment, pods, and
the `monitoring-plugin-metrics` Lease, and skips when the deployment runs
fewer than two replicas.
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
