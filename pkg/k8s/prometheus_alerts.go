package k8s

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	routev1 "github.com/openshift/api/route/v1"
	routeclient "github.com/openshift/client-go/route/clientset/versioned"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/sirupsen/logrus"
	"golang.org/x/sync/singleflight"
	"gopkg.in/yaml.v2"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	corev1client "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/rest"
)

var prometheusLog = logrus.WithField("module", "k8s-prometheus")

const (
	namespaceCacheTTL     = 30 * time.Second
	serviceHealthTimeout  = 5 * time.Second
	serviceRequestTimeout = 10 * time.Second
	// serviceCACacheTTL is how long an out-of-cluster tenancy client
	// reuses the service CA from openshift-config-managed. The cache
	// skips a ConfigMap read on every request, and the bound is short
	// so a rotated CA is picked up without restarting the plugin.
	serviceCACacheTTL      = time.Minute
	maxTenancyProbeTargets = 3
	// Cache parsed delivery settings to avoid a config request on every alerts
	// poll, while observing relabel changes within one refresh interval.
	alertDeliveryConfigTTL     = 30 * time.Second
	alertDeliveryConfigTimeout = time.Second

	// serviceCAFileEnv points at the test cluster service CA when the
	// plugin runs outside that cluster (e2e-management-api). The default
	// in-cluster path is optional; an explicit path must be readable.
	serviceCAFileEnv = "MONITORING_PLUGIN_SERVICE_CA_FILE"
)

type namespaceCache struct {
	mu        sync.Mutex
	expiresAt time.Time
	ttl       time.Duration
	value     []string
}

func newNamespaceCache(ttl time.Duration) *namespaceCache {
	return &namespaceCache{ttl: ttl}
}

