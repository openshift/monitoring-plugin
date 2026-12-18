package k8s

import (
	"context"
	"crypto/sha256"
	"fmt"
	"maps"
	"regexp"
	"slices"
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
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/fields"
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

	AlertRelabelConfigSecretName = "alert-relabel-configs"
	AlertRelabelConfigSecretKey  = "config.yaml"

	PrometheusRuleLabelNamespace = "openshift_io_prometheus_rule_namespace"
	PrometheusRuleLabelName      = "openshift_io_prometheus_rule_name"
	AlertRuleLabelId             = "openshift_io_alert_rule_id"

	// In enforcing namespaces the user workload Prometheus replaces this
	// label with the owning namespace; in exempt namespaces it is unchanged.
	userNamespaceLabel = "namespace"

	// AlertRuleDroppedLabel marks cache entries of rules dropped by the alert
	// relabel configs. Dropped entries keep their original labels separately
	// so rule APIs can still resolve the rule's identity.
	AlertRuleDroppedLabel = "openshift_io_alert_rule_dropped"
	AlertRuleDroppedValue = "true"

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
	secretInformer          cache.SharedIndexInformer

	// relabeledRules stores the relabeled rules in memory
	relabeledRules map[string]CachedRule
	relabelConfigs []*relabel.Config
	mu             sync.RWMutex
}

func newRelabeledRulesManager(ctx context.Context, namespaceManager NamespaceInterface, alertRelabelConfigs AlertRelabelConfigInterface, monitoringv1clientset *monitoringv1client.Clientset, clientset *kubernetes.Clientset) (*relabeledRulesManager, error) {
	prometheusRulesInformer := cache.NewSharedIndexInformer(
		prometheusRuleListWatchForAllNamespaces(monitoringv1clientset),
		&monitoringv1.PrometheusRule{},
		resyncPeriod,
		cache.Indexers{},
	)

	secretInformer := cache.NewSharedIndexInformer(
		alertRelabelConfigSecretListWatch(clientset, ClusterMonitoringNamespace),
		&corev1.Secret{},
		resyncPeriod,
		cache.Indexers{},
	)

	queue := workqueue.NewTypedRateLimitingQueueWithConfig(
		workqueue.NewTypedItemExponentialFailureRateLimiter[string](queueBaseDelay, queueMaxDelay),
		workqueue.TypedRateLimitingQueueConfig[string]{Name: "relabeled-rules"},
	)

	rrm := &relabeledRulesManager{
		queue:                   queue,
		namespaceManager:        namespaceManager,
		alertRelabelConfigs:     alertRelabelConfigs,
		prometheusRulesInformer: prometheusRulesInformer,
		secretInformer:          secretInformer,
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

	_, err = rrm.secretInformer.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc: func(obj interface{}) {
			rrm.queue.Add(relabeledRulesSyncKeySecret)
		},
		UpdateFunc: func(oldObj interface{}, newObj interface{}) {
			rrm.queue.Add(relabeledRulesSyncKeySecret)
		},
		DeleteFunc: func(obj interface{}) {
			rrm.queue.Add(relabeledRulesSyncKeySecret)
		},
	})
	if err != nil {
		return nil, fmt.Errorf("failed to add event handler to secret informer: %w", err)
	}

	go rrm.prometheusRulesInformer.Run(ctx.Done())
	go rrm.secretInformer.Run(ctx.Done())

	if !cache.WaitForNamedCacheSync("RelabeledRulesConfig informer", ctx.Done(),
		rrm.prometheusRulesInformer.HasSynced,
		rrm.secretInformer.HasSynced,
	) {
		return nil, fmt.Errorf("failed to sync RelabeledRulesConfig informer")
	}

	if err := rrm.sync(ctx, relabeledRulesSyncKeyInitial); err != nil {
		return nil, fmt.Errorf("initial relabeled rules sync failed: %w", err)
	}

	go rrm.worker(ctx)

	return rrm, nil
}

