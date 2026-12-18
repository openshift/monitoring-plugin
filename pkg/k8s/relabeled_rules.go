package k8s

import (
	"context"
	"crypto/sha256"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	osmv1 "github.com/openshift/api/monitoring/v1"
	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	monitoringv1client "github.com/prometheus-operator/prometheus-operator/pkg/client/versioned"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/model/relabel"
	"gopkg.in/yaml.v2"
	"k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/util/workqueue"

	alertrule "github.com/openshift/monitoring-plugin/pkg/alert_rule"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

const (
	resyncPeriod   = 15 * time.Minute
	queueBaseDelay = 50 * time.Millisecond
	queueMaxDelay  = 3 * time.Minute

	// alertRelabelConfigPollInterval is how often the alert relabel
	// config secret is re-read. The plugin holds a get on this secret
	// name only, so changes are picked up by polling.
	alertRelabelConfigPollInterval = time.Minute

	alertRelabelConfigRequestTimeout = 5 * time.Second

	AlertRelabelConfigSecretName = "alert-relabel-configs"
	AlertRelabelConfigSecretKey  = "config.yaml"

	// MetricsLeaderLeaseName is the Lease used by the alert-management
	// metrics collector to elect the replica that emits alert metrics.
	MetricsLeaderLeaseName = "monitoring-plugin-metrics"

	PrometheusRuleLabelNamespace = "openshift_io_prometheus_rule_namespace"
	PrometheusRuleLabelName      = "openshift_io_prometheus_rule_name"
	AlertRuleLabelId             = "openshift_io_alert_rule_id"

	AlertRuleClassificationComponentKey     = managementlabels.AlertRuleClassificationComponentKey
	AlertRuleClassificationLayerKey         = managementlabels.AlertRuleClassificationLayerKey
	AlertRuleClassificationComponentFromKey = "openshift_io_alert_rule_component_from"
	AlertRuleClassificationLayerFromKey     = "openshift_io_alert_rule_layer_from"

	AppKubernetesIoComponent                   = "app.kubernetes.io/component"
	AppKubernetesIoComponentAlertManagementApi = "alert-management-api"
	AppKubernetesIoComponentMonitoringPlugin   = "monitoring-plugin"

	relabeledRulesSyncKeyInitial        = "initial-sync"
	relabeledRulesSyncKeyPrometheusRule = "prometheus-rule-sync"
	relabeledRulesSyncKeySecret         = "secret-sync"
)

type relabeledRulesManager struct {
	queue workqueue.TypedRateLimitingInterface[string]

	namespaceManager        NamespaceInterface
	alertRelabelConfigs     AlertRelabelConfigInterface
	prometheusRulesInformer cache.SharedIndexInformer
	clientset               kubernetes.Interface
	// orphanedARCCleanup controls whether orphaned AlertRelabelConfigs are
	// garbage-collected. Cleanup writes AlertRelabelConfigs, which the
	// alert-metrics-only service account may not do.
	orphanedARCCleanup bool

	// relabeledRules stores the relabeled rules in memory
	relabeledRules     map[string]monitoringv1.Rule
	relabelConfigs     []*relabel.Config
	relabelConfigHash  [sha256.Size]byte
	relabelConfigReady bool
	mu                 sync.RWMutex
}

func newRelabeledRulesManager(ctx context.Context, namespaceManager NamespaceInterface, alertRelabelConfigs AlertRelabelConfigInterface, monitoringv1clientset *monitoringv1client.Clientset, clientset *kubernetes.Clientset, orphanedARCCleanup bool) (*relabeledRulesManager, error) {
	prometheusRulesInformer := cache.NewSharedIndexInformer(
		prometheusRuleListWatchForAllNamespaces(monitoringv1clientset),
		&monitoringv1.PrometheusRule{},
		resyncPeriod,
		cache.Indexers{},
	)
	return startRelabeledRulesManager(ctx, namespaceManager, alertRelabelConfigs, prometheusRulesInformer, clientset, orphanedARCCleanup)
}

func startRelabeledRulesManager(ctx context.Context, namespaceManager NamespaceInterface, alertRelabelConfigs AlertRelabelConfigInterface, prometheusRulesInformer cache.SharedIndexInformer, clientset kubernetes.Interface, orphanedARCCleanup bool) (*relabeledRulesManager, error) {
	queue := workqueue.NewTypedRateLimitingQueueWithConfig(
		workqueue.NewTypedItemExponentialFailureRateLimiter[string](queueBaseDelay, queueMaxDelay),
		workqueue.TypedRateLimitingQueueConfig[string]{Name: "relabeled-rules"},
	)

	rrm := &relabeledRulesManager{
		queue:                   queue,
		namespaceManager:        namespaceManager,
		alertRelabelConfigs:     alertRelabelConfigs,
		prometheusRulesInformer: prometheusRulesInformer,
		clientset:               clientset,
		orphanedARCCleanup:      orphanedARCCleanup,
	}

	_, err := rrm.prometheusRulesInformer.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc: func(obj interface{}) {
			promRule, ok := obj.(*monitoringv1.PrometheusRule)
			if !ok {
				return
			}
			log.Debugf("prometheus rule added: %s/%s", promRule.Namespace, promRule.Name)
			rrm.queue.Add(relabeledRulesSyncKeyPrometheusRule)
		},
		UpdateFunc: func(oldObj interface{}, newObj interface{}) {
			promRule, ok := newObj.(*monitoringv1.PrometheusRule)
			if !ok {
				return
			}
			log.Debugf("prometheus rule updated: %s/%s", promRule.Namespace, promRule.Name)
			rrm.queue.Add(relabeledRulesSyncKeyPrometheusRule)
		},
		DeleteFunc: func(obj interface{}) {
			if tombstone, ok := obj.(cache.DeletedFinalStateUnknown); ok {
				obj = tombstone.Obj
			}

			promRule, ok := obj.(*monitoringv1.PrometheusRule)
			if !ok {
				return
			}
			log.Debugf("prometheus rule deleted: %s/%s", promRule.Namespace, promRule.Name)
			rrm.queue.Add(relabeledRulesSyncKeyPrometheusRule)
		},
	})
	if err != nil {
		return nil, fmt.Errorf("failed to add event handler to prometheus rules informer: %w", err)
	}

	go rrm.prometheusRulesInformer.Run(ctx.Done())

	if err := waitForCacheSync(ctx, "RelabeledRulesConfig informer",
		rrm.prometheusRulesInformer.HasSynced,
	); err != nil {
		return nil, err
	}

	rrm.rebuildRules(ctx, relabeledRulesSyncKeyInitial, nil, rrm.relabelConfigHash, false)
	rrm.queue.Add(relabeledRulesSyncKeySecret)
	go rrm.worker(ctx)

	// Poll the named Secret independently of PrometheusRule refreshes.
	go func() {
		ticker := time.NewTicker(alertRelabelConfigPollInterval)
		defer ticker.Stop()
		defer rrm.queue.ShutDown()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				rrm.queue.Add(relabeledRulesSyncKeySecret)
			}
		}
	}()

	return rrm, nil
}