func (c *namespaceCache) get() ([]string, bool) {
	if c == nil {
		return nil, false
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	if c.expiresAt.IsZero() || time.Now().After(c.expiresAt) {
		return nil, false
	}
	return copyStringSlice(c.value), true
}

func (c *namespaceCache) set(namespaces []string) {
	if c == nil {
		return
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	c.value = copyStringSlice(namespaces)
	c.expiresAt = time.Now().Add(c.ttl)
}

type prometheusAlerts struct {
	routeClient            routeclient.Interface
	coreClient             corev1client.CoreV1Interface
	config                 *rest.Config
	ruleManager            PrometheusRuleInterface
	nsCache                *namespaceCache
	tunnel                 thanosPortForward
	serviceCAMu            sync.Mutex
	serviceCAWarn          sync.Once
	serviceCAPEM           []byte
	serviceCAExpiresAt     time.Time
	deliveryConfigMu       sync.Mutex
	deliveryConfigs        map[string]alertDeliveryConfigCacheEntry
	deliveryConfigFetchSeq uint64
	deliveryConfigCalls    singleflight.Group
}

// AlertFetchStatus reports source availability to the internal metric collector.
// Warnings remain available to API callers without changing their response format.
type AlertFetchStatus struct {
	PlatformUnavailable     bool
	UserUnavailable         bool
	PlatformDropsIncomplete bool
}

// GetAlertsRequest holds parameters for filtering alerts
type GetAlertsRequest struct {
	// FetchStatus, when supplied, receives source availability for this fetch.
	FetchStatus *AlertFetchStatus `json:"-"`
	// IncludeDropped retains relabel-rejected instances for internal metrics.
	// It is not exposed as an alerts API parameter.
	IncludeDropped bool `json:"-"`
	// DroppedAlertRelabelConfigs is the platform ARC snapshot used to
	// evaluate live instances for both the API and metrics.
	DroppedAlertRelabelConfigs []*relabel.Config `json:"-"`
	// AllowPartialResults soft-fails an unavailable platform backend so
	// internal callers can still refresh the remaining sources. The alerts
	// API keeps failing the whole request instead.
	AllowPartialResults bool `json:"-"`
	// FetchSources limits the fetch to the listed sources (platform or
	// user workload). Empty fetches every source.
	FetchSources []string `json:"-"`
	// Labels filters alerts by labels
	Labels map[string]string
	// State filters alerts by state: "firing", "pending", "silenced", or "" for all states
	State string
}

type PrometheusAlert struct {
	// Preserve upstream labels for delivery simulation before adding plugin metadata.
	originalLabels map[string]string
	// deliveryExternalLabels are Prometheus external labels captured at fetch
	// time. Prometheus adds them before alert relabeling, so drop decisions
	// and the final ARC evaluation must include them.
	deliveryExternalLabels map[string]string
	// Dropped records ARC rejection for internal metrics without changing State.
	Dropped bool `json:"-"`
	// FetchSource records the source the alert was fetched from. Enrichment
	// can relabel the source label to a different source than the one that
	// fetched the alert, so the metrics collector uses this field for
	// per-source availability, snapshots, and retention.
	FetchSource string `json:"-"`

	Labels      map[string]string `json:"labels"`
	Annotations map[string]string `json:"annotations"`
	State       string            `json:"state"`
	ActiveAt    time.Time         `json:"activeAt"`
	Value       string            `json:"value"`

	AlertRuleId    string `json:"alertRuleId,omitempty"`
	AlertComponent string `json:"alertComponent,omitempty"`
	AlertLayer     string `json:"alertLayer,omitempty"`
}

// upstreamLabels returns the labels before plugin metadata was injected.
// Hand-built alerts without a captured upstream map can only distinguish the
// reserved metadata by name.
func (alert *PrometheusAlert) upstreamLabels() map[string]string {
	if alert.originalLabels != nil {
		return alert.originalLabels
	}
	upstream := maps.Clone(alert.Labels)
	delete(upstream, AlertSourceLabel)
	delete(upstream, AlertBackendLabel)
	return upstream
}

// UpstreamLabels returns a copy of the labels the upstream sources
// reported, before the plugin injected its source and backend metadata.
func (alert *PrometheusAlert) UpstreamLabels() map[string]string {
	return maps.Clone(alert.upstreamLabels())
}

// deliveryLabelBuilder builds the label set Prometheus relabeling evaluates:
// upstream labels plus captured external labels, which Prometheus adds before
// alert relabeling. Capturing them at fetch time keeps the drop decision in
// mergePlatformAlerts and the final ARC evaluation in
// ApplyRelabelConfigs on the same input.
func (alert *PrometheusAlert) deliveryLabelBuilder() *labels.Builder {
	builder := labels.NewBuilder(labels.FromMap(alert.upstreamLabels()))
	for name, value := range alert.deliveryExternalLabels {
		if builder.Get(name) == "" {
			builder.Set(name, value)
		}
	}
	return builder
}

// ApplyRelabelConfigs returns a copy of the alert with Prometheus's alert
// relabeling rules applied to its upstream labels plus the external labels
// captured at fetch time, and reports whether the alert survives relabeling,
// i.e. whether Prometheus would deliver it to Alertmanager. The plugin's
// source and backend metadata labels are restored on the returned copy. The
// receiver is left unchanged. Alertmanager records are already delivered:
// their labels may no longer contain the input a keep or drop rule tested.
func (alert *PrometheusAlert) ApplyRelabelConfigs(configs ...*relabel.Config) (*PrometheusAlert, bool) {
	builder := alert.deliveryLabelBuilder()
	keep := alert.Labels[AlertBackendLabel] == AlertBackendAM || relabel.ProcessBuilder(builder, configs...)
	for _, name := range []string{AlertSourceLabel, AlertBackendLabel} {
		if value, exists := alert.Labels[name]; exists {
			builder.Set(name, value)
		}
	}
	enriched := *alert
	enriched.Labels = builder.Labels().Map()
	enriched.Annotations = maps.Clone(alert.Annotations)
	enriched.originalLabels = maps.Clone(alert.originalLabels)
	return &enriched, keep
}

type prometheusAlertsData struct {
	Alerts []PrometheusAlert `json:"alerts"`
}

type prometheusAlertsResponse struct {
	Status string               `json:"status"`
	Data   prometheusAlertsData `json:"data"`
}

type prometheusRuleGroupResponse struct {
	PrometheusRuleGroup
	Rules []json.RawMessage `json:"rules"`
}

type prometheusRulesData struct {
	Groups []prometheusRuleGroupResponse `json:"groups"`
}

type prometheusRulesResponse struct {
	Status string              `json:"status"`
	Data   prometheusRulesData `json:"data"`
}

type alertmanagerAlertStatus struct {
	State string `json:"state"`
}

type alertmanagerAlert struct {
	Labels       map[string]string       `json:"labels"`
	Annotations  map[string]string       `json:"annotations"`
	StartsAt     time.Time               `json:"startsAt"`
	EndsAt       time.Time               `json:"endsAt"`
	GeneratorURL string                  `json:"generatorURL"`
	Status       alertmanagerAlertStatus `json:"status"`
}

func newPrometheusAlerts(routeClient routeclient.Interface, coreClient corev1client.CoreV1Interface, config *rest.Config, ruleManager PrometheusRuleInterface) *prometheusAlerts {
	return &prometheusAlerts{
		routeClient: routeClient,
		coreClient:  coreClient,
		config:      config,
		ruleManager: ruleManager,
		nsCache:     newNamespaceCache(namespaceCacheTTL),
	}
}

// wantsSource reports whether the request fetches the given source. An
// empty FetchSources fetches every source.
func (req *GetAlertsRequest) wantsSource(source string) bool {
	if len(req.FetchSources) == 0 {
		return true
	}
	for _, wanted := range req.FetchSources {
		if wanted == source {
			return true
		}
	}
	return false
}

func (pa *prometheusAlerts) FetchAlerts(ctx context.Context, req GetAlertsRequest) ([]PrometheusAlert, []string, error) {
	var warnings []string
	if req.FetchStatus == nil {
		req.FetchStatus = &AlertFetchStatus{}
	}
	*req.FetchStatus = AlertFetchStatus{}

	var platformAlerts []PrometheusAlert
	if req.wantsSource(AlertSourcePlatform) {
		var err error
		platformAlerts, err = pa.getAlertsForSource(ctx, ClusterMonitoringNamespace, PlatformRouteName, PlatformAlertmanagerRouteName, AlertSourcePlatform, req)
		if req.FetchStatus.PlatformDropsIncomplete {
			warnings = append(warnings, "platform alert delivery settings or live alerts unavailable; ARC evaluation is incomplete")
		}
		if err != nil {
			req.FetchStatus.PlatformUnavailable = true
			// Namespace-scoped callers (Thanos tenancy) often lack platform
			// Prometheus access, and partial-result callers prefer the remaining
			// sources over a hard failure. Soft-fail so their results are still
			// returned.
			if namespaceFromLabels(req.Labels) == "" && !req.AllowPartialResults {
				return nil, nil, err
			}
			warnings = append(warnings, fmt.Sprintf("failed to get platform alerts: %v", err))
		}
	}

	var userAlerts []PrometheusAlert
	if req.wantsSource(AlertSourceUser) {
		fetched, err := pa.getUserWorkloadAlerts(ctx, req)
		if err != nil {
			req.FetchStatus.UserUnavailable = true
			warnings = append(warnings, fmt.Sprintf("failed to get user workload alerts: %v", err))
		}
		userAlerts = fetched
	}

	mergedAlerts := append(platformAlerts, userAlerts...)

	out := make([]PrometheusAlert, 0, len(mergedAlerts))
	for _, a := range mergedAlerts {
		if !matchesAlertState(req.State, a.State) {
			continue
		}
		if !labelsMatch(&req, &a) {
			continue
		}
		out = append(out, a)
	}
	return out, warnings, nil
}

func (pa *prometheusAlerts) FetchRules(ctx context.Context, req GetRulesRequest) ([]PrometheusRuleGroup, []string, error) {
	namespaceScoped := namespaceFromLabels(req.Labels) != ""

	platformRules, platformErr := pa.getRulesViaProxy(ctx, ClusterMonitoringNamespace, PlatformRouteName, AlertSourcePlatform)
	// An RBAC-denied source has no rules visible to this caller.
	if isForbiddenResponse(platformErr) {
		platformErr = nil
	}
	userRules, userErr := pa.getUserWorkloadRules(ctx, req)
	if isForbiddenResponse(userErr) {
		userErr = nil
	}
	groups, warnings, err := mergeRuleFetchResults(platformRules, platformErr, userRules, userErr, namespaceScoped)
	if err != nil {
		return nil, nil, err
	}

	matchers, err := compileRuleLabelMatchers(req)
	if err != nil {
		return nil, nil, err
	}
	if len(matchers) == 0 {
		return groups, warnings, nil
	}

	return filterRuleGroupsByLabelMatchers(groups, matchers), warnings, nil
}

// mergeRuleFetchResults combines platform and user-workload rule groups.
// Both-source failures are fatal. Platform-only errors are fatal for
// cluster-wide requests and warnings for namespace-scoped requests.
// User-only errors are warnings.
func mergeRuleFetchResults(platform []PrometheusRuleGroup, platformErr error, user []PrometheusRuleGroup, userErr error, namespaceScoped bool) ([]PrometheusRuleGroup, []string, error) {
	if platformErr != nil && userErr != nil {
		return nil, nil, fmt.Errorf("platform: %w; user: %w", platformErr, userErr)
	}
	var warnings []string
	if platformErr != nil {
		if !namespaceScoped {
			return nil, nil, platformErr
		}
		warnings = append(warnings, fmt.Sprintf("failed to get platform rules: %v", platformErr))
	}
	if userErr != nil {
		warnings = append(warnings, fmt.Sprintf("failed to get user workload rules: %v", userErr))
	}
	return append(platform, user...), warnings, nil
}

func (pa *prometheusAlerts) alertingHealth(ctx context.Context) AlertingHealth {
	userPrometheus := pa.routeHealth(ctx, UserWorkloadMonitoringNamespace, UserWorkloadRouteName, PrometheusRulesPath)
	if userPrometheus.Status != RouteReachable {
		if ok := pa.thanosTenancyReachable(ctx, ThanosQuerierTenancyAlertsPath); ok {
			userPrometheus.FallbackReachable = true
		}
	}

	userAlertmanager := pa.routeHealth(ctx, UserWorkloadMonitoringNamespace, UserWorkloadAlertmanagerRouteName, AlertmanagerAlertsPath)
	if userAlertmanager.Status != RouteReachable {
		if ok := pa.serviceReachable(ctx, UserWorkloadMonitoringNamespace, UserWorkloadAlertmanagerRouteName, UserWorkloadAlertmanagerPort, AlertmanagerAlertsPath); ok {
			userAlertmanager.FallbackReachable = true
		}
	}

	platformStack := pa.stackHealth(ctx, ClusterMonitoringNamespace, PlatformRouteName, PlatformAlertmanagerRouteName)
	userWorkloadStack := AlertingStackHealth{
		Prometheus:   userPrometheus,
		Alertmanager: userAlertmanager,
	}

	return AlertingHealth{
		Platform:     &platformStack,
		UserWorkload: &userWorkloadStack,
	}
}

func (pa *prometheusAlerts) stackHealth(ctx context.Context, namespace string, promRouteName string, amRouteName string) AlertingStackHealth {
	return AlertingStackHealth{
		Prometheus:   pa.routeHealth(ctx, namespace, promRouteName, PrometheusRulesPath),
		Alertmanager: pa.routeHealth(ctx, namespace, amRouteName, AlertmanagerAlertsPath),
	}
}

func (pa *prometheusAlerts) routeHealth(ctx context.Context, namespace string, routeName string, path string) AlertingRouteHealth {
	health := AlertingRouteHealth{
		Name:      routeName,
		Namespace: namespace,
	}

	if pa.routeClient == nil {
		health.Status = RouteUnreachable
		health.Error = "route client is not configured"
		return health
	}

	route, err := pa.routeClient.RouteV1().Routes(namespace).Get(ctx, routeName, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsNotFound(err) {
			health.Status = RouteNotFound
			health.Error = err.Error()
			return health
		}
		health.Status = RouteUnreachable
		health.Error = err.Error()
		return health
	}

	url := buildRouteURL(route.Spec.Host, route.Spec.Path, path)
	client, err := pa.createHTTPClient()
	if err != nil {
		health.Status = RouteUnreachable
		health.Error = err.Error()
		return health
	}

	if _, err := pa.executeRequest(ctx, client, url); err != nil {
		health.Status = RouteUnreachable
		health.Error = err.Error()
		return health
	}

	health.Status = RouteReachable
	return health
}

// getAlertsForSource fetches alerts from both Alertmanager and Prometheus
// and merges the results. The fallback strategy is:
//   - Both succeed: AM (firing+silenced) + Prom pending, with AM timestamps
//     enriched from Prometheus activeAt. When dropConfigs is supplied, use
//     Prometheus's live instances for alerts rejected by those configs.
//   - AM only: AM alerts retain their timestamps. When dropConfigs is supplied,
//     delivered records cannot be matched to live instances, so they are all
//     kept and their ARC result stays undecided for this fetch.
//   - Prom only: all Prom alerts returned (AM was unreachable).
//   - Both fail: error propagated from Prometheus.
func (pa *prometheusAlerts) getAlertsForSource(ctx context.Context, namespace string, promRouteName string, amRouteName string, source string, req GetAlertsRequest) ([]PrometheusAlert, error) {
	amAlerts, amErr := pa.getAlertmanagerAlerts(ctx, namespace, amRouteName, source)
	promAlerts, promErr := pa.getAlertsViaProxy(ctx, namespace, promRouteName, source)
	// A caller denied by both backends has no visible alerts from this source.
	if isForbiddenResponse(amErr) && isForbiddenResponse(promErr) {
		// Keep the empty result for API callers, but report the denial to
		// the collector: it must not treat it as a successful empty
		// refresh and discard the source's previous snapshot.
		if req.FetchStatus != nil {
			switch source {
			case AlertSourcePlatform:
				req.FetchStatus.PlatformUnavailable = true
			case AlertSourceUser:
				req.FetchStatus.UserUnavailable = true
			}
		}
		return nil, nil
	}

	if amErr != nil && promErr != nil {
		return nil, fmt.Errorf("alertmanager: %w; prometheus: %w", amErr, promErr)
	}

	configs := req.DroppedAlertRelabelConfigs
	if promErr != nil {
		if len(configs) > 0 && req.FetchStatus != nil {
			req.FetchStatus.PlatformDropsIncomplete = true
		}
		return amAlerts, nil
	}
	config := pa.enrichActiveAtFromConfig(ctx, "route/"+namespace+"/"+promRouteName, amAlerts, promAlerts, len(configs) > 0, func(configCtx context.Context) ([]byte, error) {
		return pa.getPrometheusResponse(configCtx, namespace, promRouteName, PrometheusConfigPath)
	})
	if len(configs) > 0 {
		if config == nil && len(promAlerts) > 0 {
			if req.FetchStatus != nil {
				req.FetchStatus.PlatformDropsIncomplete = true
			}
			// Do not expose live alerts whose ARC result is unknown. Delivered
			// alerts can still be returned with a partial-results warning.
			if amErr != nil {
				return nil, fmt.Errorf("cannot evaluate live platform alerts without delivery settings: %w", amErr)
			}
			return amAlerts, nil
		}
		captureDeliveryExternalLabels(promAlerts, config)
	}
	if amErr != nil {
		return promAlerts, nil
	}
	if len(configs) > 0 && config != nil {
		return mergePlatformAlerts(amAlerts, promAlerts, configs, config.Alerting.RelabelConfigs, req.IncludeDropped), nil
	}
	return append(amAlerts, filterAlertsByState(promAlerts, "pending")...), nil
}

// captureDeliveryExternalLabels records Prometheus's external labels on live
// instances so drop decisions evaluate the delivered label set.
func captureDeliveryExternalLabels(promAlerts []PrometheusAlert, config *alertDeliveryConfig) {
	if config == nil {
		return
	}
	for i := range promAlerts {
		promAlerts[i].deliveryExternalLabels = config.Global.ExternalLabels
	}
}

// Match firing instances using Prometheus's delivery label transformations,
// but decide rejection using the current ARC policy on pre-delivery labels.
// Suppress an AM record only when a matching firing instance corroborates
// the drop. A rejected instance corroborates the identities it actually
// had: the labels it carried when the rejecting gate evaluated (delivery
// transformations after that gate never ran) and its current pre-delivery
// labels, which stay associated with the instance across configuration
// changes. A kept instance corroborates its current and delivered
// identities, so its own record is suppressed as redundant while live data
// replaces it.
func mergePlatformAlerts(amAlerts, promAlerts []PrometheusAlert, configs, deliveryConfigs []*relabel.Config, includeDropped bool) []PrometheusAlert {
	transforms := gateFreeConfigs(deliveryConfigs)
	survivors := make(map[string]bool, len(promAlerts))
	var live []PrometheusAlert
	for _, alert := range promAlerts {
		// On rejection, the builder keeps the labels the instance had at the
		// rejecting gate: the transformations before it were applied and the
		// rest never ran.
		builder := alert.deliveryLabelBuilder()
		keep := relabel.ProcessBuilder(builder, configs...)
		if alert.State == "firing" {
			current := alertFingerprint(alert.deliveryLabelBuilder().Labels().Map())
			if keep {
				replayed := alert.deliveryLabelBuilder()
				relabel.ProcessBuilder(replayed, transforms...)
				for _, key := range []string{current, alertFingerprint(replayed.Labels().Map())} {
					if key != "" {
						survivors[key] = true
					}
				}
			} else {
				for _, key := range []string{current, alertFingerprint(builder.Labels().Map())} {
					if key == "" {
						continue
					}
					if _, matched := survivors[key]; !matched {
						survivors[key] = false
					}
				}
			}
		}
		if alert.State == "pending" || (includeDropped && !keep) {
			live = append(live, alert)
		}
	}
	result := make([]PrometheusAlert, 0, len(amAlerts)+len(live))
	for _, alert := range amAlerts {
		if keep, matched := survivors[alertFingerprint(alert.upstreamLabels())]; !matched || keep {
			result = append(result, alert)
		}
	}
	return append(result, live...)
}

// gateFreeConfigs filters out relabeling actions that only decide whether an
// alert survives (keep, drop, keepequal, dropequal) and never modify labels.
// Replaying only the remaining actions on a live instance yields the label
// set its delivered record carries, whether or not the instance survived.
func gateFreeConfigs(configs []*relabel.Config) []*relabel.Config {
	filtered := make([]*relabel.Config, 0, len(configs))
	for _, config := range configs {
		switch config.Action {
		case relabel.Keep, relabel.Drop, relabel.KeepEqual, relabel.DropEqual:
		default:
			filtered = append(filtered, config)
		}
	}
	return filtered
}

func (pa *prometheusAlerts) getUserWorkloadAlerts(ctx context.Context, req GetAlertsRequest) ([]PrometheusAlert, error) {
	if shouldPreferUserAlertmanager(req.State) {
		alerts, err := pa.getUserWorkloadAlertsViaAlertmanager(ctx)
		if err == nil {
			return alerts, nil
		}
		prometheusLog.Warnf("failed to get user workload alerts via alertmanager: %v", err)
	}

	namespace := namespaceFromLabels(req.Labels)
	if namespace != "" {
		alerts, err := pa.getAlertsViaThanosTenancy(ctx, namespace, AlertSourceUser)
		if isForbiddenResponse(err) {
			return nil, nil
		}
		return alerts, err
	}

	userNamespaces := pa.userRuleNamespaces(ctx)
	if len(userNamespaces) > 0 {
		alerts, complete, err := pa.getAlertsViaThanosTenancyNamespaces(ctx, userNamespaces, AlertSourceUser)
		switch {
		case err != nil:
			prometheusLog.Warnf("failed to get user workload alerts via thanos tenancy namespaces: %v", err)
		case complete:
			return alerts, nil
		case len(alerts) > 0:
			// Some namespaces did not answer. Keep the visible alerts for
			// the response, but report the source as unavailable so the
			// collector retains its previous snapshot instead of publishing
			// a partial refresh.
			if req.FetchStatus != nil {
				req.FetchStatus.UserUnavailable = true
			}
			return alerts, nil
		}
		// No visible results at all (every namespace denied, or none
		// answered): fall back to the user routes below.
	}

	// The denied-workload fallback must share the caller's fetch status:
	// a caller denied both user backends keeps its previous snapshot
	// instead of discarding it as a successful empty refresh.
	return pa.getAlertsForSource(ctx, UserWorkloadMonitoringNamespace, UserWorkloadRouteName, UserWorkloadAlertmanagerRouteName, AlertSourceUser, GetAlertsRequest{FetchStatus: req.FetchStatus})
}

func shouldPreferUserAlertmanager(state string) bool {
	return state == "firing" || state == "silenced"
}

func (pa *prometheusAlerts) getUserWorkloadAlertsViaAlertmanager(ctx context.Context) ([]PrometheusAlert, error) {
	alerts, err := pa.getAlertmanagerAlerts(ctx, UserWorkloadMonitoringNamespace, UserWorkloadAlertmanagerRouteName, AlertSourceUser)
	if err != nil {
		alerts, err = pa.getAlertmanagerAlertsViaService(ctx, UserWorkloadMonitoringNamespace, UserWorkloadAlertmanagerRouteName, UserWorkloadAlertmanagerPort, AlertSourceUser)
		if err != nil {
			return nil, err
		}
	}

	promAlerts, err := pa.getAlertsViaProxy(ctx, UserWorkloadMonitoringNamespace, UserWorkloadRouteName, AlertSourceUser)
	configKey := "route/" + UserWorkloadMonitoringNamespace + "/" + UserWorkloadRouteName
	getConfig := func(configCtx context.Context) ([]byte, error) {
		return pa.getPrometheusResponse(configCtx, UserWorkloadMonitoringNamespace, UserWorkloadRouteName, PrometheusConfigPath)
	}
	if err != nil {
		promAlerts, err = pa.getPrometheusAlertsViaService(ctx, UserWorkloadMonitoringNamespace, UserWorkloadPrometheusServiceName, UserWorkloadPrometheusPort, AlertSourceUser)
		if err != nil {
			return alerts, nil
		}
		configKey = "service/" + UserWorkloadMonitoringNamespace + "/" + UserWorkloadPrometheusServiceName
		getConfig = func(configCtx context.Context) ([]byte, error) {
			return pa.getServiceResponse(configCtx, UserWorkloadMonitoringNamespace, UserWorkloadPrometheusServiceName, UserWorkloadPrometheusPort, PrometheusConfigPath)
		}
	}

	pa.enrichActiveAtFromConfig(ctx, configKey, alerts, promAlerts, false, getConfig)
	return append(alerts, filterAlertsByState(promAlerts, "pending")...), nil
}

func (pa *prometheusAlerts) getPrometheusAlertsViaService(ctx context.Context, namespace string, serviceName string, port int32, source string) ([]PrometheusAlert, error) {
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		timeoutCtx, cancel := context.WithTimeout(ctx, serviceRequestTimeout)
		defer cancel()
		ctx = timeoutCtx
	}

	raw, err := pa.getServiceResponse(ctx, namespace, serviceName, port, PrometheusAlertsPath)
	if err != nil {
		return nil, err
	}

	var alertsResp prometheusAlertsResponse
	if err := json.Unmarshal(raw, &alertsResp); err != nil {
		return nil, fmt.Errorf("decode prometheus response: %w", err)
	}

	if alertsResp.Status != "success" {
		return nil, fmt.Errorf("prometheus API returned non-success status: %s", alertsResp.Status)
	}

	applyAlertMetadata(alertsResp.Data.Alerts, source, AlertBackendProm)
	return alertsResp.Data.Alerts, nil
}

func (pa *prometheusAlerts) getAlertmanagerAlertsViaService(ctx context.Context, namespace string, serviceName string, port int32, source string) ([]PrometheusAlert, error) {
	raw, err := pa.getServiceResponse(ctx, namespace, serviceName, port, AlertmanagerAlertsPath)
	if err != nil {
		return nil, err
	}

	converted, err := parseAlertmanagerResponse(raw)
	if err != nil {
		return nil, err
	}

	applyAlertMetadata(converted, source, AlertBackendAM)
	if len(converted) == 0 {
		return []PrometheusAlert{}, nil
	}
	return converted, nil
}

// parseAlertmanagerResponse unmarshals a raw Alertmanager GET /api/v2/alerts
// response and converts it to PrometheusAlert structs. No routing labels are
// added — callers that need them should call applyAlertMetadata.
func parseAlertmanagerResponse(raw []byte) ([]PrometheusAlert, error) {
	var amAlerts []alertmanagerAlert
	if err := json.Unmarshal(raw, &amAlerts); err != nil {
		return nil, fmt.Errorf("decode alertmanager response: %w", err)
	}

	converted := make([]PrometheusAlert, 0, len(amAlerts))
	for _, alert := range amAlerts {
		state := mapAlertmanagerState(alert.Status.State)
		if state == "" {
			continue
		}
		converted = append(converted, PrometheusAlert{
			Labels:      alert.Labels,
			Annotations: alert.Annotations,
			State:       state,
			ActiveAt:    alert.StartsAt,
		})
	}
	return converted, nil
}

func (pa *prometheusAlerts) serviceReachable(ctx context.Context, namespace string, serviceName string, port int32, path string) bool {
	healthCtx, cancel := context.WithTimeout(ctx, serviceHealthTimeout)
	defer cancel()

	_, err := pa.getServiceResponse(healthCtx, namespace, serviceName, port, path)
	return err == nil
}

func (pa *prometheusAlerts) getServiceResponse(ctx context.Context, namespace string, serviceName string, port int32, path string) ([]byte, error) {
	baseURL := fmt.Sprintf("https://%s.%s.svc:%d", serviceName, namespace, port)
	requestURL := fmt.Sprintf("%s%s", baseURL, path)

	client, err := pa.createHTTPClient()
	if err != nil {
		return nil, err
	}

	return pa.executeRequest(ctx, client, requestURL)
}

func (pa *prometheusAlerts) thanosTenancyReachable(ctx context.Context, path string) bool {
	namespaces := pa.userRuleNamespaces(ctx)
	if len(namespaces) == 0 {
		return false
	}

	limit := maxTenancyProbeTargets
	if limit <= 0 || limit > len(namespaces) {
		limit = len(namespaces)
	}

	for i := 0; i < limit; i++ {
		healthCtx, cancel := context.WithTimeout(ctx, serviceHealthTimeout)
		_, err := pa.getThanosTenancyResponse(healthCtx, path, namespaces[i])
		cancel()

		if err == nil {
			return true
		}
		if isTenancyExpectedError(err) {
			continue
		}
		return false
	}

	return false
}

// isTenancyExpectedError returns true for errors that are expected when probing
// Thanos tenancy endpoints across user namespaces — e.g. the namespace has no
// rules (404), the SA lacks access (401/403), or the namespace is not yet
// instrumented. These are skipped; only a network/server error aborts the probe.
func isTenancyExpectedError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "status 401") ||
		strings.Contains(msg, "status 403") ||
		strings.Contains(msg, "status 404") ||
		strings.Contains(msg, "unauthorized") ||
		strings.Contains(msg, "forbidden") ||
		strings.Contains(msg, "not found")
}

