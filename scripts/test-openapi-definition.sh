#!/usr/bin/env bash

set -euo pipefail

make generate-openapi
[ -z "$(git status --porcelain=1)" ]