func (rrm *relabeledRulesManager) worker(ctx context.Context) {
	for rrm.processNextWorkItem(ctx) {
	}
}

func (rrm *relabeledRulesManager) processNextWorkItem(ctx context.Context) bool {
	key, quit := rrm.queue.Get()
	if quit {
		return false
	}

	defer rrm.queue.Done(key)

	if err := rrm.sync(ctx, key); err != nil {
		log.Errorf("error syncing relabeled rules: %v", err)
		rrm.queue.AddRateLimited(key)
		return true
	}

	rrm.queue.Forget(key)

	return true
}

func (rrm *relabeledRulesManager) sync(ctx context.Context, key string) error {
	rrm.mu.RLock()
	configs, hash, ready := rrm.relabelConfigs, rrm.relabelConfigHash, rrm.relabelConfigReady
	rrm.mu.RUnlock()

	if key == relabeledRulesSyncKeySecret {
		data, err := rrm.loadRelabelConfigData(ctx)
		if err != nil {
			return err
		}
		nextHash := sha256.Sum256(data)
		if ready && nextHash == hash {
			return nil
		}
		configs, err = parseRelabelConfigs(data)
		if err != nil {
			return err
		}
		hash, ready = nextHash, true
	}

	rrm.rebuildRules(ctx, key, configs, hash, ready)
	return nil
}

