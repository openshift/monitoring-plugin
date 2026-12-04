#!/usr/bin/env bash
# Prints the *.sh files to lint (the repository, or the given paths) minus .shellignore
# (gitignore syntax, no `!`). In a git checkout, gitignored files are skipped unless
# named explicitly; without .git (CI image) the tree is walked with find.
set -euo pipefail

caller_dir=$PWD
CDPATH='' cd "$(dirname "$0")/.."
repo_root=$PWD
exclude_file=.shellignore

# Converts a gitignore glob (without leading/trailing `/`) to an ERE body.
glob_to_regex() {
    local p=$1 re="" c i=0 n=${#1} at_segment_start
    while ((i < n)); do
        c=${p:i:1}
        # `**` is special only as a whole path segment.
        at_segment_start=false
        if ((i == 0)); then
            at_segment_start=true
        elif [[ ${p:$((i - 1)):1} == / ]]; then
            at_segment_start=true
        fi
        if [[ $at_segment_start == true && ${p:i:3} == '**/' ]]; then
            re+='(.*/)?'
            ((i += 3))
            continue
        fi
        if [[ $at_segment_start == true && ${p:i:2} == '**' ]] && ((i > 0 && i + 2 == n)); then
            re+='.*'
            ((i += 2))
            continue
        fi
        case $c in
            '*') re+='[^/]*' ;;
            '?') re+='[^/]' ;;
            '[')
                local j=$((i + 1)) class='['
                [[ ${p:j:1} == '!' ]] && class+='^' && ((j += 1))
                [[ ${p:j:1} == ']' ]] && class+=']' && ((j += 1))
                while ((j < n)) && [[ ${p:j:1} != ']' ]]; do
                    class+=${p:j:1}
                    ((j += 1))
                done
                if ((j < n)); then
                    re+="$class]"
                    i=$j
                else
                    re+='\['
                fi
                ;;
            \\)
                ((i += 1))
                c=${p:i:1}
                [[ $c == [[:alnum:]] ]] && re+=$c || re+="\\$c"
                ;;
            [.+\(\){}\|^\$]) re+="\\$c" ;;
            *) re+=$c ;;
        esac
        ((i += 1))
    done
    printf '%s' "$re"
}

regexes=()
dir_only=()
prune=(-false)
stale=0
while IFS= read -r line || [[ -n $line ]]; do
    pattern=${line%"${line##*[![:space:]]}"}
    [[ -z $pattern || $pattern == \#* ]] && continue

    only_dirs=false
    if [[ $pattern == */ ]]; then
        only_dirs=true
        pattern=${pattern%/}
    fi
    anchored=false
    [[ $pattern == */* ]] && anchored=true
    pattern=${pattern#/}

    re=$(glob_to_regex "$pattern")
    if [[ $anchored == true ]]; then
        regexes+=("^$re\$")
    else
        regexes+=("^(.*/)?$re\$")
    fi
    dir_only+=("$only_dirs")

    if [[ $pattern != *[*?[\\]* ]]; then
        if [[ $anchored == true && $only_dirs == false && ! -e $pattern ]]; then
            echo "$exclude_file: stale entry: $line" >&2
            stale=1
        fi
        # Prune literal patterns in find, so e.g. node_modules is never walked.
        if [[ $anchored == true ]]; then
            match=(-path "./$pattern")
        else
            match=(-name "$pattern")
        fi
        if [[ $only_dirs == true ]]; then
            prune+=(-o \( -type d "${match[@]}" \))
        else
            prune+=(-o "${match[@]}")
        fi
    fi
done <"$exclude_file"
((stale == 0)) || exit 1

# True when a pattern matches the path or one of its parent directories.
excluded() {
    local path=$1 k prefix rest
    ((${#regexes[@]})) || return 1
    for k in "${!regexes[@]}"; do
        if [[ ${dir_only[k]} == false && $path =~ ${regexes[k]} ]]; then
            return 0
        fi
        prefix=""
        rest=$path
        while [[ $rest == */* ]]; do
            prefix+=${rest%%/*}
            rest=${rest#*/}
            [[ $prefix =~ ${regexes[k]} ]] && return 0
            prefix+=/
        done
    done
    return 1
}

# Resolves `.` and `..` in an existing path, so exclusions match any spelling.
normalize() {
    if [[ -d $1 ]]; then
        (CDPATH='' cd -- "$1" && pwd)
    else
        printf '%s/%s\n' "$(CDPATH='' cd -- "$(dirname -- "$1")" && pwd)" "$(basename -- "$1")"
    fi
}

# Make arguments repo-relative ("./x").
args=()
missing=0
for f in "$@"; do
    [[ $f == /* ]] || f="$caller_dir/$f"
    if [[ ! -e $f ]]; then
        echo "shell-files: no such file or directory: ${f#"$caller_dir"/}" >&2
        missing=1
        continue
    fi
    f=$(normalize "$f")
    case $f in
        "$repo_root") f=. ;;
        "$repo_root"/*) f="./${f#"$repo_root"/}" ;;
    esac
    args+=("$f")
done
((missing == 0)) || exit 1
(($# == 0)) && args=(.)
((${#args[@]})) || exit 0

roots=()
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    dirs=()
    for f in "${args[@]}"; do
        if [[ -d $f ]]; then dirs+=("$f"); else roots+=("$f"); fi
    done
    if ((${#dirs[@]})); then
        while IFS= read -r -d '' f; do
            if [[ $f == *.sh && -f $f ]]; then roots+=("./$f"); fi
        done < <(git ls-files -z --cached --others --exclude-standard -- "${dirs[@]}")
    fi
    ((${#roots[@]})) || exit 0
else
    roots=("${args[@]}")
fi

find "${roots[@]}" \( "${prune[@]}" \) -prune -o -type f -name '*.sh' -print \
    | sed 's|^\./||' | sort -u \
    | while IFS= read -r f; do
        excluded "$f" || printf '%s\n' "$f"
    done