func (pa *prometheusAlerts) getAlertsViaProxy(ctx context.Context, namespace string, routeName string, source string) ([]PrometheusAlert, error) {
	raw, err := pa.getPrometheusResponse(ctx, namespace, routeName, PrometheusAlertsPath)
	if err != nil {
		return nil, err
	}

	var alertsResp prometheusAlertsResponse
	if err := json.Unmarshal(raw, &alertsResp); err != nil {
		return nil, fmt.Errorf("decode prometheus response: %w", err)
	}

	if alertsResp.Status != "success" {
		return nil, fmt.Errorf("prometheus API returned non-success status: %s", alertsResp.Status)
	}

	applyAlertMetadata(alertsResp.Data.Alerts, source, AlertBackendProm)
	return alertsResp.Data.Alerts, nil
}

func (pa *prometheusAlerts) getAlertsViaThanosTenancy(ctx context.Context, namespace string, source string) ([]PrometheusAlert, error) {
	raw, err := pa.getThanosTenancyResponse(ctx, ThanosQuerierTenancyAlertsPath, namespace)
	if err != nil {
		return nil, err
	}

	var alertsResp prometheusAlertsResponse
	if err := json.Unmarshal(raw, &alertsResp); err != nil {
		return nil, fmt.Errorf("decode thanos response: %w", err)
	}

	if alertsResp.Status != "success" {
		return nil, fmt.Errorf("thanos API returned non-success status: %s", alertsResp.Status)
	}

	applyAlertMetadata(alertsResp.Data.Alerts, source, AlertBackendThanos)
	return alertsResp.Data.Alerts, nil
}

