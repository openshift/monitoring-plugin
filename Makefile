VERSION     ?= latest
PLATFORMS   ?= linux/arm64,linux/amd64
ORG         ?= openshift-observability-ui
PLUGIN_NAME ?=monitoring-plugin
IMAGE       ?= quay.io/${ORG}/${PLUGIN_NAME}:${VERSION}
MONITORING_FEATURES    ?=alerting,alert-management-api,overview,targets,legacy-dashboards,metrics
ALL_FEATURES    ?=$(MONITORING_FEATURES),cluster-health-analyzer,perses-dashboards,logging
MCP_DEVSPACE_FEATURES  ?=cluster-health-analyzer,perses-dashboards,perses-ui-customization,acm-alerting

# Makefile.tools' first rule would otherwise become the default goal.
.DEFAULT_GOAL := install-frontend

# Optional: image builds may copy only the Makefile.
TOOLS_MAKEFILE := $(dir $(lastword $(MAKEFILE_LIST)))Makefile.tools
-include $(TOOLS_MAKEFILE)

.PHONY: require-tools
require-tools:
	@[ -n "$(SHELLCHECK)" ] || { echo "$(TOOLS_MAKEFILE) not found: the lint and format targets need it" >&2; exit 1; }

export NODE_OPTIONS?=--max_old_space_size=8192

.PHONY: install-frontend
install-frontend:
	cd web && npm install

.PHONY: install-frontend-ci
install-frontend-ci:
	cd web && npm ci --ignore-scripts

.PHONY: install-frontend-ci-clean
install-frontend-ci-clean: install-frontend-ci
	cd web && npm cache clean

.PHONY: build-frontend
build-frontend:
	cd web && npm run build

.PHONY: start-frontend
start-frontend:
	cd web && npm run start

.PHONY: start-mcp-frontend
start-mcp-frontend:
	cd web && CONSOLE_PLUGIN_NAME=monitoring-console-plugin npm run start

.PHONY: start-console
start-console:
	./scripts/start-console.sh

.PHONY: start-coo-console
start-coo-console:
	CONSOLE_PLUGIN_NAME=monitoring-console-plugin make start-console

.PHONY: i18n-frontend
i18n-frontend:
	cd web && npm run i18n

.PHONY: lint
lint: lint-frontend lint-backend lint-shell lint-markdown

.PHONY: lint-frontend
lint-frontend:
	cd web && npm run lint
	cd web && npm run lint:tsc
	cd web && npm run lint:tsc:cypress
	cd web && npm run lint:tsc:e2e
	./scripts/e2e/check-suites.sh

.PHONY: lint-shell
lint-shell: require-tools $(SHELLCHECK) $(SHFMT) $(RG)
	@SHELLCHECK=$(SHELLCHECK) SHFMT=$(SHFMT) RG=$(RG) ./scripts/shell-lint.sh check $(FILES)

.PHONY: format-shell
format-shell: require-tools $(SHFMT) $(RG)
	@SHELLCHECK=$(SHELLCHECK) SHFMT=$(SHFMT) RG=$(RG) ./scripts/shell-lint.sh format $(FILES)

.PHONY: lint-markdown
lint-markdown: require-tools $(RUMDL)
	@$(RUMDL) check $(or $(FILES),.) || { echo "lint-markdown: run 'make format' to apply the fixable issues." >&2; exit 1; }

.PHONY: format-markdown
format-markdown: require-tools $(RUMDL)
	$(RUMDL) fmt $(or $(FILES),.)

.PHONY: format-frontend
format-frontend:
	cd web && npm run lint-fix

.PHONY: format-backend
format-backend: require-tools $(GOLANGCI_LINT)
	go mod tidy
	$(GOLANGCI_LINT) fmt -c $(shell pwd)/.golangci-lint.yaml

# Applies the automatic fixes for what `make lint` checks; lint targets never modify files.
.PHONY: format
format: format-frontend format-backend format-shell format-markdown

.PHONY: install-backend
install-backend:
	go mod download

.PHONY: generate-openapi
generate-openapi:
	go generate ./internal/managementrouter
	cd web && npm run generate:alert-management-api

.PHONY: build-backend
build-backend:
	go build $(BUILD_OPTS) -mod=readonly -o plugin-backend cmd/plugin-backend.go

.PHONY: start-backend
start-backend:
	go run ./cmd/plugin-backend.go -port='9443' -config-path='./config' -static-path='./web/dist' -features='${MONITORING_FEATURES}'

