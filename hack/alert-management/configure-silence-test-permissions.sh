#!/usr/bin/env bash
set -euo pipefail

# Give the following permissions (existing grants are not removed):
#       ns view              alerts / alert rules             silences
# user1 ns2, ns3             none                             none
# user2 ns2, ns3             ns2 (read-only)                  ns2 (read-only)
# user3 ns1, ns2, ns3, ns4   ns2 (edit), ns3 (read-only)      ns2 (edit), ns3 (read-only)
# user4 ns1, ns2, ns3, ns4   ns1, ns2, ns3 (edit)             ns1, ns2, ns3 (edit)
# user5 ns2, ns3             cluster-wide (read-only)         none

if [[ $# -ne 0 ]]; then
    echo "Usage: $0" >&2
    exit 1
fi

ns1=openshift-monitoring
ns2=openshift-cluster-observability-operator
ns3=default
ns4=kube-system

printf 'Using context: %s\n' "$(oc config current-context)"

existing_coo_namespace=$(oc get namespace "$ns2" --ignore-not-found -o name)
if [[ -z "$existing_coo_namespace" ]]; then
    oc create namespace "$ns2"
fi

grant() {
    local user=$1 role=$2 namespace
    shift 2
    for namespace in "$@"; do
        oc adm policy add-role-to-user "$role" "$user" --namespace="$namespace" \
            --rolebinding-name="silence-test-${role}-${user}"
    done
}

# monitoring-rules-view/edit grant namespace-scoped alerts/rules and silences
# together. User5 instead gets Prometheus/Thanos API access below, without
# granting prometheusrules or alertmanagers/api access.
grant user1 view "$ns2" "$ns3"
grant user2 view "$ns2" "$ns3"
grant user2 monitoring-rules-view "$ns2"
grant user3 view "$ns1" "$ns2" "$ns3" "$ns4"
grant user3 monitoring-rules-edit "$ns2"
grant user3 monitoring-rules-view "$ns3"
grant user4 view "$ns1" "$ns2" "$ns3" "$ns4"
grant user4 monitoring-rules-edit "$ns1" "$ns2" "$ns3"
grant user5 view "$ns2" "$ns3"
grant user5 cluster-monitoring-view "$ns1"