func (pa *prometheusAlerts) getAlertmanagerAlerts(ctx context.Context, namespace string, routeName string, source string) ([]PrometheusAlert, error) {
	raw, err := pa.getPrometheusResponse(ctx, namespace, routeName, AlertmanagerAlertsPath)
	if err != nil {
		return nil, err
	}

	converted, err := parseAlertmanagerResponse(raw)
	if err != nil {
		return nil, err
	}

	applyAlertMetadata(converted, source, AlertBackendAM)
	if len(converted) == 0 {
		return []PrometheusAlert{}, nil
	}
	return converted, nil
}

func (pa *prometheusAlerts) getUserWorkloadRules(ctx context.Context, req GetRulesRequest) ([]PrometheusRuleGroup, error) {
	namespace := namespaceFromLabels(req.Labels)
	if namespace != "" {
		return pa.getRulesViaThanosTenancy(ctx, namespace, AlertSourceUser)
	}

	userNamespaces := pa.userRuleNamespaces(ctx)
	if len(userNamespaces) > 0 {
		groups, err := pa.getRulesViaThanosTenancyNamespaces(ctx, userNamespaces, AlertSourceUser)
		if err == nil {
			return groups, nil
		}
		prometheusLog.Warnf("failed to get user workload rules via thanos tenancy namespaces: %v", err)
	}

	return pa.getRulesViaProxy(ctx, UserWorkloadMonitoringNamespace, UserWorkloadRouteName, AlertSourceUser)
}

