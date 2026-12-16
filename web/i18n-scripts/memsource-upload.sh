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

BRANCH=$(git branch --show-current)

if [[ -z "$BRANCH" ]]; then
    echo "Error: could not determine the current git branch (detached HEAD?)." >&2
    echo "Check out a branch before running this script." >&2
    exit 1
fi

PROJECT_NAME="[OCP $VERSION] UI Localization $PLUGIN_NAME - Sprint $SPRINT/Branch $BRANCH"

# This script deletes po-files/ on successful completion - refuse to run if it already
# exists, rather than risk exporting into (and later deleting) a directory that isn't
# this run's own output.
if [[ -e po-files ]]; then
    echo "Error: po-files/ already exists. This script generates it and removes it when" >&2
    echo "done, so it must not exist beforehand. Remove or move it, then run again." >&2
    exit 1
fi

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
    echo "Refusing to report success or remove po-files/ without a valid project link." >&2
    exit 1
fi

# The url must exactly correspond to the uid (not merely share its prefix) - a
# mismatch means the response can't be trusted enough to report as a real link.
EXPECTED_PROJECT_URL="https://cloud.memsource.com/web/project2/show/${PROJECT_UID}"
if [[ "$PROJECT_URL" != "$EXPECTED_PROJECT_URL" ]]; then
    echo "Error: Memsource upload reported success but the returned url does not" >&2
    echo "match the returned uid (uid: '$PROJECT_UID', url: '${PROJECT_URL:-<missing>}')." >&2
    echo "Refusing to report success or remove po-files/ without a valid project link." >&2
    exit 1
fi

echo "Uploaded PO files to Memsource: ${PROJECT_URL}"

# Clean up PO file directory
rm -rf po-files
