#!/usr/bin/env bash
set -euo pipefail

# Cluster-scoped, so deleting the namespace doesn't remove it.
oc delete clusterrolebinding monitoring-plugin-e2e --ignore-not-found
oc delete namespace monitoring-plugin-e2e --ignore-not-found
