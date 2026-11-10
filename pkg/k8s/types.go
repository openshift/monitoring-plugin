package k8s

import (
	"context"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/prometheus/model/relabel"
	"k8s.io/apimachinery/pkg/types"
)

// ClientOptions holds configuration options for creating a Kubernetes client
type ClientOptions struct {
	// KubeconfigPath specifies the path to the kubeconfig file for remote connections
	// If empty, will try default locations or in-cluster config
	KubeconfigPath string
}

// Client defines the contract for Kubernetes client operations
type Client interface {
	// TestConnection tests the connection to the Kubernetes cluster
	TestConnection(ctx context.Context) error

	// AlertingHealth returns alerting route and stack health details
	AlertingHealth(ctx context.Context) (AlertingHealth, error)

	// PrometheusAlerts retrieves active Prometheus alerts
	PrometheusAlerts() PrometheusAlertsInterface

	// PrometheusRules returns the PrometheusRule interface
	PrometheusRules() PrometheusRuleInterface

	// AlertRelabelConfigs returns the AlertRelabelConfig interface
	AlertRelabelConfigs() AlertRelabelConfigInterface

	// AlertingRules returns the AlertingRule interface
	AlertingRules() AlertingRuleInterface

	// RelabeledRules returns the RelabeledRules interface
	RelabeledRules() RelabeledRulesInterface

	// Namespace returns the Namespace interface
	Namespace() NamespaceInterface
}

// PrometheusAlertsInterface defines operations for managing PrometheusAlerts
type PrometheusAlertsInterface interface {
	// FetchAlerts retrieves Prometheus alerts with optional state filtering.
	// Non-fatal endpoint failures are returned as warnings rather than errors.
	FetchAlerts(ctx context.Context, req GetAlertsRequest) ([]PrometheusAlert, []string, error)
	// FetchRules retrieves Prometheus alerting rules and active alerts.
	// Non-fatal endpoint failures are returned as warnings rather than errors.
	FetchRules(ctx context.Context, req GetRulesRequest) ([]PrometheusRuleGroup, []string, error)
}

// PrometheusRuleInterface defines operations for managing PrometheusRules
type PrometheusRuleInterface interface {
	// List lists all PrometheusRules from the informer cache
	List() ([]monitoringv1.PrometheusRule, error)

	// Get retrieves a PrometheusRule by namespace and name
	Get(ctx context.Context, namespace string, name string) (*monitoringv1.PrometheusRule, bool, error)

	// Update updates an existing PrometheusRule
	Update(ctx context.Context, pr monitoringv1.PrometheusRule) error

	// Delete deletes a PrometheusRule by namespace and name
	Delete(ctx context.Context, namespace string, name string) error

	// AddRule adds a new rule to the specified PrometheusRule
	AddRule(ctx context.Context, namespacedName types.NamespacedName, groupName string, rule monitoringv1.Rule) error
}

// AlertRelabelConfigInterface defines operations for managing AlertRelabelConfigs
type AlertRelabelConfigInterface interface {
	// List lists all AlertRelabelConfigs in the cluster
	List(ctx context.Context, namespace string) ([]osmv1.AlertRelabelConfig, error)

	// Get retrieves an AlertRelabelConfig by namespace and name
	Get(ctx context.Context, namespace string, name string) (*osmv1.AlertRelabelConfig, bool, error)

	// Create creates a new AlertRelabelConfig
	Create(ctx context.Context, arc osmv1.AlertRelabelConfig) (*osmv1.AlertRelabelConfig, error)

	// Update updates an existing AlertRelabelConfig
	Update(ctx context.Context, arc osmv1.AlertRelabelConfig) error

	// Delete deletes only the supplied UID and resource version of an AlertRelabelConfig.
	Delete(ctx context.Context, arc osmv1.AlertRelabelConfig) error
}

// AlertingRuleInterface defines operations for managing AlertingRules
// in the cluster monitoring namespace
type AlertingRuleInterface interface {
	// List lists all AlertingRules in the cluster
	List(ctx context.Context) ([]osmv1.AlertingRule, error)

	// Get retrieves an AlertingRule by name
	Get(ctx context.Context, name string) (*osmv1.AlertingRule, bool, error)

	// Create creates a new AlertingRule
	Create(ctx context.Context, ar osmv1.AlertingRule) (*osmv1.AlertingRule, error)

	// Update updates an existing AlertingRule
	Update(ctx context.Context, ar osmv1.AlertingRule) error

	// Delete deletes an AlertingRule by name
	Delete(ctx context.Context, name string) error
}

