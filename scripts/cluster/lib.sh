#!/usr/bin/env bash
# Shared by the cluster dispatchers and by scripts/e2e. Source it; don't run it.
# Plain bash 3.2: macOS still ships it.

CLUSTER_DIR=$(CDPATH='' cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
COMPONENTS_DIR="$CLUSTER_DIR/components"

die() {
    echo "error: $*" >&2
    exit 1
}

# Prints the names in a list file: one per line, blank lines and '#' comments ignored.
read_list() {
    sed -e 's/#.*//' -e 's/[[:space:]]//g' "$1" | grep -v '^$' || true
}

available_components() {
    local dir
    for dir in "$COMPONENTS_DIR"/*/; do
        [[ -f $dir/setup.sh ]] && basename "$dir"
    done
}

# Sets SELECTED to the names in CLUSTER_COMPONENTS, after checking each exists.
select_components() {
    local available name
    available=$(available_components)
    SELECTED=$(echo "${CLUSTER_COMPONENTS:-}" | xargs)
    [[ -n $SELECTED ]] \
        || die "CLUSTER_COMPONENTS is empty; set it to one or more of: $(echo "$available" | xargs)"
    for name in $SELECTED; do
        grep -qxF -- "$name" <<<"$available" \
            || die "unknown component '$name'; available components: $(echo "$available" | xargs)"
    done
}

# Sets RESOLVED to the given components plus everything they require, dependencies
# first, each once.
resolve_components() {
    local name
    RESOLVED=""
    for name in "$@"; do
        _resolve "$name" ""
    done
    RESOLVED=$(echo "$RESOLVED" | xargs)
}

_resolve() {
    local name=$1 chain=$2 dep requires
    case " $RESOLVED " in *" $name "*) return ;; esac
    case " $chain " in *" $name "*) die "dependency cycle: $(echo "$chain $name" | xargs | sed 's/ / -> /g')" ;; esac
    [[ -f $COMPONENTS_DIR/$name/setup.sh ]] \
        || die "unknown component '$name', required by ${chain##* }"
    requires="$COMPONENTS_DIR/$name/requires"
    if [[ -f $requires ]]; then
        for dep in $(read_list "$requires"); do
            _resolve "$dep" "$chain $name"
        done
    fi
    RESOLVED="$RESOLVED $name"
}

require_cluster() {
    oc whoami >/dev/null 2>&1 \
        || die "cannot reach a cluster; log in with 'oc login' or set KUBECONFIG"
}