func alertRelabelConfigSecretListWatch(clientset *kubernetes.Clientset, namespace string) *cache.ListWatch {
	return cache.NewListWatchFromClient(
		clientset.CoreV1().RESTClient(),
		"secrets",
		namespace,
		fields.OneTermEqualSelector("metadata.name", AlertRelabelConfigSecretName),
	)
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
	relabelConfigs, err := rrm.loadRelabelConfigs()
	if err != nil {
		return fmt.Errorf("failed to load relabel configs: %w", err)
	}

	alerts, allRuleIDs := rrm.collectAlerts(ctx, relabelConfigs)

	rrm.mu.Lock()
	rrm.relabelConfigs = relabelConfigs
	rrm.relabeledRules = alerts
	rrm.mu.Unlock()

	log.Infof("Synced %d relabeled rules in memory", len(alerts))

	// GC orphaned ARCs and reconcile their ID stamps only when triggered by
	// PrometheusRule events or initial sync — secret-only changes cannot
	// create orphans, and stamps track rule CR labels, not the secret.
	if key == relabeledRulesSyncKeyPrometheusRule || key == relabeledRulesSyncKeyInitial {
		rrm.gcOrphanedARCs(ctx, allRuleIDs)
		rrm.reconcileARCStamps(ctx)
	}

	// Foreign-stamp conflicts can appear from either side of the race the
	// drop-time check leaves open: a new foreign ARC (observed through the
	// merged secret) or a peer rule edit (PrometheusRule events). The
	// audit therefore runs on every sync.
	rrm.auditForeignIDStamps(ctx)

	return nil
}