func (rrm *relabeledRulesManager) rebuildRules(ctx context.Context, key string, configs []*relabel.Config, hash [sha256.Size]byte, ready bool) {
	alerts, allRuleIDs := rrm.collectAlerts(ctx, configs, ready)

	rrm.mu.Lock()
	rrm.relabelConfigs, rrm.relabelConfigHash, rrm.relabelConfigReady = configs, hash, ready
	rrm.relabeledRules = alerts
	rrm.mu.Unlock()

	log.Infof("Synced %d relabeled rules in memory", len(alerts))

	// GC orphaned ARCs only when triggered by PrometheusRule events or
	// initial sync — secret-only changes cannot create orphans. Cleanup is
	// bounded so a stalled API call cannot block startup or rule-event
	// handling; failures are logged and retried on the next sync. It is
	// also skipped in alert-metrics-only mode, whose service account may
	// not write AlertRelabelConfigs.
	if rrm.orphanedARCCleanup && (key == relabeledRulesSyncKeyPrometheusRule || key == relabeledRulesSyncKeyInitial) {
		gcCtx, cancel := context.WithTimeout(ctx, orphanCleanupTimeout)
		rrm.gcOrphanedARCs(gcCtx, allRuleIDs)
		cancel()
	}
}

func (rrm *relabeledRulesManager) loadRelabelConfigData(ctx context.Context) ([]byte, error) {
	// The secret is fetched with a live get instead of an informer: a get
	// on the named secret keeps the plugin's permissions to a single verb
	// on a single secret.
	getCtx, cancel := context.WithTimeout(ctx, alertRelabelConfigRequestTimeout)
	defer cancel()
	secret, err := rrm.clientset.CoreV1().Secrets(ClusterMonitoringNamespace).Get(getCtx, AlertRelabelConfigSecretName, metav1.GetOptions{})
	if err != nil {
		if errors.IsNotFound(err) {
			return nil, nil
		}

		return nil, fmt.Errorf("failed to get secret %s/%s: %w", ClusterMonitoringNamespace, AlertRelabelConfigSecretName, err)
	}

	configData, ok := secret.Data[AlertRelabelConfigSecretKey]
	if !ok {
		return nil, fmt.Errorf("no config data found in secret %q", AlertRelabelConfigSecretName)
	}

	return configData, nil
}

func parseRelabelConfigs(data []byte) ([]*relabel.Config, error) {
	var raw []*relabel.Config
	if err := yaml.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("failed to unmarshal relabel configs: %w", err)
	}

	configs := make([]*relabel.Config, 0, len(raw))
	for i, config := range raw {
		if config == nil {
			log.Warnf("skipping nil relabel config entry at index %d", i)
			continue
		}
		if config.NameValidationScheme == model.UnsetValidation {
			config.NameValidationScheme = model.UTF8Validation
		}
		if err := config.Validate(model.UTF8Validation); err != nil {
			return nil, fmt.Errorf("invalid relabel config at index %d: %w", i, err)
		}
		configs = append(configs, config)
	}

	return configs, nil
}

