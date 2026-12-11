package management

import (
	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

type platformLabelRoute int

const (
	platformLabelRouteAlertRelabelConfig platformLabelRoute = iota
	platformLabelRouteAlertingRule
)

// resolvePlatformLabelRoute mirrors UpdatePlatformAlertRule label routing.
// Rules without an AlertingRule label (built-in platform rules such as
// Watchdog) are never backed by an AlertingRule, so they always route
// through the AlertRelabelConfig; routing them to the default AlertingRule
// would 404.
func resolvePlatformLabelRoute(relabeled monitoringv1.Rule, ar *osmv1.AlertingRule, arFound bool) platformLabelRoute {
	if relabeled.Labels[managementlabels.AlertingRuleLabelName] == "" {
		return platformLabelRouteAlertRelabelConfig
	}
	if arFound && ar != nil {
		_, operatorManaged := k8s.IsExternallyManagedObject(ar)
		if operatorManaged {
			return platformLabelRouteAlertRelabelConfig
		}
		return platformLabelRouteAlertingRule
	}
	return platformLabelRouteAlertRelabelConfig
}
