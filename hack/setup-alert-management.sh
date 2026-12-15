#!/usr/bin/env bash
set -euo pipefail

for command in oc kubectl jq htpasswd curl; do
    if ! command -v "$command" >/dev/null; then
        echo "Required command not found: $command" >&2
        exit 1
    fi
done

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

"$script_dir/alert-management/enable-alert-management-api-rbac.sh"
"$script_dir/alert-management/replace-htpasswd-test-user.sh"
"$script_dir/alert-management/configure-silence-test-permissions.sh"
"$script_dir/alert-management/create-silence-test-data.sh"