func (pa *prometheusAlerts) userRuleNamespaces(ctx context.Context) []string {
	if cached, ok := pa.nsCache.get(); ok {
		return cached
	}

	if pa.ruleManager == nil {
		namespaces := pa.allNonPlatformNamespaces(ctx)
		pa.nsCache.set(namespaces)
		return namespaces
	}

	prometheusRules, err := pa.ruleManager.List()
	if err != nil {
		prometheusLog.WithError(err).Warn("failed to list PrometheusRules for user namespace discovery")
		namespaces := pa.allNonPlatformNamespaces(ctx)
		pa.nsCache.set(namespaces)
		return namespaces
	}

	namespaces := map[string]struct{}{}
	for _, pr := range prometheusRules {
		if pr.Namespace == "" {
			continue
		}
		if pr.Namespace == ClusterMonitoringNamespace || pr.Namespace == UserWorkloadMonitoringNamespace {
			continue
		}
		namespaces[pr.Namespace] = struct{}{}
	}

	out := make([]string, 0, len(namespaces))
	for ns := range namespaces {
		out = append(out, ns)
	}
	pa.nsCache.set(out)
	return out
}

func (pa *prometheusAlerts) allNonPlatformNamespaces(ctx context.Context) []string {
	if pa.coreClient == nil {
		return nil
	}

	namespaceList, err := pa.coreClient.Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		prometheusLog.WithError(err).Warn("failed to list namespaces for user namespace discovery")
		return nil
	}

	out := make([]string, 0, len(namespaceList.Items))
	for _, ns := range namespaceList.Items {
		if ns.Name == ClusterMonitoringNamespace || ns.Name == UserWorkloadMonitoringNamespace {
			continue
		}
		out = append(out, ns.Name)
	}
	return out
}

// fanOutThanosTenancy calls fetch for each namespace and accumulates visible
// results. It also reports whether every namespace answered: a forbidden
// namespace contributes no results and marks the refresh incomplete, as does
// any other per-namespace failure. When no namespace yields results, the
// last non-forbidden failure is returned so callers can fall back to another
// source.
func fanOutThanosTenancy[T any](namespaces []string, fetch func(string) ([]T, error)) (out []T, complete bool, err error) {
	complete = true
	var lastErr error
	for _, namespace := range namespaces {
		results, fetchErr := fetch(namespace)
		if fetchErr != nil {
			if !isForbiddenResponse(fetchErr) {
				lastErr = fetchErr
			}
			complete = false
			continue
		}
		out = append(out, results...)
	}
	if len(out) == 0 && lastErr != nil {
		return nil, false, lastErr
	}
	return out, complete, nil
}

func (pa *prometheusAlerts) getAlertsViaThanosTenancyNamespaces(ctx context.Context, namespaces []string, source string) ([]PrometheusAlert, bool, error) {
	return fanOutThanosTenancy(namespaces, func(ns string) ([]PrometheusAlert, error) {
		return pa.getAlertsViaThanosTenancy(ctx, ns, source)
	})
}

func (pa *prometheusAlerts) getRulesViaThanosTenancyNamespaces(ctx context.Context, namespaces []string, source string) ([]PrometheusRuleGroup, error) {
	groups, _, err := fanOutThanosTenancy(namespaces, func(ns string) ([]PrometheusRuleGroup, error) {
		return pa.getRulesViaThanosTenancy(ctx, ns, source)
	})
	return groups, err
}

func (pa *prometheusAlerts) getRulesViaProxy(ctx context.Context, namespace string, routeName string, source string) ([]PrometheusRuleGroup, error) {
	raw, err := pa.getPrometheusResponse(ctx, namespace, routeName, PrometheusRulesPath)
	if err != nil {
		return nil, err
	}
	groups, err := parsePrometheusRulesResponse(raw, "prometheus")
	if err != nil {
		return nil, err
	}
	applyRuleSource(groups, source)
	return groups, nil
}

