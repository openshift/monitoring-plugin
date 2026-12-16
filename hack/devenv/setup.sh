#!/usr/bin/env bash
set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

with_lightspeed=false
for arg in "$@"; do
  case "${arg}" in
    --with-lightspeed) with_lightspeed=true ;;
    *) echo "Unknown argument: ${arg}" >&2; echo "Usage: $0 [--with-lightspeed]" >&2; exit 1 ;;
  esac
done

if oc -n openshift-opentelemetry-operator get deploy opentelemetry-operator-controller-manager >/dev/null 2>&1; then
  echo "OpenTelemetry operator already installed, skipping."
else
  oc apply -f "${dir}/operators/opentelemetry.yaml"
  oc -n openshift-opentelemetry-operator wait --for=create deploy/opentelemetry-operator-controller-manager --timeout=10m
fi
oc -n openshift-opentelemetry-operator rollout status deploy/opentelemetry-operator-controller-manager --timeout=10m

if oc -n openshift-tempo-operator get deploy tempo-operator-controller >/dev/null 2>&1; then
  echo "Tempo operator already installed, skipping."
else
  oc apply -f "${dir}/operators/tempo.yaml"
  oc -n openshift-tempo-operator wait --for=create deploy/tempo-operator-controller --timeout=10m
fi
oc -n openshift-tempo-operator rollout status deploy/tempo-operator-controller --timeout=10m

oc apply -k "${dir}/tempo"
oc -n tracing wait --for=condition=Ready tempostack/tempo1 --timeout=15m
oc -n tracing wait --for=condition=Ready tempostack/tempo2 --timeout=15m
oc -n tracing wait --for=condition=Ready tempostack/multitenant --timeout=15m
echo "Tempo instances are ready."

if [[ "${with_lightspeed}" == true ]]; then
  if oc -n openshift-lightspeed get deploy lightspeed-operator-controller-manager >/dev/null 2>&1; then
    echo "Lightspeed operator already installed, skipping."
  else
    oc apply -f "${dir}/operators/lightspeed.yaml"
    oc -n openshift-lightspeed wait --for=create deploy/lightspeed-operator-controller-manager --timeout=10m
  fi
  oc -n openshift-lightspeed rollout status deploy/lightspeed-operator-controller-manager --timeout=10m
  oc wait --for=condition=Established crd/olsconfigs.ols.openshift.io --timeout=5m
  oc apply -f "${dir}/lightspeed"
else
  echo "Skipping OpenShift Lightspeed (pass --with-lightspeed to install it)."
fi