func (rrm *relabeledRulesManager) loadRelabelConfigs() ([]*relabel.Config, error) {
	storeKey := fmt.Sprintf("%s/%s", ClusterMonitoringNamespace, AlertRelabelConfigSecretName)
	obj, exists, err := rrm.secretInformer.GetStore().GetByKey(storeKey)
	if err != nil {
		return nil, fmt.Errorf("failed to get secret from store: %w", err)
	}
	if !exists {
		log.Infof("Alert relabel config secret %q not found", storeKey)
		return nil, nil
	}

	secret, ok := obj.(*corev1.Secret)
	if !ok {
		return nil, fmt.Errorf("unexpected object type in secret store: %T", obj)
	}

	configData, ok := secret.Data[AlertRelabelConfigSecretKey]
	if !ok {
		return nil, fmt.Errorf("no config data found in secret %q", AlertRelabelConfigSecretName)
	}

	var raw []*relabel.Config
	if err := yaml.Unmarshal(configData, &raw); err != nil {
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

	log.Infof("Loaded %d relabel configs from secret %s", len(configs), storeKey)
	return configs, nil
}

// EffectiveRuleLabels applies rule-level overrides to inherited group labels.
func EffectiveRuleLabels(groupLabels, ruleLabels map[string]string) map[string]string {
	effective := make(map[string]string, len(groupLabels)+len(ruleLabels))
	maps.Copy(effective, groupLabels)
	maps.Copy(effective, ruleLabels)
	return effective
}

func (rrm *relabeledRulesManager) collectAlerts(ctx context.Context, relabelConfigs []*relabel.Config) (map[string]CachedRule, map[string]struct{}) {
	alerts := make(map[string]CachedRule)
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

		isPlatform := rrm.namespaceManager.IsClusterMonitoringNamespace(promRule.Namespace)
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
				cached, duplicate := alerts[alertRuleId]
				if duplicate && !isPlatform && cached.UserWorkload {
					// User copies share one entry so ambiguous ownership is rejected.
					cached.PrometheusRuleFiles = append(cached.PrometheusRuleFiles, prometheusRuleFileName(promRule))
					alerts[alertRuleId] = cached
					log.Debugf("Alert rule id %q computed for %s/%s (alert=%q); recording an additional PrometheusRule file", alertRuleId, promRule.Namespace, promRule.Name, rule.Alert)
					continue
				}
				seenIDs[alertRuleId] = struct{}{}

				// Keep the persisted ID based on the CR rule alone, but match and
				// relabel the labels Prometheus serves, including group defaults.
				specLabels := maps.Clone(rule.Labels)
				original := EffectiveRuleLabels(group.Labels, rule.Labels)
				rule.Labels = maps.Clone(original)
				if !isPlatform {
					delete(rule.Labels, userNamespaceLabel)
				}

				// Do not trust any user-provided dropped marker, for the same
				// reason as the alert rule id above.
				delete(rule.Labels, AlertRuleDroppedLabel)

				rule.Labels[managementlabels.AlertNameLabel] = rule.Alert

				if isPlatform {
					lb := labels.NewBuilder(labels.FromMap(rule.Labels))
					keep := relabel.ProcessBuilder(lb, relabelConfigs...)
					if !keep {
						// Retain dropped rules with a marker so rule APIs can
						// still resolve their identity. Alert-facing consumers
						// exclude them via List. Their labels keep the effect
						// of the non-Drop relabel actions (for example ARC
						// overrides), so overrides survive a disable.
						rule.Labels = relabelWithoutDrop(rule.Labels, relabelConfigs)
						rule.Labels[AlertRuleDroppedLabel] = AlertRuleDroppedValue
						log.Infof("Caching dropped alert %s from %s/%s", rule.Alert, promRule.Namespace, promRule.Name)
					} else {
						rule.Labels = lb.Labels().Map()
						// A Replace action must not mark a retained rule as dropped.
						delete(rule.Labels, AlertRuleDroppedLabel)
					}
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

				entry := CachedRule{Rule: rule, OriginalLabels: original, SpecLabels: specLabels, UserWorkload: !isPlatform, PrometheusRuleFiles: []string{prometheusRuleFileName(promRule)}}
				if duplicate {
					// Platform copies can inherit different group labels and relabel differently.
					userCopy := -1
					if entry.UserWorkload {
						userCopy = slices.IndexFunc(cached.fileCopies, func(copy CachedRule) bool { return copy.UserWorkload })
					}
					if userCopy >= 0 {
						cached.fileCopies[userCopy].PrometheusRuleFiles = append(cached.fileCopies[userCopy].PrometheusRuleFiles, entry.PrometheusRuleFiles...)
					} else {
						cached.fileCopies = append(cached.fileCopies, entry)
					}
					alerts[alertRuleId] = cached
				} else {
					alerts[alertRuleId] = entry
				}
			}
		}
	}

	log.Debugf("Collected %d alerts", len(alerts))
	return alerts, seenIDs
}

// relabelWithoutDrop applies configs to ruleLabels while ignoring Drop
// actions. A rule dropped by its disable stamp still receives the label
// changes of the remaining actions, so overrides such as ARC severity
// edits survive while the rule is disabled. Keep actions are ignored too:
// the caller keeps the rule resolvable, and configs preceding a Keep that
// would discard the rule must still apply.
func relabelWithoutDrop(ruleLabels map[string]string, configs []*relabel.Config) map[string]string {
	keptConfigs := slices.DeleteFunc(slices.Clone(configs), func(cfg *relabel.Config) bool {
		return IsRelabelFilter(cfg.Action)
	})
	lb := labels.NewBuilder(labels.FromMap(ruleLabels))
	relabel.ProcessBuilder(lb, keptConfigs...)
	return lb.Labels().Map()
}

