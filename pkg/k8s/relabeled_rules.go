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

	// AlertRuleDroppedLabel marks cache entries of rules dropped by the alert
	// relabel configs. Dropped entries keep their original (pre-relabel)
	// labels so rule APIs can still resolve the rule's identity.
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

	var promRules []*monitoringv1.PrometheusRule
	for _, obj := range rrm.prometheusRulesInformer.GetStore().List() {
		promRule, ok := obj.(*monitoringv1.PrometheusRule)
		if ok && promRule.DeletionTimestamp == nil {
			promRules = append(promRules, promRule)
		}
	}

	// Select the same representative and all its metadata regardless of informer
	// map order. Sort copied slices to leave the informer objects untouched.
	slices.SortFunc(promRules, func(a, b *monitoringv1.PrometheusRule) int {
		if c := strings.Compare(a.Namespace, b.Namespace); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})

	for _, promRule := range promRules {
		isPlatform := rrm.namespaceManager.IsClusterMonitoringNamespace(promRule.Namespace)
		groups := slices.Clone(promRule.Spec.Groups)
		slices.SortStableFunc(groups, func(a, b monitoringv1.RuleGroup) int {
			return strings.Compare(a.Name, b.Name)
		})
		for _, group := range groups {
			for _, rule := range group.Rules {
				// Only process alerting rules (skip recording rules)
				if rule.Alert == "" {
					continue
				}

				// Compute a deterministic id from the rule spec.
				// Do not trust any user-provided value in openshift_io_alert_rule_id since
				// PrometheusRule content (including labels) can be tampered with.
				alertRuleId := alertrule.GetAlertingRuleId(&rule)
				thisOriginal := EffectiveRuleLabels(group.Labels, rule.Labels)
				if cached, ok := alerts[alertRuleId]; ok {
					// The same rule content defined in several PrometheusRules computes
					// to the same id ("true clone"). Record this copy's provenance and
					// its file so every live copy served by Prometheus resolves to the
					// shared id; files of stale or replaced CRs are still rejected by
					// the rules API.
					cached.Origins = append(cached.Origins, RuleOrigin{
						PrometheusRuleNamespace: promRule.Namespace,
						PrometheusRuleName:      promRule.Name,
						GroupName:               group.Name,
						EffectiveLabels:         maps.Clone(thisOriginal),
					})
					cached.PrometheusRuleFiles = append(cached.PrometheusRuleFiles, prometheusRuleFileName(promRule))
					if !maps.Equal(cached.OriginalLabels, thisOriginal) {
						// The content ID excludes group defaults, so copies with
						// different group labels share the ID while no longer being
						// interchangeable. Keep the per-origin labels for provenance
						// and stop treating the entry as a write target: an ID-scoped
						// change cannot safely represent their different labels.
						cached.AmbiguousClone = true
						log.Warnf("Alert rule id %q computed for %s/%s (alert=%q) matches another copy with different effective labels; marking the shared entry unmanaged", alertRuleId, promRule.Namespace, promRule.Name, rule.Alert)
					}
					alerts[alertRuleId] = cached
					log.Debugf("Alert rule id %q computed for %s/%s (alert=%q); recording an additional PrometheusRule file", alertRuleId, promRule.Namespace, promRule.Name, rule.Alert)
					continue
				}
				seenIDs[alertRuleId] = struct{}{}

				// Keep the persisted ID based on the CR rule alone, but match and
				// relabel the labels Prometheus serves, including group defaults.
				original := thisOriginal
				rule.Labels = maps.Clone(original)

				// Do not trust any user-provided dropped marker, for the same
				// reason as the alert rule id above.
				delete(rule.Labels, AlertRuleDroppedLabel)

				rule.Labels[managementlabels.AlertNameLabel] = rule.Alert

				if isPlatform {
					lb := labels.NewBuilder(labels.FromMap(rule.Labels))
					keep := relabel.ProcessBuilder(lb, relabelConfigs...)
					if !keep {
						// Retain dropped rules with their original labels plus a
						// marker so rule APIs can still resolve their identity.
						// Alert-facing consumers exclude them via List. Labels
						// stay pre-relabel on purpose: overrides from steps
						// before the drop would otherwise appear and disappear
						// with the drop state, making the drop look like it
						// changed the rule; restore reapplies the full chain.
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

				alerts[alertRuleId] = CachedRule{
					Rule:           rule,
					OriginalLabels: original,
					UserWorkload:   !isPlatform,
					Origins: []RuleOrigin{{
						PrometheusRuleNamespace: promRule.Namespace,
						PrometheusRuleName:      promRule.Name,
						GroupName:               group.Name,
						EffectiveLabels:         maps.Clone(original),
					}},
					PrometheusRuleFiles: []string{prometheusRuleFileName(promRule)},
				}
			}
		}
	}

	// Origins are already ordered by namespace, name and group.
	for id, cached := range alerts {
		slices.Sort(cached.PrometheusRuleFiles)
		alerts[id] = cached
	}

	log.Debugf("Collected %d alerts", len(alerts))
	return alerts, seenIDs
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

// IsRuleIDDrop distinguishes an ID Drop from a Drop on other labels.
func IsRuleIDDrop(config osmv1.RelabelConfig, ruleID string) bool {
	return config.Action == "Drop" &&
		len(config.SourceLabels) == 1 && config.SourceLabels[0] == AlertRuleLabelId &&
		config.Regex == regexp.QuoteMeta(ruleID)
}

// List retrieves the relabeled rules retained by the alert relabel configs.
// Dropped rules are excluded; use Snapshot for rule APIs that
// need to resolve dropped rules too.
func (rrm *relabeledRulesManager) List(ctx context.Context) []monitoringv1.Rule {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	result := make([]monitoringv1.Rule, 0, len(rrm.relabeledRules))
	for _, rule := range rrm.relabeledRules {
		if IsDroppedRule(rule.Labels) {
			continue
		}
		result = append(result, deepCopyRule(rule.Rule))
	}

	return result
}

func (rrm *relabeledRulesManager) Snapshot(ctx context.Context) ([]CachedRule, []*relabel.Config) {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	result := make([]CachedRule, 0, len(rrm.relabeledRules))
	for _, rule := range rrm.relabeledRules {
		rule.Rule = deepCopyRule(rule.Rule)
		rule.OriginalLabels = maps.Clone(rule.OriginalLabels)
		rule.PrometheusRuleFiles = slices.Clone(rule.PrometheusRuleFiles)
		rule.Origins = copyOrigins(rule.Origins)
		result = append(result, rule)
	}

	return result, append([]*relabel.Config(nil), rrm.relabelConfigs...)
}

// copyOrigins deep-copies per-origin provenance so cache readers cannot
// mutate the collected entries.
func copyOrigins(origins []RuleOrigin) []RuleOrigin {
	if origins == nil {
		return nil
	}
	out := make([]RuleOrigin, 0, len(origins))
	for _, o := range origins {
		o.EffectiveLabels = maps.Clone(o.EffectiveLabels)
		out = append(out, o)
	}
	return out
}

// GetEntry returns the cached rule entry for a given id; see
// RelabeledRulesInterface.
func (rrm *relabeledRulesManager) GetEntry(ctx context.Context, id string) (CachedRule, bool) {
	rrm.mu.RLock()
	defer rrm.mu.RUnlock()

	entry, ok := rrm.relabeledRules[id]
	if !ok {
		return CachedRule{}, false
	}

	return CachedRule{
		Rule:                deepCopyRule(entry.Rule),
		OriginalLabels:      maps.Clone(entry.OriginalLabels),
		UserWorkload:        entry.UserWorkload,
		Origins:             copyOrigins(entry.Origins),
		AmbiguousClone:      entry.AmbiguousClone,
		PrometheusRuleFiles: slices.Clone(entry.PrometheusRuleFiles),
	}, true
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
