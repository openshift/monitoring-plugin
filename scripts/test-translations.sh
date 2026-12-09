#!/usr/bin/env bash

cd web && npm run i18n
[ -z "$(git status --porcelain=1)" ]
