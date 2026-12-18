#!/usr/bin/env bash
# Exits 0 when every fixture alert is firing; otherwise names the missing ones.
set -euo pipefail

dir=$(CDPATH='' cd "$(dirname "$0")" && pwd)
namespace=monitoring-plugin-e2e

if ! oc -n "$namespace" get serviceaccount monitoring-plugin-e2e >/dev/null 2>&1; then
    echo "alert-fixtures: not set up" >&2
    exit 1
fi

expected=$(sed -n 's/^ *- alert: *//p' "$dir/resources/prometheus-rules.yaml")
host=$(oc -n openshift-monitoring get route thanos-querier -o jsonpath='{.spec.host}')
token=$(oc -n "$namespace" create token monitoring-plugin-e2e --duration=10m)
query="ALERTS{namespace=\"$namespace\",alertstate=\"firing\"}"

# Test clusters often serve the route with a self-signed certificate.
response=$(curl --silent --insecure --get --write-out '\n%{http_code}' \
    --header "Authorization: Bearer $token" \
    --data-urlencode "query=$query" \
    "https://$host/api/v1/query" || true)
status=${response##*$'\n'}
firing=$(grep -o '"alertname":"[^"]*"' <<<"$response" | cut -d'"' -f4 || true)

missing=()
for alert in $expected; do
    grep -qxF "$alert" <<<"$firing" || missing+=("$alert")
done
if ((${#missing[@]} > 0)); then
    echo "alert-fixtures: not firing: ${missing[*]} (Thanos Querier: HTTP $status)" >&2
    exit 1
fi