// CachedRule pairs the relabeled rule with its effective group and rule labels
// before relabeling, so lossy relabel actions cannot erase its identity.
type CachedRule struct {
	monitoringv1.Rule
	OriginalLabels map[string]string
	UserWorkload   bool
	// Origins records every PrometheusRule copy that computes to this entry,
	// ordered by namespace, name and group. The embedded Rule, OriginalLabels
	// and UserWorkload describe the first origin; each origin carries its own
	// effective (group-merged) labels and the CR and group it was collected from.
	Origins []RuleOrigin
	// AmbiguousClone marks entries whose same-ID copies carry different
	// effective (group-merged) labels. The content-based ID excludes group
	// defaults, so such copies share an ID while no longer being
	// interchangeable. The rules APIs therefore treat the entry as unmanaged
	// rather than attaching the writable ID.
	AmbiguousClone bool
	// PrometheusRuleFiles are the rule-file names the prometheus-operator
	// generates for the PrometheusRules this rule was collected from
	// ("<namespace>-<name>-<uid>.yaml" each). Prometheus reports them as the
	// served groups' files, tying cached rules to their source CRs. The same
	// rule content defined in several PrometheusRules computes to one entry
	// that records every file.
	PrometheusRuleFiles []string
}

// RuleOrigin records one PrometheusRule copy that computes to a cached rule
// entry: the CR it was collected from, the group it was defined in, and the
// effective (group-merged) labels that copy carries.
type RuleOrigin struct {
	PrometheusRuleNamespace string
	PrometheusRuleName      string
	GroupName               string
	EffectiveLabels         map[string]string
}

// RelabeledRulesInterface defines operations for managing relabeled rules
type RelabeledRulesInterface interface {
	// List retrieves the relabeled rules retained by the alert relabel
	// configs; dropped rules are excluded.
	List(ctx context.Context) []monitoringv1.Rule

	// Snapshot returns all rules (including dropped rules) and the configs
	// used to build them in the same sync.
	Snapshot(ctx context.Context) ([]CachedRule, []*relabel.Config)

	// Get retrieves the relabeled rule for a given id
	Get(ctx context.Context, id string) (monitoringv1.Rule, bool)

	// GetEntry retrieves the cached rule entry for a given id, including
	// its per-origin provenance. The rules API uses it to refuse writes to
	// entries whose same-ID copies are not interchangeable.
	GetEntry(ctx context.Context, id string) (CachedRule, bool)

	// Config returns the list of alert relabel configs
	Config() []*relabel.Config
}

// RouteStatus describes the availability state of a monitoring route.
type RouteStatus string

const (
	RouteNotFound    RouteStatus = "notFound"
	RouteUnreachable RouteStatus = "unreachable"
	RouteReachable   RouteStatus = "reachable"
)

// AlertingRouteHealth describes route availability and reachability.
type AlertingRouteHealth struct {
	Name              string      `json:"name"`
	Namespace         string      `json:"namespace"`
	Status            RouteStatus `json:"status"`
	FallbackReachable bool        `json:"fallbackReachable,omitempty"`
	Error             string      `json:"error,omitempty"`
}

// AlertingStackHealth describes alerting health for a monitoring stack.
type AlertingStackHealth struct {
	Prometheus   AlertingRouteHealth `json:"prometheus"`
	Alertmanager AlertingRouteHealth `json:"alertmanager"`
}

// AlertingHealth provides alerting health details for platform and user workload stacks.
type AlertingHealth struct {
	Platform            *AlertingStackHealth `json:"platform"`
	UserWorkloadEnabled bool                 `json:"userWorkloadEnabled"`
	UserWorkload        *AlertingStackHealth `json:"userWorkload"`
}

// NamespaceInterface defines operations for Namespaces
type NamespaceInterface interface {
	// IsClusterMonitoringNamespace checks if a namespace has the openshift.io/cluster-monitoring=true label
	IsClusterMonitoringNamespace(name string) bool
}