.PHONY: start-coo-backend
start-coo-backend:
	go run ./cmd/plugin-backend.go -port='9443' -config-path='./config' -plugin-config-path='./hack/default-config.yaml' -static-path='./web/dist' -features='${ALL_FEATURES}'

.PHONY: test-backend
test-backend:
	go test ./pkg/... ./internal/... -v

.PHONY: build-e2e
build-e2e:
	go test -c -tags e2e ./test/e2e

.PHONY: test-e2e
test-e2e:
	go test -tags e2e -v -timeout=150m -count=1 ./test/e2e

.PHONY: cluster-setup
cluster-setup:
	CLUSTER_COMPONENTS="$(CLUSTER_COMPONENTS)" ./scripts/cluster/setup.sh

.PHONY: cluster-check
cluster-check:
	CLUSTER_COMPONENTS="$(CLUSTER_COMPONENTS)" ./scripts/cluster/check.sh

.PHONY: cluster-teardown
cluster-teardown:
	CLUSTER_COMPONENTS="$(CLUSTER_COMPONENTS)" ./scripts/cluster/teardown.sh

.PHONY: e2e-setup
e2e-setup:
	E2E_SUITES="$(E2E_SUITES)" ./scripts/e2e/setup.sh

.PHONY: e2e-run
e2e-run:
	cd web && npm run test:e2e

.PHONY: e2e-teardown
e2e-teardown:
	E2E_SUITES="$(E2E_SUITES)" ./scripts/e2e/teardown.sh

.PHONY: e2e-ci
e2e-ci:
	+./scripts/e2e/ci.sh "$(MAKE)"

.PHONY: test-frontend
test-frontend:
	cd web && npm run test:unit

.PHONY: test-frontend-unit
test-frontend-unit:
	cd web && npm run test:unit:ci

.PHONY: test-frontend-component
test-frontend-component:
	cd web && npm run test:component

.PHONY: test-logging-ui
test-logging-ui:
	./scripts/test-logging-ui.sh

.PHONY: build-image
build-image:
	./scripts/build-image.sh

.PHONY: install
install: require-tools install-frontend install-backend
	@$(MAKE) --no-print-directory tools || \
		echo "install: tool download failed; lint targets will retry it on first use." >&2

.PHONY: lint-backend
lint-backend: require-tools $(GOLANGCI_LINT)
	@{ go mod tidy -diff && $(GOLANGCI_LINT) -c $(shell pwd)/.golangci-lint.yaml run --verbose; } || \
		{ echo "lint-backend: run 'make format' to apply the go.mod and formatter fixes." >&2; exit 1; }

.PHONY: build-mcp-image
build-mcp-image:
	DOCKER_FILE_NAME="Dockerfile.mcp" REPO="monitoring-console-plugin" scripts/build-image.sh

.PHONY: build-dev-mcp-image
build-dev-mcp-image:
	DOCKER_FILE_NAME="Dockerfile.dev-mcp" REPO="monitoring-console-plugin" scripts/build-image.sh

.PHONY: start-devspace-backend
start-devspace-backend:
	air -c /opt/app-root/.air.toml -- -port='9443' -cert='/var/cert/tls.crt' -key='/var/cert/tls.key' -static-path='/opt/app-root/web/dist' -config-path='/opt/app-root/config' -features='${MONITORING_FEATURES}'

.PHONY: start-devspace-mcp-backend
start-devspace-mcp-backend:
	air -c /opt/app-root/.air.toml -- -port='9443' -cert='/var/serving-cert/tls.crt' -key='/var/serving-cert/tls.key' -static-path='/opt/app-root/web/dist' -config-path='/opt/app-root/config' -features='${MCP_DEVSPACE_FEATURES}' -alertmanager='https://alertmanager.open-cluster-management-observability.svc:9095' -thanos-querier='https://rbac-query-proxy.open-cluster-management-observability.svc:8443'

.PHONY: podman-cross-build
podman-cross-build:
	podman manifest create -a ${IMAGE}
	podman build --platform ${PLATFORMS} --manifest ${IMAGE} -f Dockerfile.mcp

.PHONY: podman-cross-build-push
podman-cross-build-push: podman-cross-build
	podman manifest push ${IMAGE}

.PHONY: test-translations
test-translations:
	./scripts/test-translations.sh

.PHONY: test-openapi-definition
test-openapi-definition:
	./scripts/test-openapi-definition.sh
