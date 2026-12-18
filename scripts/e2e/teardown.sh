#!/usr/bin/env bash
# Tears down the components the suites in E2E_SUITES require directly; shared
# dependencies stay.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

components=$(suite_components)
if [[ -z $components ]]; then
    echo "The selected suites require no cluster components."
    exit 0
fi
CLUSTER_COMPONENTS=$components exec "$CLUSTER_DIR/teardown.sh"
