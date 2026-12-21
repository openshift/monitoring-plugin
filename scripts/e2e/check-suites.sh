#!/usr/bin/env bash
# Checks, without a cluster, that every suite has a readiness check and requires only
# existing components.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

components=$(available_components)
errors=()
for suite in $(available_suites); do
    [[ -f $E2E_SPECS_DIR/$suite/readiness.setup.ts ]] \
        || errors+=("suite '$suite' has no readiness.setup.ts")
    for name in $(read_list "$E2E_SPECS_DIR/$suite/requires"); do
        grep -qxF -- "$name" <<<"$components" \
            || errors+=("suite '$suite' requires unknown component '$name'")
    done
done
if ((${#errors[@]} > 0)); then
    printf 'error: %s\n' "${errors[@]}" >&2
    exit 1
fi
echo "e2e suites OK: $(available_suites | xargs)"