func (pa *prometheusAlerts) getRulesViaThanosTenancy(ctx context.Context, namespace string, source string) ([]PrometheusRuleGroup, error) {
	raw, err := pa.getThanosTenancyResponse(ctx, ThanosQuerierTenancyRulesPath, namespace)
	if err != nil {
		return nil, err
	}
	groups, err := parsePrometheusRulesResponse(raw, "thanos")
	if err != nil {
		return nil, err
	}
	applyRuleSource(groups, source)
	return groups, nil
}

// parsePrometheusRulesResponse unmarshals a raw Prometheus/Thanos GET /api/v1/rules
// response and converts its rules to AlertingRule and RecordingRule structs.
// No routing labels are added; callers that need them should call applyRuleSource.
func parsePrometheusRulesResponse(raw []byte, apiName string) ([]PrometheusRuleGroup, error) {
	var rulesResp prometheusRulesResponse
	if err := json.Unmarshal(raw, &rulesResp); err != nil {
		return nil, fmt.Errorf("decode %s response: %w", apiName, err)
	}
	if rulesResp.Status != "success" {
		return nil, fmt.Errorf("%s API returned non-success status: %s", apiName, rulesResp.Status)
	}
	var groups []PrometheusRuleGroup
	if rulesResp.Data.Groups != nil {
		groups = make([]PrometheusRuleGroup, 0, len(rulesResp.Data.Groups))
	}
	for _, decoded := range rulesResp.Data.Groups {
		group := decoded.PrometheusRuleGroup
		if decoded.Rules != nil {
			group.Rules = make([]Rule, 0, len(decoded.Rules))
		}
		for _, rawRule := range decoded.Rules {
			var discriminator struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawRule, &discriminator); err != nil {
				return nil, fmt.Errorf("failed to decode %s rule in group %q: %w", apiName, group.Name, err)
			}
			var rule Rule
			switch discriminator.Type {
			case RuleTypeAlerting:
				rule = &AlertingRule{}
			case RuleTypeRecording:
				rule = &RecordingRule{}
			default:
				return nil, fmt.Errorf("unsupported %s rule type %q in group %q", apiName, discriminator.Type, group.Name)
			}
			if err := json.Unmarshal(rawRule, rule); err != nil {
				return nil, fmt.Errorf("failed to decode %s rule in group %q: %w", apiName, group.Name, err)
			}
			if alerting, ok := rule.(*AlertingRule); ok && alerting.Alerts == nil {
				alerting.Alerts = []PrometheusRuleAlert{}
			}
			group.Rules = append(group.Rules, rule)
		}
		groups = append(groups, group)
	}
	return groups, nil
}

func (pa *prometheusAlerts) getPrometheusResponse(ctx context.Context, namespace string, routeName string, path string) ([]byte, error) {
	url, err := pa.buildPrometheusURL(ctx, namespace, routeName, path)
	if err != nil {
		return nil, err
	}
	client, err := pa.createHTTPClient()
	if err != nil {
		return nil, err
	}

	return pa.executeRequest(ctx, client, url)
}

func (pa *prometheusAlerts) getThanosTenancyResponse(ctx context.Context, path string, namespace string) ([]byte, error) {
	if namespace == "" {
		return nil, fmt.Errorf("namespace is required for thanos tenancy requests")
	}

	baseURL := fmt.Sprintf("https://%s.%s.svc:%d", ThanosQuerierServiceName, ClusterMonitoringNamespace, DefaultThanosQuerierTenancyRulesPort)
	requestURL := fmt.Sprintf("%s%s?namespace=%s", baseURL, path, url.QueryEscape(namespace))

	client, err := pa.tenancyHTTPClient(ctx)
	if err != nil {
		return nil, err
	}

	return pa.executeRequest(ctx, client, requestURL)
}

func (pa *prometheusAlerts) buildPrometheusURL(ctx context.Context, namespace string, routeName string, path string) (string, error) {
	route, err := pa.fetchPrometheusRoute(ctx, namespace, routeName)
	if err != nil {
		return "", err
	}

	return buildRouteURL(route.Spec.Host, route.Spec.Path, path), nil
}

func (pa *prometheusAlerts) fetchPrometheusRoute(ctx context.Context, namespace string, routeName string) (*routev1.Route, error) {
	if pa.routeClient == nil {
		return nil, fmt.Errorf("route client is not configured")
	}

	route, err := pa.routeClient.RouteV1().Routes(namespace).Get(ctx, routeName, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to get prometheus route: %w", err)
	}

	return route, nil
}

func applyAlertMetadata(alerts []PrometheusAlert, source, backend string) {
	for i := range alerts {
		if alerts[i].Labels == nil {
			alerts[i].Labels = map[string]string{}
		}
		if alerts[i].originalLabels == nil {
			alerts[i].originalLabels = maps.Clone(alerts[i].Labels)
		}
		alerts[i].Labels[AlertSourceLabel] = source
		alerts[i].Labels[AlertBackendLabel] = backend
		alerts[i].FetchSource = source
	}
}

func applyRuleSource(groups []PrometheusRuleGroup, source string) {
	for gi := range groups {
		for _, entry := range groups[gi].Rules {
			var ruleLabels *map[string]string
			switch rule := entry.(type) {
			case *RecordingRule:
				ruleLabels = &rule.Labels
			case *AlertingRule:
				ruleLabels = &rule.Labels
				for ai := range rule.Alerts {
					if rule.Alerts[ai].Labels == nil {
						rule.Alerts[ai].Labels = map[string]string{}
					}
					rule.Alerts[ai].Labels[AlertSourceLabel] = source
				}
			default:
				continue
			}
			if *ruleLabels == nil {
				*ruleLabels = map[string]string{}
			}
			(*ruleLabels)[AlertSourceLabel] = source
		}
	}
}

func filterAlertsByState(alerts []PrometheusAlert, state string) []PrometheusAlert {
	out := make([]PrometheusAlert, 0, len(alerts))
	for _, alert := range alerts {
		if alert.State == state {
			out = append(out, alert)
		}
	}
	return out
}

// alertDeliveryConfig contains only the settings that change alert identity
// between the Prometheus alerts API and delivery to Alertmanager.
type alertDeliveryConfig struct {
	Global struct {
		ExternalLabels map[string]string `yaml:"external_labels"`
	} `yaml:"global"`
	Alerting struct {
		RelabelConfigs []*relabel.Config `yaml:"alert_relabel_configs"`
	} `yaml:"alerting"`
}

