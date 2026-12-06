# Backend metrics

The backend serves Prometheus metrics at `/metrics` on its HTTPS listener.
Go and process metrics are available regardless of any feature. The endpoint
also exposes the effective alert timestamp metrics described below when the
alert metrics collector runs: with the `alert-management-api` feature or the
standalone `alert-metrics` feature enabled. `alert-metrics` runs the
collector without the alert management API routes and still requires a
kubeconfig. It only reads AlertRelabelConfigs: the orphaned-config cleanup
that writes them runs only with the alert management API.

Authentication and authorization follow the [OpenShift metrics conventions](https://github.com/openshift/enhancements/blob/master/CONVENTIONS.md#handling-kube-apiserver-disruption).
The endpoint authorizes `system:serviceaccount:openshift-monitoring:prometheus-k8s`
using the client CA configured below. Other plugin routes, including `/health`,
do not require a client certificate or reject one signed by another CA.

## Operator integration

The deploying operator must configure the following independently of the alert
management feature:

- HTTPS with the plugin's serving certificate and key.
- Mount the `openshift-monitoring/metrics-client-ca` ConfigMap at
  `/etc/tls/client` and set `--client-ca-file=/etc/tls/client/client-ca.crt`.
  The backend reloads the mounted CA bundle when it rotates and verifies
  each scrape against the bundle it currently caches, so removing a CA also
  rejects scrapes on connections that were authenticated before the
  rotation. No additional Kubernetes API permissions are needed for
  metrics authentication.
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
  validates the plugin's serving certificate; set `tlsConfig.serverName`
  to the service DNS name, as above, so the certificate is validated
  against the service rather than the scraped pod address. Keep every
  replica a scrape target and do not pin `instance` or drop the discovery
  labels in `relabelings`: with two replicas, identical target label sets make
  Prometheus keep only one of the duplicate targets, it may not be the
  leader, and alert series can be lost entirely. `honorLabels: true`
  makes an alert's own labels (for example `namespace`) win over the
  target's discovery labels. Only the elected leader exposes the alert
  metric families, so alert series carry the current leader's target
  labels; Go and process metrics keep their per-replica labels.

While either feature runs the collector, the plugin service account also
needs `get`, `create`, and `update` on coordination API Leases in
`openshift-monitoring`. The alert collector uses the
`monitoring-plugin-metrics` Lease so only the
leader emits alert metrics. Lease election tolerates API disruption
using the OpenShift timing defaults, and replicas rejoin after losing a lease.
When the server shuts down gracefully, the leader attempts to release the
Lease so a replacement can take over without waiting for the Lease to
expire. If the API is unavailable, shutdown stops waiting after 15 seconds
and a replacement takes over only when the Lease expires on its own. A new
leadership term starts with an empty alert snapshot, and fetches from
previous terms are ignored. Platform and user-workload refresh independently
every 30 seconds by default. Active and pending series expire separately,
two intervals after the start of their last successful fetch. For example,
if platform Alertmanager is healthy but Prometheus is unavailable, active
series refresh while pending series keep their original expiry. Incomplete
Thanos tenancy results do not replace a user-workload snapshot unless the
user-workload Prometheus route provides a fallback. This includes
successful responses carrying partial-response warnings.

The relabel Secret is retried separately from rule updates. Platform metrics
wait for the first successful Secret read (or a confirmed absence); later
read or parse failures leave the last valid configuration in use. If informer
initialization fails, the server exits instead of serving without alert
metrics. Initial informer synchronization waits
are bounded to 30 seconds per informer, so an API that cannot be listed,
for example because a CRD is missing, fails initialization instead of
hanging the server.

## Alert management metrics

`alerts_effective_active_at_timestamp_seconds` contains each platform alert that
survives ARC relabeling. User-workload alerts skip ARC relabeling, so ARC drop
rules do not remove them. The value is the earliest active timestamp in Unix
seconds, with labels after relabeling, classification labels, and `alertstate`.
Alerts whose effective labels and state
are identical produce one series with the earliest timestamp. Overlapping backends
are deduplicated at scrape time using only unexpired copies, with Alertmanager
preferred over Prometheus and Thanos. A raw Thanos alert can also match a
delivered user alert when the only differences are unambiguous external labels
added by the sending Prometheus. A fresh fallback can still be exported
after the preferred copy expires. Alerts without an active
timestamp are excluded.

Its `alertstate` label can be `firing`, `pending`, or `silenced`.

User-workload firing and silenced states come from the user-workload
Alertmanager, which owns the delivered state, while pending alerts come
from Thanos tenancy. While the user-workload Alertmanager is unreachable,
Thanos alerts alone are published, matching the platform behavior during
an Alertmanager outage.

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
rule reads, drops, or writes. A label a rule writes stays in the
comparison and its written value must match the Alertmanager alert's
value. The Alertmanager alert must carry a non-empty value for every
excluded name; only a unique match enriches the timestamp, otherwise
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
They aggregate the leader's scrape target labels away, for example
`max by (alertname, alertstate, openshift_io_alert_source)`
(illustrative; CMO supplies the actual expressions), keeping every label
that distinguishes alerts such as `alertstate`, so the series identity
stays stable when leadership moves to another replica.
They alert on the exposed series and are separate from any health monitoring
of the plugin component itself.

## E2E testing

The metrics E2E tests require a kubeconfig that can read
`openshift-monitoring/metrics-client-certs`, read the
`monitoring-plugin-metrics` Lease and plugin pods, and create
`pods/portforward` requests in `openshift-monitoring`. Before the tests
run, `TestMain` enables user workload monitoring when it is off: it
reads, creates when absent, and updates the
`openshift-monitoring/cluster-monitoring-config` ConfigMap (so the
kubeconfig also needs create and delete ConfigMap permissions), waits
for the `user-workload` Prometheus in
`openshift-user-workload-monitoring` to report Available, and restores
the previous ConfigMap contents, deleting the ConfigMap it created, when
the suite finishes. The effective-alert
tests also create their fixtures with the kubeconfig: namespaces (the
framework also deletes them on cleanup), PrometheusRules in those
namespaces, and an AlertRelabelConfig in `openshift-monitoring`; they read
the plugin's `/api/v1/alerting/alerts` with the framework's bearer token, which
comes from the kubeconfig or, for client-certificate kubeconfigs, from a
service-account token the framework creates. For those kubeconfigs the
framework creates the ServiceAccount `e2e-management-api` in the `default`
namespace and binds it to `cluster-admin` through the
`e2e-management-api` ClusterRoleBinding; its generated token expires
after one hour, and suite cleanup does not remove the ServiceAccount or
the ClusterRoleBinding, so operators may want to delete them manually.
They use the secret's
`tls.crt` and `tls.key` for scrapes. Because `PLUGIN_URL` usually points
at a reencrypt route, which terminates TLS at the router and cannot
forward the scrape client certificate, the tests instead read the metrics
Lease to find the leader pod (the only replica serving the alert
metrics), resolve its HTTPS port, and scrape through a pod port-forward,
which forwards the client certificate to the plugin directly. As with the
existing test framework, serving certificate validation is disabled for
the forwarded connection.

Run `make test-e2e` against that backend with both `KUBECONFIG` and
`PLUGIN_URL` set: the suite fails during framework initialization when
either is missing. A CI runner that starts the backend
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
