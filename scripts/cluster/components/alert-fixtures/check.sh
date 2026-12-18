#!/usr/bin/env bash
# Exits 0 when every fixture alert is firing; otherwise names the missing ones.
set -euo pipefail

dir=$(CDPATH='' cd "$(dirname "$0")" && pwd)
namespace=monitoring-plugin-e2e
budget=${1:-30}
if [[ ! $budget =~ ^[1-9][0-9]*$ ]]; then
    echo 'alert-fixtures: no time left for the readiness check' >&2
    exit 1
fi
deadline=$((SECONDS + budget))

remaining_time() {
    local remaining=$((deadline - SECONDS))
    if ((remaining <= 0)); then
        echo 'alert-fixtures: readiness request deadline exceeded' >&2
        return 1
    fi
    echo "$remaining"
}

bounded_oc() {
    local remaining
    remaining=$(remaining_time) || return 1
    oc --request-timeout="${remaining}s" "$@"
}

if ! bounded_oc -n "$namespace" get serviceaccount monitoring-plugin-e2e >/dev/null; then
    echo "alert-fixtures: not set up" >&2
    exit 1
fi

expected=$(sed -n 's/^ *- alert: *//p' "$dir/resources/prometheus-rules.yaml")
host=$(bounded_oc -n openshift-monitoring get route thanos-querier -o jsonpath='{.spec.host}')
token=$(bounded_oc -n "$namespace" create token monitoring-plugin-e2e --duration=10m)
query="ALERTS{namespace=\"$namespace\",alertstate=\"firing\"}"

# Test clusters often serve the route with a self-signed certificate.
remaining=$(remaining_time)
if ! response=$(curl --silent --show-error --insecure --get --max-time "$remaining" \
    --write-out '\n%{http_code}' --header "Authorization: Bearer $token" \
    --data-urlencode "query=$query" "https://$host/api/v1/query"); then
    echo 'alert-fixtures: Thanos query failed' >&2
    exit 1
fi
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
