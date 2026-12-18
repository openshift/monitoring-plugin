#!/usr/bin/env bash
set -euo pipefail

for command in oc kubectl jq htpasswd curl; do
    if ! command -v "$command" >/dev/null; then
        echo "Required command not found: $command" >&2
        exit 1
    fi
done

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

# The ConsolePlugin's static backend proxy only supports GET requests.
# Add the authenticated backend alias for alert-management API writes.
proxy_patch=$(oc get consoleplugin.console.openshift.io monitoring-plugin -o json | jq -c '
    if any(.spec.proxy[]?; .alias == "backend") then
        empty
    else
        {
            metadata: {resourceVersion: .metadata.resourceVersion},
            spec: {proxy: ((.spec.proxy // []) + [{
                alias: "backend",
                authorization: "UserToken",
                endpoint: {
                    type: "Service",
                    service: {
                        name: "monitoring-plugin",
                        namespace: "openshift-monitoring",
                        port: 9443
                    }
                }
            }])}
        }
    end
')

if [[ -n "$proxy_patch" ]]; then
    oc patch consoleplugin.console.openshift.io monitoring-plugin --type=merge --patch "$proxy_patch"
fi

"$script_dir/alert-management/enable-alert-management-api-rbac.sh"
"$script_dir/alert-management/replace-htpasswd-test-user.sh"
"$script_dir/alert-management/configure-silence-test-permissions.sh"
"$script_dir/alert-management/create-silence-test-data.sh"
