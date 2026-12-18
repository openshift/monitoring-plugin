#!/usr/bin/env bash
# Runs the Playwright lifecycle for the suites selected by CI.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

make_command=${1:-make}

# Reject missing or unknown suites before registering cleanup or touching the cluster.
suite_components >/dev/null

cleanup() {
    local status=$? teardown_status=0
    trap - EXIT
    "$make_command" e2e-teardown || teardown_status=$?
    if ((teardown_status != 0)); then
        echo "E2E teardown failed (exit $teardown_status)." >&2
        if ((status == 0)); then
            status=$teardown_status
        fi
    fi
    exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"$make_command" e2e-setup
"$make_command" e2e-run
