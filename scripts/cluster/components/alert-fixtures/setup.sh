#!/usr/bin/env bash
# A platform-monitored namespace with always-firing fixture alerts, one per e2e
# scenario. Returns once every fixture alert is firing.
set -euo pipefail

dir=$(CDPATH='' cd "$(dirname "$0")" && pwd)
timeout=${CLUSTER_SETUP_TIMEOUT:-300}
if [[ ! $timeout =~ ^[1-9][0-9]*$ ]]; then
    echo 'CLUSTER_SETUP_TIMEOUT must be a positive number of seconds.' >&2
    exit 1
fi

oc apply -f "$dir/resources/namespace.yaml"
oc apply -f "$dir/resources/rbac.yaml" -f "$dir/resources/prometheus-rules.yaml"

echo "Waiting up to ${timeout}s for the fixture alerts to fire..."
deadline=$((SECONDS + timeout))
result='fixture alerts were not ready'
while ((SECONDS < deadline)); do
    if result=$("$dir/check.sh" "$((deadline - SECONDS))" 2>&1); then
        echo "All fixture alerts are firing."
        exit 0
    fi
    remaining=$((deadline - SECONDS))
    if ((remaining > 0)); then
        sleep "$((remaining < 10 ? remaining : 10))"
    fi
done
echo "error: after ${timeout}s, ${result#alert-fixtures: }" >&2
exit 1