// prometheusRuleFileName returns the rule-file name the prometheus-operator
// generates for a PrometheusRule: "<namespace>-<name>-<uid>.yaml". Prometheus
// reports it as each group's file, tying served rules to their source CR.
func prometheusRuleFileName(pr *monitoringv1.PrometheusRule) string {
	return fmt.Sprintf("%s-%s-%s.yaml", pr.Namespace, pr.Name, string(pr.UID))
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

// IsDroppedRule reports whether the cached rule was dropped by the alert
// relabel configs. Dropped entries are retained in the cache with their
// original labels and the dropped marker.
func IsDroppedRule(ruleLabels map[string]string) bool {
	return ruleLabels[AlertRuleDroppedLabel] == AlertRuleDroppedValue
}

// List retrieves the relabeled rules retained by the alert relabel configs.
// Dropped rules are excluded; use Snapshot for rule APIs that
// need to resolve dropped rules too.
func (rrm *relabeledRulesManager) List(ctx context.Context) []monitoringv1.Rule {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	result := make([]monitoringv1.Rule, 0, len(rrm.relabeledRules))
	appendRule := func(rule CachedRule) {
		if IsDroppedRule(rule.Labels) {
			return
		}
		result = append(result, alertFacingRule(rule))
	}
	for _, rule := range rrm.relabeledRules {
		appendRule(rule)
		for _, copy := range rule.fileCopies {
			appendRule(copy)
		}
	}

	return result
}

func (rrm *relabeledRulesManager) Snapshot(ctx context.Context) ([]CachedRule, []*relabel.Config) {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	result := make([]CachedRule, 0, len(rrm.relabeledRules))
	appendCopy := func(rule CachedRule, sharedAcrossSources bool) {
		rule.Rule = deepCopyRule(rule.Rule)
		if sharedAcrossSources {
			// ID-based mutations cannot distinguish the two sources.
			delete(rule.Labels, AlertRuleLabelId)
		}
		rule.OriginalLabels = maps.Clone(rule.OriginalLabels)
		rule.PrometheusRuleFiles = slices.Clone(rule.PrometheusRuleFiles)
		rule.SpecLabels = maps.Clone(rule.SpecLabels)
		rule.fileCopies = nil
		result = append(result, rule)
	}
	for _, rule := range rrm.relabeledRules {
		sharedAcrossSources := slices.ContainsFunc(rule.fileCopies, func(copy CachedRule) bool {
			return copy.UserWorkload != rule.UserWorkload
		})
		appendCopy(rule, sharedAcrossSources)
		for _, copy := range rule.fileCopies {
			appendCopy(copy, sharedAcrossSources)
		}
	}

	return result, append([]*relabel.Config(nil), rrm.relabelConfigs...)
}

func (rrm *relabeledRulesManager) Get(ctx context.Context, id string) (monitoringv1.Rule, bool) {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	rule, ok := rrm.relabeledRules[id]
	if !ok {
		return monitoringv1.Rule{}, false
	}

	return deepCopyRule(rule.Rule), true
}

// GetForSource includes dropped copies for stamped-alert fallback lookup.
func (rrm *relabeledRulesManager) GetForSource(ctx context.Context, id, source string) (monitoringv1.Rule, bool) {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	rule, ok := rrm.relabeledRules[id]
	if !ok {
		return monitoringv1.Rule{}, false
	}
	matches := func(candidate CachedRule) bool {
		if source == "" {
			return true
		}
		return source == AlertSourceUser && candidate.UserWorkload ||
			source == AlertSourcePlatform && !candidate.UserWorkload
	}
	if matches(rule) {
		return alertFacingRule(rule), true
	}
	for _, copy := range rule.fileCopies {
		if matches(copy) {
			return alertFacingRule(copy), true
		}
	}
	return monitoringv1.Rule{}, false
}

func alertFacingRule(rule CachedRule) monitoringv1.Rule {
	copy := deepCopyRule(rule.Rule)
	if copy.Labels == nil {
		copy.Labels = map[string]string{}
	}
	if rule.UserWorkload {
		copy.Labels[AlertSourceLabel] = AlertSourceUser
		if authored, ok := rule.OriginalLabels[userNamespaceLabel]; ok {
			copy.Labels[userNamespaceLabel] = authored
		}
	} else {
		copy.Labels[AlertSourceLabel] = AlertSourcePlatform
	}
	return copy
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

func (rrm *relabeledRulesManager) Config() []*relabel.Config {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	return append([]*relabel.Config{}, rrm.relabelConfigs...)
}
