#!/usr/bin/env bash
# Maps the Playwright suites in E2E_SUITES to the cluster components they require.
# Source it; don't run it.

# shellcheck source=../cluster/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/../cluster/lib.sh"

E2E_SPECS_DIR=$(CDPATH='' cd "$CLUSTER_DIR/../../web/e2e" && pwd)

# A suite is a web/e2e directory with a `requires` file listing its components.
available_suites() {
    local dir
    for dir in "$E2E_SPECS_DIR"/*/; do
        if [[ -f $dir/requires ]]; then
            basename "$dir"
        fi
    done
}

# Prints the components required by the suites in E2E_SUITES, in order, each once.
suite_components() {
    local available suites suite components="" name
    available=$(available_suites)
    suites=$(echo "${E2E_SUITES:-}" | xargs)
    [[ -n $suites ]] \
        || die "E2E_SUITES is empty; set it to one or more of: $(echo "$available" | xargs)"
    for suite in $suites; do
        grep -qxF -- "$suite" <<<"$available" \
            || die "unknown suite '$suite'; available suites: $(echo "$available" | xargs)"
        for name in $(read_list "$E2E_SPECS_DIR/$suite/requires"); do
            case " $components " in *" $name "*) ;; *) components="$components $name" ;; esac
        done
    done
    echo "$components" | xargs
}
