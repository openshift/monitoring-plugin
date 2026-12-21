#!/usr/bin/env bash
# Sets up the cluster components that the suites in E2E_SUITES require.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

components=$(suite_components)
if [[ -z $components ]]; then
    echo "The selected suites require no cluster components."
    exit 0
fi
CLUSTER_COMPONENTS=$components exec "$CLUSTER_DIR/setup.sh"
