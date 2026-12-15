#!/usr/bin/env bash
set -euo pipefail

existing_coo_namespace=$(kubectl get namespace openshift-cluster-observability-operator --ignore-not-found -o name)
if [[ -z "$existing_coo_namespace" ]]; then
    kubectl create namespace openshift-cluster-observability-operator
fi

echo "Scaling up observability-operator..."
kubectl scale --replicas=1 -n openshift-cluster-observability-operator deployment/observability-operator