func parseAlertDeliveryConfig(raw []byte) (*alertDeliveryConfig, error) {
	var response struct {
		Status string `json:"status"`
		Data   struct {
			YAML string `json:"yaml"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &response); err != nil {
		return nil, fmt.Errorf("decode prometheus config response: %w", err)
	}
	if response.Status != "success" || strings.TrimSpace(response.Data.YAML) == "" {
		return nil, fmt.Errorf("prometheus config response is unsuccessful or empty")
	}
	var config alertDeliveryConfig
	if err := yaml.Unmarshal([]byte(response.Data.YAML), &config); err != nil {
		return nil, fmt.Errorf("decode prometheus alert delivery config: %w", err)
	}
	for _, relabelConfig := range config.Alerting.RelabelConfigs {
		if relabelConfig == nil {
			return nil, fmt.Errorf("prometheus alert delivery config contains a null relabel rule")
		}
		// Prometheus on OpenShift always serves UTF-8 metric and label names.
		if err := relabelConfig.Validate(model.UTF8Validation); err != nil {
			return nil, fmt.Errorf("invalid prometheus alert relabel rule: %w", err)
		}
	}
	return &config, nil
}

type alertDeliveryConfigCacheEntry struct {
	config    *alertDeliveryConfig
	err       error
	expiresAt time.Time
	// writeSeq orders cache writes by fetch start, so a fetch that started
	// before the newest stored entry cannot overwrite it when it finishes
	// later.
	writeSeq uint64
}

func (pa *prometheusAlerts) cachedAlertDeliveryConfig(ctx context.Context, key string, getConfig func(context.Context) ([]byte, error)) (*alertDeliveryConfig, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	token := BearerTokenFromContext(ctx)
	serviceAccount := token == ""
	if entry, ok := pa.lookupAlertDeliveryConfig(key, serviceAccount); ok {
		return entry.config, entry.err
	}

	// Share the bounded fetch only among callers using the same credentials.
	// Canceling one waiter must not cancel the others.
	flightKey := "service-account:" + key
	if !serviceAccount {
		flightKey = fmt.Sprintf("%x:%s", sha256.Sum256([]byte(token)), key)
	}
	result := pa.deliveryConfigCalls.DoChan(flightKey, func() (any, error) {
		if entry, ok := pa.lookupAlertDeliveryConfig(key, serviceAccount); ok {
			return entry.config, entry.err
		}
		return pa.loadAlertDeliveryConfig(context.WithoutCancel(ctx), key, serviceAccount, getConfig)
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case fetched := <-result:
		if fetched.Err != nil {
			return nil, fetched.Err
		}
		return fetched.Val.(*alertDeliveryConfig), nil
	}
}

func (pa *prometheusAlerts) lookupAlertDeliveryConfig(key string, serviceAccount bool) (alertDeliveryConfigCacheEntry, bool) {
	pa.deliveryConfigMu.Lock()
	defer pa.deliveryConfigMu.Unlock()
	entry, ok := pa.deliveryConfigs[key]
	return entry, ok && time.Now().Before(entry.expiresAt) && (entry.err == nil || serviceAccount)
}

func (pa *prometheusAlerts) loadAlertDeliveryConfig(ctx context.Context, key string, serviceAccount bool, getConfig func(context.Context) ([]byte, error)) (*alertDeliveryConfig, error) {
	// Capture the fetch order before reading: two fetches for the same key
	// with different credentials can complete out of order, and the older
	// fetch must not overwrite the newer one's result.
	pa.deliveryConfigMu.Lock()
	pa.deliveryConfigFetchSeq++
	seq := pa.deliveryConfigFetchSeq
	pa.deliveryConfigMu.Unlock()

	configCtx, cancel := context.WithTimeout(ctx, alertDeliveryConfigTimeout)
	defer cancel()
	raw, err := getConfig(configCtx)
	var config *alertDeliveryConfig
	if err == nil {
		config, err = parseAlertDeliveryConfig(raw)
	}
	// Never share a caller's failure or replace a usable config with one.
	if err == nil || (serviceAccount && !isAuthorizationFailure(err)) {
		pa.deliveryConfigMu.Lock()
		if pa.deliveryConfigs == nil {
			pa.deliveryConfigs = make(map[string]alertDeliveryConfigCacheEntry)
		}
		now := time.Now()
		current, exists := pa.deliveryConfigs[key]
		superseded := exists && current.writeSeq > seq
		if !superseded && (err == nil || !exists || current.err != nil || !now.Before(current.expiresAt)) {
			pa.deliveryConfigs[key] = alertDeliveryConfigCacheEntry{config: config, err: err, expiresAt: now.Add(alertDeliveryConfigTTL), writeSeq: seq}
		}
		pa.deliveryConfigMu.Unlock()
	}
	if err != nil {
		// Do not log upstream response bodies, which may contain sensitive data.
		prometheusLog.Warn("cannot read Prometheus alert delivery settings; using exact label matches until the next config refresh")
	}
	return config, err
}

// enrichActiveAtFromConfig enriches ActiveAt from Prometheus's delivery
// settings and returns them. When droppedEvaluation is set, the settings are
// also fetched without Alertmanager alerts: every firing instance may have
// been rejected by relabeling, so their absence must not skip the fetch.
func (pa *prometheusAlerts) enrichActiveAtFromConfig(ctx context.Context, key string, amAlerts, promAlerts []PrometheusAlert, droppedEvaluation bool, getConfig func(context.Context) ([]byte, error)) *alertDeliveryConfig {
	if len(promAlerts) == 0 || (len(amAlerts) == 0 && !droppedEvaluation) {
		return nil
	}
	config, err := pa.cachedAlertDeliveryConfig(ctx, key, getConfig)
	if err != nil {
		config = nil
	}
	enrichActiveAt(amAlerts, promAlerts, config)
	return config
}

// enrichActiveAt replaces ActiveAt in Alertmanager-sourced alerts with the
// authoritative value from a matching firing Prometheus instance. Prometheus
// sends FiredAt as Alertmanager's startsAt, whereas activeAt includes pending
// time. A later activeAt may be a new occurrence or clock skew; retain startsAt
// when that relationship or the delivery identity is ambiguous.
func enrichActiveAt(amAlerts, promAlerts []PrometheusAlert, config *alertDeliveryConfig) {
	if len(promAlerts) == 0 {
		return
	}
	if config == nil {
		config = &alertDeliveryConfig{}
	}

	var unreadExternal []string
	for name, value := range config.Global.ExternalLabels {
		if value != "" && !deliveryReadsLabel(name, config.Alerting.RelabelConfigs) {
			unreadExternal = append(unreadExternal, name)
		}
	}
	sort.Strings(unreadExternal)

	type deliveryMatches struct {
		defaults []string
		activeAt map[string]time.Time
	}
	matchesByDefaults := make(map[string]deliveryMatches)
	for _, alert := range promAlerts {
		if alert.ActiveAt.IsZero() || alert.State != "firing" {
			continue
		}
		upstreamLabels := alert.upstreamLabels()
		if externalLabelsReadWithoutValue(upstreamLabels, config) {
			// Alerts and config can come from different replicas behind a
			// Route or Service. Retain startsAt when their identity is
			// ambiguous.
			continue
		}
		builder := labels.NewBuilder(labels.FromMap(upstreamLabels))
		if !relabel.ProcessBuilder(builder, config.Alerting.RelabelConfigs...) {
			continue
		}
		delivered := builder.Labels().Map()
		var defaults []string
		for _, name := range unreadExternal {
			if upstreamLabels[name] == "" && delivered[name] == "" {
				defaults = append(defaults, name)
			}
		}
		if len(defaults) != 0 && len(config.Alerting.RelabelConfigs) != 0 {
			// Replay with the unread defaults present: only defaults that
			// survive relabeling can match an unknown replica value.
			builder.Reset(labels.FromMap(upstreamLabels))
			for _, name := range defaults {
				builder.Set(name, config.Global.ExternalLabels[name])
			}
			if !relabel.ProcessBuilder(builder, config.Alerting.RelabelConfigs...) {
				continue
			}
			defaults = slices.DeleteFunc(defaults, func(name string) bool { return builder.Get(name) == "" })
		}
		key := strings.Join(defaults, "\xff")
		matches, exists := matchesByDefaults[key]
		if !exists {
			matches = deliveryMatches{defaults: defaults, activeAt: make(map[string]time.Time)}
			matchesByDefaults[key] = matches
		}
		fp := alertFingerprint(delivered, defaults...)
		if activeAt, exists := matches.activeAt[fp]; !exists || alert.ActiveAt.Before(activeAt) {
			matches.activeAt[fp] = alert.ActiveAt
		}
	}

alerts:
	for i := range amAlerts {
		if amAlerts[i].ActiveAt.IsZero() {
			continue
		}
		amLabels := amAlerts[i].upstreamLabels()
		var activeAt time.Time
	groups:
		for _, matches := range matchesByDefaults {
			for _, name := range matches.defaults {
				if amLabels[name] == "" {
					continue groups
				}
			}
			if candidate, ok := matches.activeAt[alertFingerprint(amLabels, matches.defaults...)]; ok {
				if !activeAt.IsZero() {
					// More than one set of defaults explains this delivery.
					continue alerts
				}
				activeAt = candidate
			}
		}
		if !activeAt.IsZero() && !activeAt.After(amAlerts[i].ActiveAt) {
			amAlerts[i].ActiveAt = activeAt
		}
	}
}

// externalLabelsReadWithoutValue reports whether a delivered identity would
// depend on an external label the alert itself does not carry. The value
// learned from a separate config request cannot be verified for this alert.
func externalLabelsReadWithoutValue(upstreamLabels map[string]string, config *alertDeliveryConfig) bool {
	for name, value := range config.Global.ExternalLabels {
		if value != "" && upstreamLabels[name] == "" && deliveryReadsLabel(name, config.Alerting.RelabelConfigs) {
			return true
		}
	}
	return false
}

// deliveryReadsLabel reports whether any rule reads the value of the label,
// through a source label reference or a labelmap action. Keep/drop equal
// compare the target label's value against the joined source values, so
// they read the target too; labeldrop and labelkeep inspect names only.
func deliveryReadsLabel(name string, configs []*relabel.Config) bool {
	for _, rule := range configs {
		for _, source := range rule.SourceLabels {
			if string(source) == name {
				return true
			}
		}
		if rule.Action == relabel.LabelMap && rule.Regex.MatchString(name) {
			return true
		}
		if (rule.Action == relabel.KeepEqual || rule.Action == relabel.DropEqual) && rule.TargetLabel == name {
			return true
		}
	}
	return false
}

// alertFingerprint builds a stable identity key from upstream labels, including
// genuine values that happen to use the plugin's reserved metadata names.
// It is distinct from the
// alert rule ID (GetAlertingRuleId) which identifies the *rule definition*
// and is computed from the rule spec (name, expr, duration, static labels).
func alertFingerprint(labels map[string]string, excluded ...string) string {
	keys := make([]string, 0, len(labels))
	for k := range labels {
		if !slices.Contains(excluded, k) {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)

	var b strings.Builder
	for i, k := range keys {
		if i > 0 {
			b.WriteByte('\xff')
		}
		b.WriteString(k)
		b.WriteByte('\xfe')
		b.WriteString(labels[k])
	}
	return b.String()
}

func mapAlertmanagerState(state string) string {
	if state == "active" {
		return "firing"
	}
	if state == "suppressed" {
		return "silenced"
	}
	return ""
}

func buildRouteURL(host string, routePath string, requestPath string) string {
	basePath := strings.TrimSuffix(routePath, "/")
	if basePath == "" {
		return fmt.Sprintf("https://%s%s", host, requestPath)
	}
	if requestPath == basePath || strings.HasPrefix(requestPath, basePath+"/") {
		return fmt.Sprintf("https://%s%s", host, requestPath)
	}
	return fmt.Sprintf("https://%s%s%s", host, basePath, requestPath)
}

func namespaceFromLabels(labels map[string]string) string {
	if labels == nil {
		return ""
	}
	return strings.TrimSpace(labels["namespace"])
}

func (pa *prometheusAlerts) createHTTPClient() (*http.Client, error) {
	tlsConfig, err := pa.buildTLSConfig()
	if err != nil {
		return nil, err
	}

	return &http.Client{
		Timeout: serviceRequestTimeout,
		Transport: &http.Transport{
			DialContext:     pa.config.Dial,
			TLSClientConfig: tlsConfig,
		},
	}, nil
}

func (pa *prometheusAlerts) buildTLSConfig() (*tls.Config, error) {
	caCertPool, err := pa.loadCACertPool()
	if err != nil {
		return nil, err
	}

	return &tls.Config{
		MinVersion: tls.VersionTLS12,
		RootCAs:    caCertPool,
	}, nil
}

func (pa *prometheusAlerts) loadCACertPool() (*x509.CertPool, error) {
	caCertPool, err := x509.SystemCertPool()
	if err != nil {
		caCertPool = x509.NewCertPool()
	}

	// Kubeconfig CA (API server) and the OpenShift service CA sign different
	// certificates. Out-of-cluster kubeconfigs set CAData, so the service CA
	// must still be appended or thanos-querier TLS fails closed.
	if len(pa.config.CAData) > 0 {
		caCertPool.AppendCertsFromPEM(pa.config.CAData)
	} else if pa.config.CAFile != "" {
		caCert, err := os.ReadFile(pa.config.CAFile)
		if err != nil {
			return nil, fmt.Errorf("read CA cert file: %w", err)
		}
		caCertPool.AppendCertsFromPEM(caCert)
	}

	if err := appendServiceCA(caCertPool); err != nil {
		return nil, err
	}

	return caCertPool, nil
}

func serviceCAFilePath() (string, bool) {
	if path := strings.TrimSpace(os.Getenv(serviceCAFileEnv)); path != "" {
		return path, true
	}
	return ServiceCAPath, false
}

func appendServiceCA(pool *x509.CertPool) error {
	path, required := serviceCAFilePath()
	pemBytes, err := os.ReadFile(path)
	if err != nil {
		if !required {
			return nil
		}
		return fmt.Errorf("read service CA file %s: %w", path, err)
	}
	if !pool.AppendCertsFromPEM(pemBytes) {
		if !required {
			return nil
		}
		return fmt.Errorf("parse service CA file %s", path)
	}
	return nil
}

func copyStringSlice(in []string) []string {
	if len(in) == 0 {
		return []string{}
	}

	out := make([]string, len(in))
	copy(out, in)
	return out
}

func (pa *prometheusAlerts) executeRequest(ctx context.Context, client *http.Client, url string) ([]byte, error) {
	req, err := pa.createAuthenticatedRequest(ctx, url)
	if err != nil {
		return nil, err
	}

	return pa.performRequest(client, req)
}

func (pa *prometheusAlerts) createAuthenticatedRequest(ctx context.Context, url string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}

	token := BearerTokenFromContext(ctx)
	if token == "" {
		var err error
		token, err = pa.loadBearerToken()
		if err != nil {
			return nil, err
		}
	}

	req.Header.Set("Authorization", "Bearer "+token)
	return req, nil
}

func (pa *prometheusAlerts) loadBearerToken() (string, error) {
	if pa.config.BearerToken != "" {
		return pa.config.BearerToken, nil
	}

	if pa.config.BearerTokenFile == "" {
		return "", fmt.Errorf("no bearer token or token file configured")
	}

	tokenBytes, err := os.ReadFile(pa.config.BearerTokenFile)
	if err != nil {
		return "", fmt.Errorf("load bearer token file: %w", err)
	}

	return strings.TrimSpace(string(tokenBytes)), nil
}

func (pa *prometheusAlerts) performRequest(client *http.Client, req *http.Request) ([]byte, error) {
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute request: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read response body: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, &upstreamHTTPError{statusCode: resp.StatusCode, body: string(body)}
	}

	return body, nil
}

type upstreamHTTPError struct {
	statusCode int
	body       string
}

func (e *upstreamHTTPError) Error() string {
	return fmt.Sprintf("unexpected status %d: %s", e.statusCode, e.body)
}

func isForbiddenResponse(err error) bool {
	httpErr, ok := err.(*upstreamHTTPError)
	return ok && httpErr.statusCode == http.StatusForbidden
}

// isAuthorizationFailure reports whether an upstream request was rejected for
// the caller's credentials rather than the backend being unavailable.
func isAuthorizationFailure(err error) bool {
	httpErr, ok := err.(*upstreamHTTPError)
	return ok && (httpErr.statusCode == http.StatusUnauthorized || httpErr.statusCode == http.StatusForbidden)
}
