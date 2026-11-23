package k8s

const (
	ClusterMonitoringNamespace      = "openshift-monitoring"
	UserWorkloadMonitoringNamespace = "openshift-user-workload-monitoring"
	PluginServiceAccountName        = "monitoring-plugin"

	PlatformRouteName                 = "prometheus-k8s"
	PlatformAlertmanagerRouteName     = "alertmanager-main"
	UserWorkloadRouteName             = "prometheus-user-workload"
	UserWorkloadAlertmanagerRouteName = "alertmanager-user-workload"
	// Prometheus API paths are absolute: routes served under a path prefix
	// (e.g. spec.path: /api) pass them through unchanged, see buildRouteURL.
	PrometheusAlertsPath              = "/api/v1/alerts"
	PrometheusRulesPath               = "/api/v1/rules"
	PrometheusConfigPath              = "/api/v1/status/config"
	AlertmanagerAlertsPath            = "/api/v2/alerts"
	UserWorkloadAlertmanagerPort      = 9095
	UserWorkloadPrometheusServiceName = "prometheus-user-workload-web"
	UserWorkloadPrometheusPort        = 9090

	ThanosQuerierServiceName             = "thanos-querier"
	DefaultThanosQuerierTenancyRulesPort = 9093
	ThanosQuerierTenancyAlertsPath       = "/api/v1/alerts"
	ThanosQuerierTenancyRulesPath        = "/api/v1/rules"
	ServiceCAPath                        = "/var/run/secrets/kubernetes.io/serviceaccount/service-ca.crt"

	AlertSourceLabel    = "openshift_io_alert_source"
	AlertSourcePlatform = "platform"
	AlertSourceUser     = "user"
	AlertBackendLabel   = "openshift_io_alert_backend"
	AlertBackendAM      = "alertmanager"
	AlertBackendProm    = "prometheus"
	AlertBackendThanos  = "thanos"
)
