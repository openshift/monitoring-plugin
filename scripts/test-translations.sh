#!/usr/bin/env bash

set -euo pipefail

CDPATH='' cd "$(dirname "$0")/../web"
npm run i18n
[ -z "$(git status --porcelain=1)" ]
