#!/usr/bin/env bash

set -euo pipefail

# shellcheck disable=SC1091
source ./i18n-scripts/languages.sh

for f in locales/en/*; do
    for i in "${LANGUAGES[@]}"; do
        npm run i18n:to-po -- -f "$(basename "$f" .json)" -l "$i"
    done
done
