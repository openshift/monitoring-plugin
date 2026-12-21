#!/usr/bin/env bash
# Tears down the components in CLUSTER_COMPONENTS, in reverse order. Their dependencies
# stay: another component or test run may still use them.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

select_components
require_cluster
reversed=$(echo "$SELECTED" | tr ' ' '\n' | sed '1!G;h;$!d' | xargs)
for name in $reversed; do
    echo "==> teardown: $name"
    "$COMPONENTS_DIR/$name/teardown.sh"
done
