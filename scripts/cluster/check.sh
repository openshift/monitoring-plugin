#!/usr/bin/env bash
# Checks, without changing anything, that the components in CLUSTER_COMPONENTS and
# everything they require are ready.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

select_components
# shellcheck disable=SC2086 # Word splitting is intended.
resolve_components $SELECTED
require_cluster
not_ready=()
for name in $RESOLVED; do
    if "$COMPONENTS_DIR/$name/check.sh"; then
        echo "ready: $name"
    else
        not_ready+=("$name")
    fi
done
((${#not_ready[@]} == 0)) || die "not ready: ${not_ready[*]}"
