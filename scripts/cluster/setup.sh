#!/usr/bin/env bash
# Sets up the components in CLUSTER_COMPONENTS (space-separated) and everything they
# require, dependencies first.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

select_components
# shellcheck disable=SC2086 # Word splitting is intended.
resolve_components $SELECTED
require_cluster
echo "Setting up: $RESOLVED"
for name in $RESOLVED; do
    echo "==> setup: $name"
    "$COMPONENTS_DIR/$name/setup.sh"
done
