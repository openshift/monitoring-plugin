#!/usr/bin/env bash

set -euo pipefail

PLUGIN_NAME="monitoring-plugin"

while getopts v:s: flag; do
    case "${flag}" in
        v) VERSION=${OPTARG} ;;
        s) SPRINT=${OPTARG} ;;
        *)
            echo "usage: $0 [-v] [-s]" >&2
            exit 1
            ;;
    esac
done

if [[ -z "${VERSION:-}" || -z "${SPRINT:-}" ]]; then
    echo "Error: -v <version> and -s <sprint> are required." >&2
    echo "usage: $0 -v <version> -s <sprint>" >&2
    exit 1
fi

if [[ ! "$VERSION" =~ ^[0-9]+(\.[0-9]+)+$ ]]; then
    echo "Error: -v <version> must look like '4.21' (got: '$VERSION')." >&2
    exit 1
fi

if [[ ! "$SPRINT" =~ ^[0-9]+$ ]]; then
    echo "Error: -s <sprint> must be a plain number (got: '$SPRINT')." >&2
    exit 1
fi

# Validated before PO generation, matching localization.sh's --live prerequisite check.
if [[ -z "${MEMSOURCE_TOKEN:-}" ]] && { [[ -z "${MEMSOURCE_USERNAME:-}" ]] || [[ -z "${MEMSOURCE_PASSWORD:-}" ]]; }; then
    echo "Error: memsource-upload.sh requires Memsource credentials: set MEMSOURCE_TOKEN, or both" >&2
    echo "MEMSOURCE_USERNAME and MEMSOURCE_PASSWORD (see README.md)." >&2
    exit 1
fi

BRANCH=$(git branch --show-current)

if [[ -z "$BRANCH" ]]; then
    echo "Error: could not determine the current git branch (detached HEAD?)." >&2
    echo "Check out a branch before running this script." >&2
    exit 1
fi

PROJECT_NAME="[OCP $VERSION] UI Localization $PLUGIN_NAME - Sprint $SPRINT/Branch $BRANCH"

# Must not already exist, including as a broken symlink: this run owns and removes the
# whole directory, on both success and failure, once it creates it below.
if [[ -e po-files || -L po-files ]]; then
    echo "Error: po-files/ already exists. This script generates it and removes it when" >&2
    echo "it finishes (success or failure), so it must not exist beforehand. Remove or" >&2
    echo "move it, then run again." >&2
    exit 1
fi

# mkdir is atomic: this closes the race where a concurrent execution passes the check
# above first. Only register cleanup once this process is the one that actually won.
if ! mkdir po-files; then
    echo "Error: could not create po-files/ - it may have just been created by a" >&2
    echo "concurrent execution of this script. Not touching it; try again once that" >&2
    echo "other run has finished." >&2
    exit 1
fi
trap 'rm -rf po-files' EXIT

echo "Exporting PO files"
./i18n-scripts/export-pos.sh
echo "Exported all PO files"

echo "Validating PO files and creating Memsource project \"$PROJECT_NAME\""
PROJECT_INFO=$(node ./i18n-scripts/memsource-upload-project.js --po-dir po-files --name "$PROJECT_NAME")
PROJECT_UID=$(echo "$PROJECT_INFO" | jq -r '.uid // empty')
PROJECT_URL=$(echo "$PROJECT_INFO" | jq -r '.url // empty')

if [[ -z "$PROJECT_UID" || ! "$PROJECT_UID" =~ ^[A-Za-z0-9_-]+$ ]]; then
    echo "Error: Memsource upload reported success but returned an invalid project" >&2
    echo "uid: '${PROJECT_UID:-<missing>}'." >&2
    echo "Refusing to report success without a valid project link." >&2
    exit 1
fi

# The url must exactly correspond to the uid (not merely share its prefix) - a
# mismatch means the response can't be trusted enough to report as a real link.
EXPECTED_PROJECT_URL="https://cloud.memsource.com/web/project2/show/${PROJECT_UID}"
if [[ "$PROJECT_URL" != "$EXPECTED_PROJECT_URL" ]]; then
    echo "Error: Memsource upload reported success but the returned url does not" >&2
    echo "match the returned uid (uid: '$PROJECT_UID', url: '${PROJECT_URL:-<missing>}')." >&2
    echo "Refusing to report success without a valid project link." >&2
    exit 1
fi

echo "Uploaded PO files to Memsource: ${PROJECT_URL}"