func (rrm *relabeledRulesManager) collectAlerts(ctx context.Context, relabelConfigs []*relabel.Config, configReady bool) (map[string]monitoringv1.Rule, map[string]struct{}) {
	alerts := make(map[string]monitoringv1.Rule)
	seenIDs := make(map[string]struct{})

	// Fetch all ARCs once from the informer cache (O(1) per-rule lookup below).
	// This avoids O(n) live API server calls inside the per-rule loop that would
	// cause exponential rate-limit backoff and stale cache data for new rules.
	arcByName := rrm.arcsByName(ctx)

	for _, obj := range rrm.prometheusRulesInformer.GetStore().List() {
		promRule, ok := obj.(*monitoringv1.PrometheusRule)
		if !ok {
			continue
		}

		// Skip deleted rules
		if promRule.DeletionTimestamp != nil {
			continue
		}

		for _, group := range promRule.Spec.Groups {
			for _, rule := range group.Rules {
				// Only process alerting rules (skip recording rules)
				if rule.Alert == "" {
					continue
				}

				// Compute a deterministic id from the rule spec.
				// Do not trust any user-provided value in openshift_io_alert_rule_id since
				// PrometheusRule content (including labels) can be tampered with.
				alertRuleId := alertrule.GetAlertingRuleId(&rule)
				if _, exists := seenIDs[alertRuleId]; exists {
					// A second rule that computes to the same id is ambiguous/unsupported (a "true clone").
					// Don't silently overwrite the first rule in the cache.
					log.Warnf("Duplicate alert rule id %q computed for %s/%s (alert=%q); skipping duplicate", alertRuleId, promRule.Namespace, promRule.Name, rule.Alert)
					continue
				}
				seenIDs[alertRuleId] = struct{}{}

				clonedLabels := make(map[string]string, len(rule.Labels)+5)
				for k, v := range rule.Labels {
					clonedLabels[k] = v
				}
				rule.Labels = clonedLabels

				rule.Labels[managementlabels.AlertNameLabel] = rule.Alert

				if rrm.namespaceManager.IsClusterMonitoringNamespace(promRule.Namespace) {
					if !configReady {
						continue
					}
					lb := labels.NewBuilder(labels.FromMap(rule.Labels))
					keep := relabel.ProcessBuilder(lb, relabelConfigs...)
					if !keep {
						log.Infof("Skipping dropped alert %s from %s/%s", rule.Alert, promRule.Namespace, promRule.Name)
						continue
					}

					rule.Labels = lb.Labels().Map()
				}

				rule.Labels[AlertRuleLabelId] = alertRuleId
				rule.Labels[PrometheusRuleLabelNamespace] = promRule.Namespace
				rule.Labels[PrometheusRuleLabelName] = promRule.Name

				if arName := alertingRuleOwner(promRule); arName != "" {
					rule.Labels[managementlabels.AlertingRuleLabelName] = arName
				}

				ruleManagedBy, relabelConfigManagedBy := rrm.determineManagedBy(promRule, alertRuleId, arcByName)
				if ruleManagedBy != "" {
					rule.Labels[managementlabels.RuleManagedByLabel] = ruleManagedBy
				}
				if relabelConfigManagedBy != "" {
					rule.Labels[managementlabels.RelabelConfigManagedByLabel] = relabelConfigManagedBy
				}

				alerts[alertRuleId] = rule
			}
		}
	}

	log.Debugf("Collected %d alerts", len(alerts))
	return alerts, seenIDs
}

// alertingRuleOwner returns the name of the AlertingRule CR that generated
// this PrometheusRule, or "" if it was not generated by one. Detection is based
// on the ownerReferences set by the alerting-rules-controller.
func alertingRuleOwner(pr *monitoringv1.PrometheusRule) string {
	for _, ref := range pr.OwnerReferences {
		if ref.Kind == "AlertingRule" && ref.Controller != nil && *ref.Controller {
			return ref.Name
		}
	}
	return ""
}

// GetAlertRelabelConfigName builds the AlertRelabelConfig name from a PrometheusRule name and alert rule ID
func GetAlertRelabelConfigName(promRuleName string, alertRuleId string) string {
	return fmt.Sprintf("arc-%s-%s", sanitizeDNSName(promRuleName), shortHash(alertRuleId, 12))
}

// sanitizeDNSName lowercases and replaces invalid chars with '-', trims extra '-'
var multiDash = regexp.MustCompile(`-{2,}`)

func sanitizeDNSName(in string) string {
	if in == "" {
		return ""
	}
	s := strings.ToLower(in)
	// replace any char not [a-z0-9-] with '-'
	out := make([]rune, 0, len(s))
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
			out = append(out, r)
		} else {
			out = append(out, '-')
		}
	}
	// collapse multiple '-' and trim
	res := strings.Trim(multiDash.ReplaceAllString(string(out), "-"), "-")
	if res == "" {
		return "arc"
	}
	return res
}

func shortHash(id string, n int) string {
	sum := sha256.Sum256([]byte(id))
	full := fmt.Sprintf("%x", sum[:])
	if n > len(full) {
		return full
	}
	return full[:n]
}

// arcsByName builds a namespace/name → ARC map from the informer cache.
// Called once per sync cycle so that determineManagedBy can do O(1) lookups
// instead of one live API call per rule.
func (rrm *relabeledRulesManager) arcsByName(ctx context.Context) map[string]*osmv1.AlertRelabelConfig {
	if rrm.alertRelabelConfigs == nil {
		return nil
	}
	arcs, err := rrm.alertRelabelConfigs.List(ctx, "")
	if err != nil {
		log.Errorf("arcsByName: failed to list ARCs from cache: %v", err)
		return nil
	}
	m := make(map[string]*osmv1.AlertRelabelConfig, len(arcs))
	for i := range arcs {
		key := arcs[i].Namespace + "/" + arcs[i].Name
		m[key] = &arcs[i]
	}
	return m
}

