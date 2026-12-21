# OpenShift Monitoring Plugin

This plugin enables frontend UI based on feature flags passed to the backend. These features are generally grouped under two sets, those deployed by the [Cluster Monitoring Operator](https://github.com/openshift/cluster-monitoring-operator) (alerting, dashboards, metrics and targets) and those deployed by the [Cluster Observability Operator](https://github.com/rhobs/observability-operator) (ACM Alerting, Perses Dashboards, Incidents). CMO is included and enabled by default on most installations of OpenShift so observability signals needed for these features are expected to be present in any cluster, while the COO features utilize optional observability signals which are installed through COO. Information on running the plugin as it if were deployed through CMO can be found under the [monitoring-plugin](#monitoring-plugin) heading and the other set can be found under the [monitoring-console-plugin](#monitoring-console-plugin-mcp) heading.

## Feature Flags

Define backend feature keys in [server.go](pkg/server/server.go) and frontend flags in [useFeatures.ts](web/src/shared/hooks/useFeatures.ts). For features that add Console extensions, register the JSON patch and its enabling condition in [`patchManifest`](pkg/server/plugin_handler.go).

For example, `alert-management-api` enables backend routes and [adds Console navigation and a route](config/alert-management-api.patch.json). By contrast, `agent-navigation` has no patch and instead is just checked through the `/api/features` endpoint and the `useFeatures` hook. Other features, like `acm-alerting`, may also look to new feature flags to the [server](cmd/plugin-backend.go).

Selected feature flags:

| Feature                 | OCP Version |
| ----------------------- | ----------- |
| acm-alerting            | 4.14+       |
| perses-dashboards       | 4.14+       |
| cluster-health-analyzer | 4.17+       |
| alerting                | 5.0+        |
| legacy-dashboards       | 5.0+        |
| metrics                 | 5.0+        |
| targets                 | 5.0+        |
| overview                | 5.1+        |
| alert-management-api    | 5.2+        |

## monitoring-plugin

This section describes knowledge helpful to development of the default monitoring-plugin.

### Docker image

Before you can deploy the plugin on a cluster, you must build an image and push it to an image registry.

1. Build the image:

   ```sh
   docker build -t quay.io/my-repository/my-plugin:latest .
   ```

2. Run the image:

   ```sh
   docker run -it --rm -d -p 9001:9443 quay.io/my-repository/my-plugin:latest
   ```

3. Push the image:

   ```sh
   docker push quay.io/my-repository/my-plugin:latest
   ```

NOTE: If you have a Mac with Apple silicon, you will need to add the flag `--platform=linux/amd64` when building the image to target the correct platform to run in-cluster. We recommend utilizing the `make build-image` action to build and push the image.

### Deployment on cluster

### Running using Devspace

Install the [DevSpace CLI](https://www.devspace.sh/docs/getting-started/installation).

Devspace works by "taking over" a pod. It does this by scaling down the original, forwarding the traffic to its own pod, copying any mounted files and directories (like certs) and then syncing changes you make locally into that pod. Our configuration syncs `web/dist` to `/opt/app-root/web/dist`, where the Go backend serves the frontend files from, and syncs `cmd/`, `pkg/`, `internal/`, `config/`, `go.mod`, and `go.sum` into the pod. Air watches the Go source files and JSON config patches, rebuilding and restarting the backend when they change.

Run the webpack dev server locally to rebuild frontend assets. Disable the browser's network cache and refresh to pick up changed chunks. If a rebuild changes `plugin-manifest.json`, restart the backend too: it reads the manifest at startup, and Air does not watch `web/dist`.

#### Monitoring Features

The MP pipeline scales down CMO so it does not reconcile the monitoring-plugin pod during development.

```sh
make start-frontend
devspace dev # select mp
```

Running `devspace purge` and selecting `mp` will scale the CMO deployment back up

#### COO Features: ACM Alerting, Perses Dashboards, Health analyzer

When running the `devspace dev` command, the pipeline will run `install-coo.sh` which will attempt to install COO if it isn't already installed. It then creates a `Monitoring` `UIPlugin` configured for ACM, Perses and Cluster Health Analyzer. The development backend uses the separate `MCP_DEVSPACE_FEATURES` list in the Makefile. Once the `monitoring-console-plugin` deployment is ready it will scale down COO to prevent it from attempting to reconcile the deployment.

```sh
make start-mcp-frontend
devspace dev # select mcp
```

Running `devspace purge` and selecting `mcp` will scale the COO deployment back up.

### Local Development

#### Editor configuration

Some of the lint rules for typescript which we have enabled in our codebase are not supported by prettier and need to be solved by running `eslint --fix` You can configure your code editor to perform this on save/format although some setup is needed:

- zed: <https://zed.dev/docs/languages/javascript#eslint>
- vscode: <https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint>

We recommend running the following eslint rules when formatting:

- `import/order`
- `sort-imports`

#### Dependencies

1. [Node.js 22+](https://nodejs.org/en/) and [npm](https://www.npmjs.com/)
2. [oc](https://mirror.openshift.com/pub/openshift-v4/clients/oc/4.4/)
3. [podman 3.2.0+](https://podman.io) or [Docker](https://www.docker.com)
4. Make and a [Go](https://go.dev/dl/) toolchain supporting the version in [go.mod](go.mod).
5. An OpenShift cluster and kubectl/oc logged in as an admin user

#### Running Locally

```bash
# Login to an OpenShift cluster
oc login <clusterAddress> -u <username> -p <password>

# Start podman (or Docker)
podman machine init
podman machine start

# Install dependencies
make install

# Run the frontend
make start-frontend
# In a separate terminal
# Run the backend
make start-backend
# In a separate terminal
make start-console
```

The application will be running at [localhost:9000](http://localhost:9000/).

#### Local Development Troubleshooting

1. Disable cache. Select 'disable cache' in your browser's DevTools > Network > 'disable cache'. Or use private/incognito mode in your browser.
2. Enable higher log verbosity by setting `-log-level=trace` when starting the plugin backend. For more options to set log level see [logrus documentation](https://github.com/sirupsen/logrus?tab=readme-ov-file#level-logging).

   > **Warning**: at `trace` level the backend logs every incoming request, including the full request URI and query string. Query strings can carry PromQL expressions, namespaces, label values and Tempo search parameters. Enable `trace` only temporarily while debugging, and avoid it in production clusters.

## monitoring-console-plugin (mcp)

### Dependencies

1. [Local development dependencies](#dependencies)
2. [yq](https://github.com/mikefarah/yq) for acm deployment
3. sed ([gnu-sed](https://formulae.brew.sh/formula/gnu-sed) for mac, with sed being aliased to that gnu-sed)

### Building an image

This target runs `make lint-backend` (including `go mod tidy`) on the host, builds the MCP development image for `linux/amd64`, and pushes the image to quay by default. Set `PUSH=0` to build without pushing.

```bash
make build-dev-mcp-image
```

### Redux Store

The manifest patches register reducers under `state.plugins.mp` for `monitoring-plugin` and `state.plugins.mcp` for `monitoring-console-plugin`. Use [`getObserveState(plugin, state)`](web/src/shared/hooks/usePerspective.tsx) to select the store by plugin identity.

### Local Development

```bash
# Login to an OpenShift cluster
oc login <clusterAddress> -u <username> -p <password>

# Start podman (or Docker) - Linux machines can skip this part
podman machine init
podman machine start

# Install dependencies
make install

# Run the frontend under the MCP identity
make start-mcp-frontend

# In a separate terminal
make start-coo-backend

# In a separate terminal, load MCP in the Console bridge
make start-coo-console
```

`make start-coo-backend` uses `ALL_FEATURES` from the [Makefile](Makefile)

#### Local Development with Perses Proxy

The bridge script `start-console.sh` is configured to proxy to a local Perses instance running at port `:8080`. To run the local Perses instance you will need to clone the [perses/perses](https://github.com/perses/perses) repository and follow the start up instructions in [ui/README.md](https://github.com/perses/perses/blob/63601751674403f626d1dea3dec168bdad0ef1c7/ui/README.md) :

```bash
# Clone the perses/perses repo
git clone https://github.com/perses/perses.git
cd perses

# Follow the instructions in ui/README.md
cd ui
npm install
npm run build
./scripts/api_backend_dev.sh

# Lastly navigate to http://localhost:8080/ to see Perses app running
```

The bridge connects to the Perses backend on `:8080`. If you run the separate Perses UI dev server, open it on `:3000`.

##### Install COO && Perses Datasource && Perses Sample Dashboard

These steps install resources for the **cluster** Perses instance, not the local backend.

1. Install COO through the OpenShift UI > OperatorHub > Cluster Observability Operator
2. Install UIPlugin > monitoring
3. oc apply -f <PERSES_DATASOURCE_YAML>
   - See the [sample datasource YAML](https://github.com/observability-ui/development-tools/blob/main/monitoring-plugin/monitoring-console-plugin/perses/thanos-querier-datasource.yaml)
4. oc apply -f <PERSES_DASHBOARD_YAML>
   - See the [sample dashboard YAML](https://github.com/observability-ui/development-tools/blob/main/monitoring-plugin/monitoring-console-plugin/perses/perses-dashboard.yaml)

##### Port forward Perses Datasource

For **local** Perses, forward the cluster Thanos Querier service.

```bash
# Forward cluster Prometheus Instance to localhost:9090
oc port-forward -n openshift-monitoring service/prometheus-operated 9090:9090

# Test is port-forward returns Prometheus data from query 'up'
curl "http://localhost:9090/api/v1/query?query=up"
```

Configure the datasource in your local Perses instance to proxy to `http://localhost:9090/`.

#### Per-signal query timeouts

The backend reads `-plugin-config-path` (default `/etc/plugin/config.yaml`)
when it starts and exposes the configuration at `/config`. Durations in YAML
are Go duration strings; JSON sent to clients uses seconds:

```yaml
timeout: 120s
logging:
  timeout: 30s
  logsLimit: 1000
  schema: select
  showTimezoneSelector: true
distributedTracing:
  timeout: 60s
troubleshootingPanel:
  timeout: 45s
```

`distributedTracing.timeout` cancels Tempo discovery and proxied Tempo queries
in the backend, including requests from Perses. The discovery frontend uses
the same configured deadline instead of its default 30 seconds.
`troubleshootingPanel.timeout` cancels frontend Korrel8r requests, including
response-body decoding. It does not apply to the long-lived console event
stream used by agent navigation. Logging retains its existing query timeout.

For the new tracing and troubleshooting sections, omitting `timeout` preserves
existing behavior; explicit `0s` disables that signal's query deadline. Caller
cancellation still works. The backend reads the configuration at startup, so
restart it after changing the file. Once the new pods are serving, new queries
in open console tabs pick up the change without a page reload.

The top-level `timeout` remains a separate, shared HTTP read/write timeout and
also applies to ACM proxy servers. Set it higher than the longest signal query
(or to `0s` to disable it); per-signal settings cannot override this server-wide
limit or limits imposed by the Console or upstream services. Existing default
behavior is unchanged: a missing config file gives a 30-second server timeout,
while a valid config with no top-level timeout disables the server timeout.

#### Local Development with the Logging View (LokiStack)

The logging view runs under the `monitoring-console-plugin` identity. `logging`
is enabled by default for the local COO backend. To test it locally against a cluster that
runs a LokiStack (for example one set up with
[development-tools](https://github.com/observability-ui/development-tools/blob/main/logging/setup-logging-stack.sh)):

```bash
# In a separate terminal: forward the LokiStack gateway; start-console.sh
# proxies https://logging-loki-gateway-http.openshift-logging.svc:8080 to it
oc -n openshift-logging port-forward svc/logging-loki-gateway-http 8080:8080

# Frontend under the console-plugin identity (manifest name + i18n namespace)
make start-mcp-frontend

# Start the backend
make start-coo-backend

# Console bridge
make start-coo-console
```

`start-console.sh` fetches the cluster's service CA so the bridge can verify
the gateway's TLS certificate and registers
`/api/proxy/plugin/monitoring-console-plugin/loki/` for it. Override
`LOKI_HOST`, `LOKI_NAME` or `LOKI_NAMESPACE` for non-default LokiStacks, e.g.
`LOKI_HOST=http://localhost:3100` for a plain-HTTP local Loki

#### Local Development with the Troubleshooting Panel (Korrel8r)

The troubleshooting panel runs under the `monitoring-console-plugin` identity
and is off by default. To test it locally you need a cluster with COO and a
`TroubleshootingPanel` UIPlugin, which deploys Korrel8r:

```bash
# In a separate terminal: forward Korrel8r; start-console.sh proxies
# https://korrel8r.openshift-cluster-observability-operator.svc:9446 to it
oc -n openshift-cluster-observability-operator port-forward svc/korrel8r 9446:9443

# Frontend under the console-plugin identity (manifest name + i18n namespace)
make start-mcp-frontend

# Backend with the monitoring features + troubleshooting; append
# ,agent-navigation for the agent menu. Start it after the frontend's first
# compile: it reads web/dist/plugin-manifest.json once at startup.
make start-coo-backend 'ALL_FEATURES=$(MONITORING_FEATURES),troubleshooting'

# Console bridge
make start-coo-console
```

`start-console.sh` registers
`/api/proxy/plugin/monitoring-console-plugin/korrel8r/` for it and trusts the
cluster's service CA. Override `KORREL8R_HOST` or `KORREL8R_NAMESPACE` for a
non-default Korrel8r. Open an alert's details page in the admin perspective and
use the "Troubleshooting Panel" action.

Known local limits: the masthead "Signal correlation" launcher is missing
because Console only shows it for the legacy
`troubleshooting-panel-console-plugin`, and log and netflow graph nodes are
disabled because the `logging-view-plugin` and `netobserv-plugin` are not loaded.

The Korrel8r client in `web/src/features/troubleshooting/korrel8r/client/` is
generated: after updating `korrel8r-openapi.yaml` next to it, run
`npm run generate-korrel8r-client` from `web/` instead of editing it by hand.

For the running cypress tests, configure the [Cypress environment](web/cypress/README.md#required-variables), then run against the local bridge:

```sh
cd web/

CYPRESS_BASE_URL=http://localhost:9000 CYPRESS_TROUBLESHOOTING_ENABLED=true npm run test-cypress-troubleshooting
```

To check the disabled state, restart the backend without `troubleshooting` (`'ALL_FEATURES=$(MONITORING_FEATURES)'`) and rerun with the same base URL but without `CYPRESS_TROUBLESHOOTING_ENABLED`.

#### Local Development with Distributed Tracing (Tempo)

Distributed tracing runs under the `monitoring-console-plugin` identity and is
off by default (`tracing` feature). Unlike the logging view, the bridge does
not call Tempo itself: the plugin backend proxies trace queries to
`https://tempo-<name>-gateway.<namespace>.svc:8080`, a cluster service name, and
verifies the gateway's service-CA certificate. A backend on your machine
therefore has to resolve that name and trust that CA. In-cluster DNS provides service name resolution; TLS verification still depends on the backend's configured trust roots.

Prerequisites:

- A cluster with the Tempo operator and a TempoStack or TempoMonolithic receiving traces in `openshift` tenancy mode. Single-tenant instances are not supported.
- `oc login` as a user who can list `tempostacks` and `tempomonolithics`
  cluster-wide (cluster-admin on a dev cluster): the local backend lists them
  with your kubeconfig identity instead of the plugin service account.
- The local bridge loads only `monitoring-console-plugin`, not the legacy
  `distributed-tracing-console-plugin`, so the two do not conflict.

Map each gateway's service name to its own loopback address, once, and forward
the gateway to it in a separate terminal. Every gateway listens on 8080, so the
address, not the port, keeps instances apart. Remove the entry when you stop
developing:

```bash
echo '127.0.0.2 tempo-<name>-gateway.<namespace>.svc' | sudo tee -a /etc/hosts
oc -n <namespace> port-forward --address 127.0.0.2 svc/tempo-<name>-gateway 8080:8080
```

The backend reads the gateways' CA from its trust store, so hand it your system
roots plus the cluster service CA (`SSL_CERT_FILE` replaces the whole store):

```bash
oc -n <namespace> get configmap openshift-service-ca.crt \
  -o jsonpath='{.data.service-ca\.crt}' > /tmp/tracing-service-ca.crt
cat /etc/ssl/certs/ca-certificates.crt /tmp/tracing-service-ca.crt > /tmp/tracing-ca-bundle.crt
```

Then start the plugin as for any other feature:

```bash
# Frontend under the console-plugin identity (manifest name + i18n namespace)
make start-mcp-frontend

# Backend with tracing. It reads web/dist/plugin-manifest.json once at startup,
# so start it after the frontend's first compile.
SSL_CERT_FILE=/tmp/tracing-ca-bundle.crt KUBECONFIG=$HOME/.kube/config \
  make start-coo-backend 'ALL_FEATURES=$(MONITORING_FEATURES),tracing'

# Console bridge
make start-coo-console
```

`start-console.sh` registers
`/api/proxy/plugin/monitoring-console-plugin/backend/` so your token reaches
the backend's Tempo proxy.

Configure the [Cypress environment](web/cypress/README.md#required-variables), then run from `web/`:

```bash
# Merged feature smoke, disabled run (backend without the tracing feature)
npm run test-cypress-tracing
# Enabled run: instance and tenant are required and must contain recent traces;
# the local backend needs the gateway reachable as described above.
# The smoke searches, opens a trace, and checks its MCP detail request and rendered spans.
npm run test-cypress-tracing -- --env TRACING_ENABLED=true,TRACING_TEMPO_INSTANCE=<namespace>/<name>,TRACING_TEMPO_TENANT=<tenant>
# Legacy e2e suite: installs operators and targets the COO-deployed legacy
# plugin on the cluster Console, not this local setup (see web/cypress/README.md)
npm run test-cypress-tracing-legacy
```
