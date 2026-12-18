#!/usr/bin/env bash
# A platform-monitored namespace with always-firing fixture alerts, one per e2e
# scenario. Returns once every fixture alert is firing.
set -euo pipefail

dir=$(CDPATH='' cd "$(dirname "$0")" && pwd)
timeout=${CLUSTER_SETUP_TIMEOUT:-300}

oc apply -f "$dir/resources/namespace.yaml"
oc apply -f "$dir/resources/rbac.yaml" -f "$dir/resources/prometheus-rules.yaml"

echo "Waiting up to ${timeout}s for the fixture alerts to fire..."
deadline=$((SECONDS + timeout))
until result=$("$dir/check.sh" 2>&1); do
    if ((SECONDS >= deadline)); then
        echo "error: after ${timeout}s, ${result#alert-fixtures: }" >&2
        exit 1
    fi
    sleep 10
done
echo "All fixture alerts are firing."