// determineManagedBy determines the openshift_io_rule_managed_by and openshift_io_relabel_config_managed_by label values
func (rrm *relabeledRulesManager) determineManagedBy(promRule *monitoringv1.PrometheusRule, alertRuleId string, arcByName map[string]*osmv1.AlertRelabelConfig) (string, string) {
	// Determine ruleManagedBy from PrometheusRule
	var ruleManagedBy string
	// If generated by AlertingRule CRD, do not mark as operator-managed; treat as user-via-platform
	if alertingRuleOwner(promRule) == "" {
		// Prefer operator-managed over GitOps when owner references indicate an operator
		gitOpsManaged, operatorManaged := IsExternallyManagedObject(promRule)
		if operatorManaged {
			ruleManagedBy = managementlabels.ManagedByOperator
		} else if gitOpsManaged {
			ruleManagedBy = managementlabels.ManagedByGitOps
		}
	}

	// Determine relabelConfigManagedBy only for platform rules using the
	// pre-fetched cache map; no live API call is made here.
	isPlatform := rrm.namespaceManager.IsClusterMonitoringNamespace(promRule.Namespace)
	var relabelConfigManagedBy string
	if isPlatform && arcByName != nil {
		arcName := GetAlertRelabelConfigName(promRule.Name, alertRuleId)
		key := promRule.Namespace + "/" + arcName
		if arc, found := arcByName[key]; found {
			if IsManagedByGitOps(arc.Annotations, arc.Labels) {
				relabelConfigManagedBy = managementlabels.ManagedByGitOps
			}
		}
	}

	return ruleManagedBy, relabelConfigManagedBy
}

// DetermineManagedBy determines the managed-by labels for a single PrometheusRule
// alert rule. Callers that have a user-scoped context (e.g. tests) can pass a
// live AlertRelabelConfigInterface; a targeted Get is performed for that one rule.
func DetermineManagedBy(ctx context.Context, alertRelabelConfigs AlertRelabelConfigInterface, namespaceManager NamespaceInterface, promRule *monitoringv1.PrometheusRule, alertRuleId string) (string, string) {
	// Single-rule path: fetch only the specific ARC with RBAC enforcement on the
	// caller's context, then build a one-entry map for determineManagedBy.
	var arcByName map[string]*osmv1.AlertRelabelConfig
	if alertRelabelConfigs != nil && namespaceManager.IsClusterMonitoringNamespace(promRule.Namespace) {
		arcName := GetAlertRelabelConfigName(promRule.Name, alertRuleId)
		arc, found, err := alertRelabelConfigs.Get(ctx, promRule.Namespace, arcName)
		if err == nil && found {
			arcByName = map[string]*osmv1.AlertRelabelConfig{
				promRule.Namespace + "/" + arcName: arc,
			}
		}
	}
	rrm := &relabeledRulesManager{
		alertRelabelConfigs: alertRelabelConfigs,
		namespaceManager:    namespaceManager,
	}
	return rrm.determineManagedBy(promRule, alertRuleId, arcByName)
}

func (rrm *relabeledRulesManager) List(ctx context.Context) []monitoringv1.Rule {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()
	return rrm.copyRules()
}

func (rrm *relabeledRulesManager) copyRules() []monitoringv1.Rule {
	result := make([]monitoringv1.Rule, 0, len(rrm.relabeledRules))
	for _, rule := range rrm.relabeledRules {
		result = append(result, deepCopyRule(rule))
	}

	return result
}

func (rrm *relabeledRulesManager) Get(ctx context.Context, id string) (monitoringv1.Rule, bool) {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	rule, ok := rrm.relabeledRules[id]
	if !ok {
		return monitoringv1.Rule{}, false
	}

	return deepCopyRule(rule), true
}

func deepCopyRule(r monitoringv1.Rule) monitoringv1.Rule {
	cp := r
	if r.Labels != nil {
		cp.Labels = make(map[string]string, len(r.Labels))
		for k, v := range r.Labels {
			cp.Labels[k] = v
		}
	}
	if r.Annotations != nil {
		cp.Annotations = make(map[string]string, len(r.Annotations))
		for k, v := range r.Annotations {
			cp.Annotations[k] = v
		}
	}
	return cp
}

func (rrm *relabeledRulesManager) Snapshot(ctx context.Context) ([]monitoringv1.Rule, []*relabel.Config, error) {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	rules := rrm.copyRules()
	if !rrm.relabelConfigReady {
		return rules, nil, fmt.Errorf("alert relabel configuration has not been read yet")
	}
	return rules, append([]*relabel.Config{}, rrm.relabelConfigs...), nil
}
