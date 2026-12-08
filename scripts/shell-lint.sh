#!/usr/bin/env bash
# Checks or formats the repository's *.sh files, minus .shellignore (gitignore syntax).
# Usage: scripts/shell-lint.sh check|format [paths...]
# Paths are relative to the repository root. Directories are filtered by .shellignore,
# files named explicitly are not. Tool paths come from SHELLCHECK, SHFMT and RG.
set -euo pipefail

mode=${1:-}
case $mode in
    check | format) shift ;;
    *)
        echo "usage: $0 check|format [paths...]" >&2
        exit 2
        ;;
esac
: "${SHELLCHECK:?}" "${SHFMT:?}" "${RG:?}"

CDPATH='' cd "$(dirname "$0")/.."

# rg exits 1 when nothing matches and 2 on errors such as a missing path.
rc=0
list=$("$RG" --files --hidden --glob '*.sh' --ignore-file .shellignore -- "$@") || rc=$?
((rc <= 1)) || exit "$rc"

files=()
while IFS= read -r f; do
    # --glob does not filter paths named explicitly.
    if [[ $f == *.sh ]]; then files+=("$f"); fi
done < <(printf '%s\n' "$list" | sort -u)

n=${#files[@]}
if ((n == 0)); then
    echo "$mode-shell: no files"
    exit 0
fi

if [[ $mode == format ]]; then
    "$SHFMT" -w -l "${files[@]}"
    exit 0
fi

rc=0
"$SHELLCHECK" --severity=style "${files[@]}" || rc=1
"$SHFMT" -d "${files[@]}" || rc=1
if ((rc != 0)); then
    echo "lint-shell: run 'make format' to apply the shfmt diff; fix shellcheck findings by hand." >&2
    exit 1
fi
echo "Success: No issues found in $n file$( ((n == 1)) || echo s)"
