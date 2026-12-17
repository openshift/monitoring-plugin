#!/usr/bin/env bash

set -exuo pipefail

# shellcheck source=web/i18n-scripts/languages.sh
source ./i18n-scripts/languages.sh

while getopts p: flag; do
    case "${flag}" in
        p) PROJECT_ID=${OPTARG} ;;
        *)
            echo "usage: $0 [-p]" >&2
            exit 1
            ;;
    esac
done

echo "Checking if git workspace is clean"
GIT_STATUS="$(git status --short --untracked-files -- locales)"
if [ -n "$GIT_STATUS" ]; then
    echo "There are uncommitted files in locales folders. Remove or commit the files, then run this script again."
    git diff
    exit 1
fi

echo "Downloading PO files from Project ID \"$PROJECT_ID\""

DOWNLOAD_PATH="$(mktemp -d "${TMPDIR:-/tmp}/memsource-download.XXXXXX")" || {
    echo "Failed to create temp folder"
    exit 1
}
trap 'rm -rf "$DOWNLOAD_PATH"' EXIT

# `raw=$(...)` surfaces a `memsource job list` failure via its real exit status, unlike a pipe or process substitution.
fetch_job_page() {
    local target_lang=$1 page_number=$2 raw
    raw="$(memsource job list --project-id "$PROJECT_ID" --target-lang "$target_lang" -f value --page-number "$page_number" -c uid)" || {
        echo "Failed to list Memsource jobs for language \"$target_lang\" (page $page_number)." >&2
        exit 1
    }
    CURRENT_PAGE=()
    while IFS= read -r uid || [ -n "$uid" ]; do
        [ -n "$uid" ] && CURRENT_PAGE+=("$uid")
    done <<<"$raw"
    # <<< always appends a newline, so an empty page's last line check can be falsy; set -e
    # would otherwise treat that as this function's own failure.
    return 0
}

# Memsource job listing is limited to 50 jobs per page
# We need to pull all the files down by page and stop when we reach a page with no data
for i in "${LANGUAGES[@]}"; do
    COUNTER=0
    fetch_job_page "$i" "$COUNTER"
    until [ "${#CURRENT_PAGE[@]}" -eq 0 ]; do
        ((COUNTER++))
        echo Downloading page "$COUNTER"
        memsource job download --project-id "$PROJECT_ID" --output-dir "$DOWNLOAD_PATH/$i" --job-id "${CURRENT_PAGE[@]}"
        fetch_job_page "$i" "$COUNTER"
    done
done

echo Importing downloaded PO files
for i in "${LANGUAGES[@]}"; do
    # We don't treat zh-cn as a dialect in i18next right now, so we need to alter it to zh
    if [ "$i" == 'zh-cn' ]; then
        npm run po-to-i18n -- -d "$DOWNLOAD_PATH/$i" -l 'zh'
    else
        npm run po-to-i18n -- -d "$DOWNLOAD_PATH/$i" -l "$i"
    fi
done

echo Creating commit
git add locales
git commit -m "chore(i18n): update translations

Adding latest translations from Memsource project https://cloud.memsource.com/web/project2/show/$PROJECT_ID"
