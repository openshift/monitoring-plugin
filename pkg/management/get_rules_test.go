package management_test

import (
	"context"
	"fmt"
	"maps"
	"strings"
	"testing"
	"time"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/stretchr/testify/require"
	"k8s.io/apimachinery/pkg/util/intstr"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/management"
	"github.com/openshift/monitoring-plugin/pkg/management/testutils"
	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// grFixture builds a management client with a PrometheusAlerts mock returning
// the given groups and a RelabeledRules mock returning the given configs/rules.
type grFixture struct {
	groups                  []k8s.PrometheusRuleGroup
	relabelRules            []monitoringv1.Rule
	relabelConfig           []*relabel.Config
	originalLabelsByID      map[string]map[string]string
	userWorkloadByID        map[string]bool
	prometheusRuleFilesByID map[string][]string
	originsByID             map[string][]k8s.RuleOrigin
}

func (f grFixture) client(t *testing.T) management.Client {
	t.Helper()
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchRulesFunc: func(_ context.Context, _ k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
					return f.groups, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				SnapshotRules:           f.relabelRules,
				UserWorkloadByID:        f.userWorkloadByID,
				OriginalLabelsByID:      f.originalLabelsByID,
				PrometheusRuleFilesByID: f.prometheusRuleFilesByID,
				OriginsByID:             f.originsByID,
				ConfigFunc:              func() []*relabel.Config { return f.relabelConfig },
			}
		},
	}
	return management.New(context.Background(), mockK8s)
}

// originFor builds the provenance fixture for a cached rule collected from
// the given group of a PrometheusRule, with its effective labels.
func originFor(group string, labels map[string]string) []k8s.RuleOrigin {
	return []k8s.RuleOrigin{{GroupName: group, EffectiveLabels: labels}}
}

// threeAlertGroup returns a rule group containing one alerting rule with
// firing Alert1, pending Alert2, and inactive Alert3.
func threeAlertGroup() []k8s.PrometheusRuleGroup {
	return []k8s.PrometheusRuleGroup{
		{
			Name: "group-a",
			Rules: []k8s.Rule{
				&k8s.AlertingRule{
					Name: "rule-a",
					Type: k8s.RuleTypeAlerting,
					Alerts: []k8s.PrometheusRuleAlert{
						{State: "firing", Labels: map[string]string{"alertname": "Alert1", "severity": "warning"}},
						{State: "pending", Labels: map[string]string{"alertname": "Alert2", "severity": "critical"}},
						{State: "inactive", Labels: map[string]string{"alertname": "Alert3", "severity": "warning"}},
					},
				},
			},
		},
	}
}

func dropAlert2ReplaceAlert1Severity() []*relabel.Config {
	return []*relabel.Config{
		{
			SourceLabels:         model.LabelNames{"alertname"},
			Regex:                relabel.MustNewRegexp("Alert2"),
			Action:               relabel.Drop,
			NameValidationScheme: model.UTF8Validation,
		},
		{
			SourceLabels:         model.LabelNames{"alertname"},
			Regex:                relabel.MustNewRegexp("Alert1"),
			TargetLabel:          "severity",
			Replacement:          "critical",
			Action:               relabel.Replace,
			NameValidationScheme: model.UTF8Validation,
		},
	}
}

func TestEnrichRules_AlertingRuleEnabled(t *testing.T) {
	stamp := relabel.DefaultRelabelConfig
	stamp.NameValidationScheme = model.UTF8Validation
	stamp.SourceLabels = model.LabelNames{"alertname", "severity"}
	stamp.Regex = relabel.MustNewRegexp("TestAlert;warning")
	stamp.TargetLabel = k8s.AlertRuleLabelId
	stamp.Replacement = "test-rule-id"
	drop := relabel.DefaultRelabelConfig
	drop.Action = relabel.Drop
	drop.SourceLabels = model.LabelNames{k8s.AlertRuleLabelId}
	drop.Regex = relabel.MustNewRegexp("test-rule-id")
	replace := relabel.DefaultRelabelConfig
	replace.NameValidationScheme = model.UTF8Validation
	replace.TargetLabel = "severity"
	replace.Replacement = "critical"
	keep := relabel.DefaultRelabelConfig
	keep.Action = relabel.Keep
	keep.SourceLabels = model.LabelNames{"alertname"}
	keep.Regex = relabel.MustNewRegexp("OtherAlert")
	appendSeverity := replace
	appendSeverity.SourceLabels = model.LabelNames{"severity"}
	appendSeverity.Replacement = "${1}-changed"
	dropTwiceRelabeled := drop
	dropTwiceRelabeled.SourceLabels = model.LabelNames{"severity"}
	dropTwiceRelabeled.Regex = relabel.MustNewRegexp("warning-changed-changed")
	dropBySource := drop
	dropBySource.SourceLabels = model.LabelNames{k8s.AlertSourceLabel}
	dropBySource.Regex = relabel.MustNewRegexp(k8s.AlertSourcePlatform)

	for _, tc := range []struct {
		name         string
		source       string
		state        string
		configs      []*relabel.Config
		cachedLabels map[string]string
		enabled      bool
	}{
		{name: "no configs", enabled: true},
		{name: "inactive dropped rule", state: "inactive", configs: []*relabel.Config{&stamp, &drop}},
		{name: "pending dropped rule", state: "pending", configs: []*relabel.Config{&stamp, &drop}},
		{name: "firing dropped rule", state: "firing", configs: []*relabel.Config{&stamp, &drop}},
		{name: "platform dropped rule", source: k8s.AlertSourcePlatform, configs: []*relabel.Config{&stamp, &drop}},
		{name: "user workload ignores platform drop", source: k8s.AlertSourceUser, configs: []*relabel.Config{&stamp, &drop}, enabled: true},
		{name: "restored rule", configs: []*relabel.Config{&stamp}, enabled: true},
		{name: "nonmatching drop", configs: []*relabel.Config{&drop}, enabled: true},
		{name: "labels evaluated in config order", configs: []*relabel.Config{&replace, &stamp, &drop}, enabled: true},
		{name: "keep rejects rule", configs: []*relabel.Config{&keep}},
		{name: "user workload ignores platform keep", source: k8s.AlertSourceUser, configs: []*relabel.Config{&keep}, enabled: true},
		{name: "plugin source is not a relabel input", source: k8s.AlertSourcePlatform, configs: []*relabel.Config{&dropBySource}, enabled: true},
		{
			name:         "status evaluated before cache enrichment",
			configs:      []*relabel.Config{&appendSeverity, &dropTwiceRelabeled},
			cachedLabels: map[string]string{"severity": "warning-changed"},
			enabled:      true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			original := &k8s.AlertingRule{
				Name:  "TestAlert",
				Type:  k8s.RuleTypeAlerting,
				State: tc.state,
				Query: "up == 0",
				Labels: map[string]string{
					"severity":           "warning",
					k8s.AlertSourceLabel: tc.source,
				},
			}
			originalLabels := maps.Clone(original.Labels)
			if tc.state == "pending" || tc.state == "firing" {
				alertLabels := maps.Clone(original.Labels)
				alertLabels["alertname"] = original.Name
				original.Alerts = []k8s.PrometheusRuleAlert{{
					State: tc.state, Labels: alertLabels,
				}}
			}
			fixture := grFixture{
				groups: []k8s.PrometheusRuleGroup{{
					Name:  "group-a",
					Rules: []k8s.Rule{original},
				}},
				relabelConfig: tc.configs,
			}
			expectedLabels := originalLabels
			if tc.cachedLabels != nil {
				fixture.originalLabelsByID = map[string]map[string]string{"test-rule-id": originalLabels}
				fixture.originsByID = map[string][]k8s.RuleOrigin{"test-rule-id": originFor("group-a", originalLabels)}
				tc.cachedLabels[k8s.AlertRuleLabelId] = "test-rule-id"
				fixture.relabelRules = []monitoringv1.Rule{{
					Alert: original.Name, Expr: intstr.FromString("up == 0"), Labels: tc.cachedLabels,
				}}
				expectedLabels = tc.cachedLabels
			}
			groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			require.Len(t, groups[0].Rules, 1)
			rule := groups[0].Rules[0].(*k8s.AlertingRule)
			require.Equal(t, tc.enabled, rule.AlertingRuleEnabled)
			require.NotNil(t, rule.Alerts)
			require.Empty(t, rule.Alerts)
			require.Equal(t, expectedLabels, rule.Labels)
			require.Equal(t, originalLabels, original.Labels, "input labels must not be mutated")
			require.False(t, original.AlertingRuleEnabled, "input rule must not be mutated")
		})
	}
}

// TestEnrichRules_UncachedRuleDoesNotBorrowSameNameIdentity covers cache
// identity matching in findRelabeledMatch. A rule that shares the alertname
// of a cached rule but is missing from the cache itself (dropped, or not
// synced yet) must not take the cached rule's labels or ID, and the dedup
// must not hide either rule.
func TestEnrichRules_UncachedRuleDoesNotBorrowSameNameIdentity(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")
	cachedExpr := `up{namespace="openshift-a"} == 0`
	uncachedExpr := `up{namespace="openshift-b"} == 0`

	// The cache as collectAlerts builds it today: only the enabled rule.
	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString(cachedExpr),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "id-cached",
			k8s.PrometheusRuleLabelNamespace: "openshift-a",
			k8s.PrometheusRuleLabelName:      "rules",
		},
	}

	promRule := func(expr string) *k8s.AlertingRule {
		return &k8s.AlertingRule{
			Name:     alertName,
			Type:     k8s.RuleTypeAlerting,
			Query:    expr,
			Duration: 300,
			State:    "inactive",
			Labels: map[string]string{
				"severity":           "warning",
				k8s.AlertSourceLabel: k8s.AlertSourcePlatform,
			},
		}
	}

	for _, tc := range []struct {
		name  string
		order []string
	}{
		{name: "uncached rule served first", order: []string{uncachedExpr, cachedExpr}},
		{name: "uncached rule served second", order: []string{cachedExpr, uncachedExpr}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rules := make([]k8s.Rule, 0, len(tc.order))
			for _, expr := range tc.order {
				rule := promRule(expr)
				if expr == uncachedExpr {
					rule.Labels[k8s.AlertRuleLabelId] = "id-cached"
				}
				rules = append(rules, rule)
			}
			fixture := grFixture{
				groups:       []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: rules}},
				relabelRules: []monitoringv1.Rule{cached},
				originsByID: map[string][]k8s.RuleOrigin{
					"id-cached": originFor("group-a", map[string]string{"severity": "warning"}),
				},
			}

			groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			require.Len(t, groups[0].Rules, 2, "both same-name rules must be listed")

			byQuery := make(map[string]*k8s.AlertingRule, 2)
			for _, entry := range groups[0].Rules {
				rule := entry.(*k8s.AlertingRule)
				byQuery[rule.Query] = rule
			}

			// The cached rule is still enriched with its own identity.
			require.Contains(t, byQuery, cachedExpr)
			require.Equal(t, "id-cached", byQuery[cachedExpr].Labels[k8s.AlertRuleLabelId])
			require.Equal(t, "openshift-a", byQuery[cachedExpr].Labels[k8s.PrometheusRuleLabelNamespace])

			// The uncached rule must not borrow it.
			require.Contains(t, byQuery, uncachedExpr)
			require.NotContains(t, byQuery[uncachedExpr].Labels, k8s.AlertRuleLabelId)
			require.NotEqual(t, "openshift-a", byQuery[uncachedExpr].Labels[k8s.PrometheusRuleLabelNamespace])
		})
	}
}

func TestEnrichRules_LabelDropWithPartialCache(t *testing.T) {
	const id = "storage-id"
	drop := relabel.DefaultRelabelConfig
	drop.Action = relabel.LabelDrop
	drop.Regex = relabel.MustNewRegexp("team")
	served := func(team string) *k8s.AlertingRule {
		return &k8s.AlertingRule{Name: "Foo", Query: "up", Labels: map[string]string{"team": team, k8s.AlertSourceLabel: k8s.AlertSourcePlatform}}
	}
	f := grFixture{
		groups:             []k8s.PrometheusRuleGroup{{Rules: []k8s.Rule{served("network"), served("storage")}}},
		relabelRules:       []monitoringv1.Rule{{Alert: "Foo", Expr: intstr.FromString("up"), Labels: map[string]string{k8s.AlertRuleLabelId: id}}},
		relabelConfig:      []*relabel.Config{&drop},
		originalLabelsByID: map[string]map[string]string{id: {"team": "storage"}},
		originsByID:        map[string][]k8s.RuleOrigin{id: originFor("", map[string]string{"team": "storage"})},
	}
	groups, _, err := f.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 2)
	require.NotContains(t, groups[0].Rules[0].(*k8s.AlertingRule).Labels, k8s.AlertRuleLabelId)
	cached := groups[0].Rules[1].(*k8s.AlertingRule)
	require.Equal(t, id, cached.Labels[k8s.AlertRuleLabelId])
	require.NotContains(t, cached.Labels, "team")
}

// TestEnrichRules_UncachedRuleDoesNotBorrowSameExprIdentity covers rules that
// share alertname, expression, and duration but differ in labels. Relabeling
// drops one and retains the other, so the cache holds only the retained rule.
// The dropped rule must not borrow the retained rule's cached identity, and
// the dedup must not hide either rule.
func TestEnrichRules_UncachedRuleDoesNotBorrowSameExprIdentity(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	dropCritical := []*relabel.Config{{
		SourceLabels:         model.LabelNames{"severity"},
		Regex:                relabel.MustNewRegexp("critical"),
		Action:               relabel.Drop,
		NameValidationScheme: model.UTF8Validation,
	}}

	// The cache as collectAlerts builds it: only the retained warning rule.
	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "id-warning",
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      "rules",
		},
	}

	promRule := func(severity string) *k8s.AlertingRule {
		return &k8s.AlertingRule{
			Name:     alertName,
			Type:     k8s.RuleTypeAlerting,
			Query:    "up == 0",
			Duration: 300,
			State:    "inactive",
			Labels: map[string]string{
				"severity":           severity,
				k8s.AlertSourceLabel: k8s.AlertSourcePlatform,
			},
		}
	}

	for _, tc := range []struct {
		name  string
		order []string
	}{
		{name: "dropped rule served first", order: []string{"critical", "warning"}},
		{name: "dropped rule served second", order: []string{"warning", "critical"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rules := make([]k8s.Rule, 0, len(tc.order))
			for _, severity := range tc.order {
				rules = append(rules, promRule(severity))
			}
			fixture := grFixture{
				groups:        []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: rules}},
				relabelRules:  []monitoringv1.Rule{cached},
				relabelConfig: dropCritical,
				originsByID: map[string][]k8s.RuleOrigin{
					"id-warning": originFor("group-a", map[string]string{"severity": "warning"}),
				},
			}

			groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			require.Len(t, groups[0].Rules, 2, "both same-name rules must be listed")

			bySeverity := make(map[string]*k8s.AlertingRule, 2)
			for _, entry := range groups[0].Rules {
				rule := entry.(*k8s.AlertingRule)
				bySeverity[rule.Labels["severity"]] = rule
			}

			// The retained rule is enriched with its own identity.
			require.Contains(t, bySeverity, "warning")
			require.Equal(t, "id-warning", bySeverity["warning"].Labels[k8s.AlertRuleLabelId])
			require.True(t, bySeverity["warning"].AlertingRuleEnabled)

			// The dropped rule must not borrow it.
			require.Contains(t, bySeverity, "critical")
			require.NotEqual(t, "id-warning", bySeverity["critical"].Labels[k8s.AlertRuleLabelId])
			require.NotEqual(t, "openshift-monitoring", bySeverity["critical"].Labels[k8s.PrometheusRuleLabelNamespace])
			require.False(t, bySeverity["critical"].AlertingRuleEnabled)
		})
	}
}

// TestEnrichRules_UserRuleWithEnforcedNamespaceMatchesCache covers the user
// workload namespace enforcement: the served rule carries a namespace label
// and namespace matchers that the cached spec does not. The served rule must
// still resolve its cache entry.
func TestEnrichRules_UserRuleWithEnforcedNamespaceMatchesCache(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "rid-1",
			k8s.PrometheusRuleLabelNamespace: "ns1",
			k8s.PrometheusRuleLabelName:      "foo",
		},
	}

	served := &k8s.AlertingRule{
		Name:     alertName,
		Type:     k8s.RuleTypeAlerting,
		Query:    `up{namespace="ns1"} == 0`,
		Duration: 300,
		State:    "inactive",
		Labels: map[string]string{
			"namespace":          "ns1",
			"severity":           "warning",
			k8s.AlertSourceLabel: k8s.AlertSourceUser,
		},
	}

	fixture := grFixture{
		userWorkloadByID: map[string]bool{"rid-1": true},
		groups:           []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: []k8s.Rule{served}}},
		relabelRules:     []monitoringv1.Rule{cached},
		originsByID:      map[string][]k8s.RuleOrigin{"rid-1": originFor("group-a", map[string]string{"severity": "warning"})},
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 1)

	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	require.Equal(t, "rid-1", rule.Labels[k8s.AlertRuleLabelId])
	require.Equal(t, "ns1", rule.Labels[k8s.PrometheusRuleLabelNamespace])
	require.Equal(t, "ns1", rule.Labels["namespace"])
	require.True(t, rule.AlertingRuleEnabled)
}

func TestEnrichRules_UserRuleWithUnverifiedExtraLabelStaysUnmanaged(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "rid-1",
			k8s.PrometheusRuleLabelNamespace: "ns1",
			k8s.PrometheusRuleLabelName:      "foo",
		},
	}

	served := &k8s.AlertingRule{
		Name:     alertName,
		Type:     k8s.RuleTypeAlerting,
		Query:    `up{namespace="ns1"} == 0`,
		Duration: 300,
		State:    "inactive",
		Labels: map[string]string{
			"namespace": "ns1",
			"severity":  "warning",
			// Store external label added by Thanos Querier tenancy.
			"prometheus":         "openshift-user-workload-monitoring/user-workload",
			k8s.AlertSourceLabel: k8s.AlertSourceUser,
		},
	}

	fixture := grFixture{
		userWorkloadByID: map[string]bool{"rid-1": true},
		groups:           []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: []k8s.Rule{served}}},
		relabelRules:     []monitoringv1.Rule{cached},
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 1)

	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	require.Empty(t, rule.Labels[k8s.AlertRuleLabelId])
	require.Equal(t, "ns1", rule.Labels["namespace"])
}

// TestEnrichRules_UserRuleWithoutEnforcedNamespaceMatchesCache covers
// namespaces listed in the user workload Prometheus
// namespacesWithoutLabelEnforcement: the rule is served without the enforced
// namespace label and without the injected matcher. It must still resolve to
// its cache entry; the served rule file ties it to its PrometheusRule.
func TestEnrichRules_UserRuleWithoutEnforcedNamespaceMatchesCache(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "rid-1",
			k8s.PrometheusRuleLabelNamespace: "ns1",
			k8s.PrometheusRuleLabelName:      "foo",
		},
	}

	served := &k8s.AlertingRule{
		Name:     alertName,
		Type:     k8s.RuleTypeAlerting,
		Query:    "up == 0",
		Duration: 300,
		State:    "inactive",
		Labels: map[string]string{
			"severity":           "warning",
			k8s.AlertSourceLabel: k8s.AlertSourceUser,
		},
	}

	fixture := grFixture{
		userWorkloadByID: map[string]bool{"rid-1": true},
		groups:           []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: []k8s.Rule{served}}},
		relabelRules:     []monitoringv1.Rule{cached},
		originsByID:      map[string][]k8s.RuleOrigin{"rid-1": originFor("group-a", map[string]string{"severity": "warning"})},
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 1)

	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	require.Equal(t, "rid-1", rule.Labels[k8s.AlertRuleLabelId])
}

// TestEnrichRules_UserRuleAuthoredNamespaceMatchesCache covers user rules
// whose served namespace label or matcher is the authored one rather than
// the enforced form: namespaces without label enforcement, a label that
// happens to equal the PrometheusRule namespace, and the enforced fallback.
// The candidate must match by its stored expression first.
func TestEnrichRules_UserRuleAuthoredNamespaceMatchesCache(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	for _, tc := range []struct {
		name              string
		servedQuery       string
		authoredNamespace string
		cachedExpr        string
		staleNamespace    bool
	}{
		{
			name:              "authored namespace label differs from the PrometheusRule namespace",
			servedQuery:       "up == 0",
			authoredNamespace: "custom",
			cachedExpr:        "up == 0",
		},
		{
			name:              "authored namespace label equals the PrometheusRule namespace",
			servedQuery:       "up == 0",
			authoredNamespace: "ns1",
			cachedExpr:        "up == 0",
		},
		{
			name:              "enforced matcher still matches through the fallback",
			servedQuery:       `up{namespace="ns1"} == 0`,
			authoredNamespace: "ns1",
			cachedExpr:        "up == 0",
		},
		{
			name:              "stale authored namespace cannot borrow the current ID",
			servedQuery:       "up == 0",
			authoredNamespace: "ns1",
			cachedExpr:        "up == 0",
			staleNamespace:    true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			served := &k8s.AlertingRule{
				Name:     alertName,
				Type:     k8s.RuleTypeAlerting,
				Query:    tc.servedQuery,
				Duration: 300,
				State:    "inactive",
				Labels: map[string]string{
					"severity":           "warning",
					k8s.AlertSourceLabel: k8s.AlertSourceUser,
					"namespace":          tc.authoredNamespace,
				},
			}
			cached := monitoringv1.Rule{
				Alert: alertName,
				Expr:  intstr.FromString(tc.cachedExpr),
				For:   &forDuration,
				Labels: map[string]string{
					managementlabels.AlertNameLabel:  alertName,
					"severity":                       "warning",
					k8s.AlertRuleLabelId:             "rid-1",
					k8s.PrometheusRuleLabelNamespace: "ns1",
					k8s.PrometheusRuleLabelName:      "foo",
				},
			}
			specLabels := map[string]string{"severity": "warning", "namespace": tc.authoredNamespace}
			if tc.staleNamespace {
				delete(specLabels, "namespace")
			}
			fixture := grFixture{
				userWorkloadByID: map[string]bool{"rid-1": true},
				groups: []k8s.PrometheusRuleGroup{{Name: "group-a", File: "/etc/prometheus/rules/prometheus-rules/ns1-foo-uid-1.yaml",
					Rules: []k8s.Rule{served}}},
				relabelRules:            []monitoringv1.Rule{cached},
				prometheusRuleFilesByID: map[string][]string{"rid-1": {"ns1-foo-uid-1.yaml"}},
				originalLabelsByID:      map[string]map[string]string{"rid-1": maps.Clone(specLabels)},
				originsByID:             map[string][]k8s.RuleOrigin{"rid-1": originFor("group-a", specLabels)},
			}

			groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			require.Len(t, groups[0].Rules, 1)

			rule := groups[0].Rules[0].(*k8s.AlertingRule)
			if tc.staleNamespace {
				require.Empty(t, rule.Labels[k8s.AlertRuleLabelId])
			} else {
				require.Equal(t, "rid-1", rule.Labels[k8s.AlertRuleLabelId])
			}
		})
	}
}

// TestEnrichRules_RuleFileGuardsIdBorrowing covers a Prometheus serving a
// stale PrometheusRule while the informer cache already holds its
// replacement. The expressions differ only by an authored namespace matcher,
// so without the rule-file check the served rule would borrow the
// replacement's management ID.
func TestEnrichRules_RuleFileGuardsIdBorrowing(t *testing.T) {
	userServed := &k8s.AlertingRule{
		Name: "Foo", Type: k8s.RuleTypeAlerting, Query: `up{namespace="ns1"}`,
		Labels: map[string]string{k8s.AlertSourceLabel: k8s.AlertSourceUser, "namespace": "ns1"},
	}
	userCached := monitoringv1.Rule{Alert: "Foo", Expr: intstr.FromString("up"), Labels: map[string]string{
		k8s.AlertRuleLabelId: "user-replacement", k8s.PrometheusRuleLabelNamespace: "ns1", k8s.PrometheusRuleLabelName: "cr-b",
	}}
	platformServed := &k8s.AlertingRule{
		Name: "PlatformFoo", Type: k8s.RuleTypeAlerting, Query: "up == 0",
		Labels: map[string]string{k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
	}
	platformCached := monitoringv1.Rule{Alert: "PlatformFoo", Expr: intstr.FromString("up == 0"), Labels: map[string]string{
		k8s.AlertRuleLabelId: "platform-replacement", k8s.PrometheusRuleLabelNamespace: "openshift-monitoring", k8s.PrometheusRuleLabelName: "cr-b",
	}}

	for _, tc := range []struct {
		name         string
		served       *k8s.AlertingRule
		cached       monitoringv1.Rule
		userWorkload bool
		servedFile   string
	}{
		{"user rule from stale CR", userServed, userCached, true, "/etc/prometheus/rules/prometheus-rules/ns1-cr-a-uid-a.yaml"},
		{"user rule from current CR", userServed, userCached, true, "/etc/prometheus/rules/prometheus-rules/ns1-cr-b-uid-b.yaml"},
		{"platform rule from stale CR", platformServed, platformCached, false, "/etc/prometheus/rules/prometheus-rules/openshift-monitoring-cr-a-uid-a.yaml"},
		{"platform rule from current CR", platformServed, platformCached, false, "/etc/prometheus/rules/prometheus-rules/openshift-monitoring-cr-b-uid-b.yaml"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			id := tc.cached.Labels[k8s.AlertRuleLabelId]
			candidateFile := fmt.Sprintf("%s-%s-uid-b.yaml", tc.cached.Labels[k8s.PrometheusRuleLabelNamespace], tc.cached.Labels[k8s.PrometheusRuleLabelName])
			f := grFixture{
				groups:                  []k8s.PrometheusRuleGroup{{Name: "g", File: tc.servedFile, Rules: []k8s.Rule{tc.served}}},
				relabelRules:            []monitoringv1.Rule{tc.cached},
				userWorkloadByID:        map[string]bool{id: tc.userWorkload},
				prometheusRuleFilesByID: map[string][]string{id: {candidateFile}},
				originsByID:             map[string][]k8s.RuleOrigin{id: originFor("g", map[string]string{})},
			}
			groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			got := groups[0].Rules[0].(*k8s.AlertingRule).Labels
			if strings.HasSuffix(tc.servedFile, candidateFile) {
				require.Equal(t, id, got[k8s.AlertRuleLabelId])
			} else {
				require.Empty(t, got[k8s.AlertRuleLabelId])
			}
		})
	}
}

// TestEnrichRules_DuplicateCRFilesShareID covers the same rule content
// defined in several PrometheusRule CRs. collectAlerts keeps one cache entry
// for the shared computed ID, and it must record every CR's rule file so each
// live copy served by Prometheus resolves to the shared management ID and the
// response deduplicates them into one manageable row. A copy served from an
// unknown file (stale or replaced CR) is still rejected and stays unmanaged.
func TestEnrichRules_DuplicateCRFilesShareID(t *testing.T) {
	served := func() *k8s.AlertingRule {
		return &k8s.AlertingRule{
			Name: "Foo", Type: k8s.RuleTypeAlerting, Query: "up == 0",
			Labels: map[string]string{k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
		}
	}
	cached := monitoringv1.Rule{Alert: "Foo", Expr: intstr.FromString("up == 0"), Labels: map[string]string{
		k8s.AlertRuleLabelId: "shared-id", k8s.PrometheusRuleLabelNamespace: "openshift-monitoring", k8s.PrometheusRuleLabelName: "cr-a",
	}}
	f := grFixture{
		groups: []k8s.PrometheusRuleGroup{
			{Name: "g", File: "/etc/prometheus/rules/prometheus-rules/openshift-monitoring-cr-a-uid-a.yaml", Rules: []k8s.Rule{served()}},
			{Name: "g", File: "/etc/prometheus/rules/prometheus-rules/openshift-monitoring-cr-b-uid-b.yaml", Rules: []k8s.Rule{served()}},
			{Name: "g", File: "/etc/prometheus/rules/prometheus-rules/openshift-monitoring-cr-c-uid-c.yaml", Rules: []k8s.Rule{served()}},
		},
		relabelRules:            []monitoringv1.Rule{cached},
		userWorkloadByID:        map[string]bool{"shared-id": false},
		prometheusRuleFilesByID: map[string][]string{"shared-id": {"openshift-monitoring-cr-a-uid-a.yaml", "openshift-monitoring-cr-b-uid-b.yaml"}},
		originsByID:             map[string][]k8s.RuleOrigin{"shared-id": originFor("g", map[string]string{})},
	}
	f.groups[1].Rules[0].(*k8s.AlertingRule).Alerts = []k8s.PrometheusRuleAlert{
		{State: "firing", Labels: map[string]string{"alertname": "Foo"}},
	}
	groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 3)
	// The cr-a copy resolves to the shared management ID.
	require.Len(t, groups[0].Rules, 1)
	require.Equal(t, "shared-id", groups[0].Rules[0].(*k8s.AlertingRule).Labels[k8s.AlertRuleLabelId])
	// The cr-b copy resolves to the same ID and is deduplicated into the
	// cr-a row instead of surfacing as an extra unmanageable row.
	require.Empty(t, groups[1].Rules)
	// The unknown-file copy is rejected and stays as an unmanageable row.
	require.Len(t, groups[2].Rules, 1)
	require.Empty(t, groups[2].Rules[0].(*k8s.AlertingRule).Labels[k8s.AlertRuleLabelId])

	groups, _, err = f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{State: "firing"})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Equal(t, f.groups[1].File, groups[0].File)
	require.Len(t, groups[0].Rules, 1)
	require.Equal(t, "shared-id", groups[0].Rules[0].(*k8s.AlertingRule).Labels[k8s.AlertRuleLabelId])
}

// TestEnrichRules_UserDuplicateCRFilesStayUnmanaged covers identical user
// workload rules defined in several PrometheusRules of the same namespace.
// Both live copies resolve the one shared cache entry, so the userClaims
// ambiguity guard must refuse management for either copy: a user-rule update
// edits a single CR and cannot cover both. Recording every file makes this
// deterministic; before, one copy nondeterministically claimed the entry and
// looked manageable while its update left the other copy firing.
func TestEnrichRules_UserDuplicateCRFilesStayUnmanaged(t *testing.T) {
	served := func() *k8s.AlertingRule {
		return &k8s.AlertingRule{
			Name: "Foo", Type: k8s.RuleTypeAlerting, Query: `up{namespace="ns1"} == 0`,
			Labels: map[string]string{k8s.AlertSourceLabel: k8s.AlertSourceUser, "namespace": "ns1"},
		}
	}
	cached := monitoringv1.Rule{Alert: "Foo", Expr: intstr.FromString("up == 0"), Labels: map[string]string{
		k8s.AlertRuleLabelId: "shared-id", k8s.PrometheusRuleLabelNamespace: "ns1", k8s.PrometheusRuleLabelName: "cr-a",
	}}
	f := grFixture{
		groups: []k8s.PrometheusRuleGroup{
			{Name: "g", File: "/etc/prometheus/rules/prometheus-rules/ns1-cr-a-uid-a.yaml", Rules: []k8s.Rule{served()}},
			{Name: "g", File: "/etc/prometheus/rules/prometheus-rules/ns1-cr-b-uid-b.yaml", Rules: []k8s.Rule{served()}},
		},
		relabelRules:            []monitoringv1.Rule{cached},
		userWorkloadByID:        map[string]bool{"shared-id": true},
		prometheusRuleFilesByID: map[string][]string{"shared-id": {"ns1-cr-a-uid-a.yaml", "ns1-cr-b-uid-b.yaml"}},
	}
	groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 2)
	for i, group := range groups {
		require.Len(t, group.Rules, 1, "group %d", i)
		require.Empty(t, group.Rules[0].(*k8s.AlertingRule).Labels[k8s.AlertRuleLabelId],
			"group %d: ambiguous user clone must stay unmanaged", i)
	}
}

func TestEnrichRules_UserCloneServedAloneStaysUnmanaged(t *testing.T) {
	// The same user-rule content defined in two CRs computes to one cache
	// entry recording both files. When only one copy is served, it must not
	// borrow the entry's identity: a user-rule update edits a single CR, and
	// the entry pins the owner CR's identity, which would send edits of the
	// other copy to the wrong CR.
	served := func() *k8s.AlertingRule {
		return &k8s.AlertingRule{
			Name: "Foo", Type: k8s.RuleTypeAlerting, Query: `up{namespace="ns1"} == 0`,
			Labels: map[string]string{k8s.AlertSourceLabel: k8s.AlertSourceUser, "namespace": "ns1"},
		}
	}
	cached := monitoringv1.Rule{Alert: "Foo", Expr: intstr.FromString("up == 0"), Labels: map[string]string{
		k8s.AlertRuleLabelId: "shared-id", k8s.PrometheusRuleLabelNamespace: "ns1", k8s.PrometheusRuleLabelName: "cr-a",
	}}
	for _, tc := range []struct{ name, file string }{
		{"owner copy served alone", "/etc/prometheus/rules/prometheus-rules/ns1-cr-a-uid-a.yaml"},
		{"other copy served alone", "/etc/prometheus/rules/prometheus-rules/ns1-cr-b-uid-b.yaml"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := grFixture{
				groups: []k8s.PrometheusRuleGroup{
					{Name: "g", File: tc.file, Rules: []k8s.Rule{served()}},
				},
				relabelRules:            []monitoringv1.Rule{cached},
				userWorkloadByID:        map[string]bool{"shared-id": true},
				prometheusRuleFilesByID: map[string][]string{"shared-id": {"ns1-cr-a-uid-a.yaml", "ns1-cr-b-uid-b.yaml"}},
			}
			groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			got := groups[0].Rules[0].(*k8s.AlertingRule).Labels
			require.Empty(t, got[k8s.AlertRuleLabelId],
				"a user rule cloned across CRs must stay unmanaged when served alone")
			require.Empty(t, got[k8s.PrometheusRuleLabelName],
				"a user rule cloned across CRs must not borrow the owner CR's identity")
		})
	}
}

func TestEnrichRules_UserRuleWithServeTimeLabelsStaysUnmanaged(t *testing.T) {
	// A served user rule must match the labels its CR defines exactly; the
	// enforced namespace label is the only accepted serve-time addition. Any
	// other unexpected label means the served rule is not the cached rule,
	// so the row must stay unmanaged rather than lend out a writable ID to
	// something that may not be the rule the cache recorded.
	cached := monitoringv1.Rule{Alert: "Foo", Expr: intstr.FromString("up == 0"), Labels: map[string]string{
		k8s.AlertRuleLabelId:             "user-id",
		k8s.PrometheusRuleLabelNamespace: "ns1",
		k8s.PrometheusRuleLabelName:      "cr-a",
		"severity":                       "warning",
	}}
	for _, tc := range []struct {
		name   string
		extra  map[string]string
		wantID string
	}{
		{
			name:   "no serve-time label differences still match",
			extra:  nil,
			wantID: "user-id",
		},
		{
			name:   "unexpected serve-time label leaves the row unmanaged",
			extra:  map[string]string{"cluster": "prod"},
			wantID: "",
		},
		{
			name:   "changed label value still rejects",
			extra:  map[string]string{"severity": "critical"},
			wantID: "",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			labels := map[string]string{k8s.AlertSourceLabel: k8s.AlertSourceUser, "namespace": "ns1", "severity": "warning"}
			maps.Copy(labels, tc.extra)
			f := grFixture{
				groups: []k8s.PrometheusRuleGroup{
					{Name: "g", File: "/etc/prometheus/rules/prometheus-rules/ns1-cr-a-uid-a.yaml", Rules: []k8s.Rule{&k8s.AlertingRule{
						Name: "Foo", Type: k8s.RuleTypeAlerting, Query: `up{namespace="ns1"} == 0`,
						Labels: labels,
					}}},
				},
				relabelRules:            []monitoringv1.Rule{cached},
				userWorkloadByID:        map[string]bool{"user-id": true},
				prometheusRuleFilesByID: map[string][]string{"user-id": {"ns1-cr-a-uid-a.yaml"}},
				originsByID:             map[string][]k8s.RuleOrigin{"user-id": originFor("g", map[string]string{"severity": "warning"})},
			}
			groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			got := groups[0].Rules[0].(*k8s.AlertingRule).Labels
			require.Equal(t, tc.wantID, got[k8s.AlertRuleLabelId])
		})
	}
}

// TestEnrichRules_GroupProvenanceGuardsIdBorrowing covers the round-3
// scenario: a rule is replaced in-place in another group of the same
// PrometheusRule while Prometheus temporarily still serves the old rule.
// The cache must record which group the cached rule belongs to, and a
// served rule from a different group must not borrow the replacement's
// identity even when file, name, expression and labels all match.
func TestEnrichRules_GroupProvenanceGuardsIdBorrowing(t *testing.T) {
	forDuration := monitoringv1.Duration("5m")
	cached := monitoringv1.Rule{Alert: "Foo", Expr: intstr.FromString("up == 0"), For: &forDuration, Labels: map[string]string{
		k8s.AlertRuleLabelId:             "user-id",
		k8s.PrometheusRuleLabelNamespace: "ns1",
		k8s.PrometheusRuleLabelName:      "cr-a",
		"severity":                       "warning",
	}}
	served := func() *k8s.AlertingRule {
		return &k8s.AlertingRule{
			Name: "Foo", Type: k8s.RuleTypeAlerting, Query: `up{namespace="ns1"} == 0`,
			Duration: 300, State: "inactive",
			Labels: map[string]string{
				k8s.AlertSourceLabel: k8s.AlertSourceUser,
				"namespace":          "ns1",
				"severity":           "warning",
			},
		}
	}
	for _, tc := range []struct {
		name   string
		group  string
		wantID string
	}{
		{"rule replaced into another group stays unmanaged", "old-group", ""},
		{"served from the recorded group keeps its identity", "new-group", "user-id"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := grFixture{
				groups: []k8s.PrometheusRuleGroup{{
					Name: tc.group, File: "/etc/prometheus/rules/prometheus-rules/ns1-cr-a-uid-a.yaml",
					Rules: []k8s.Rule{served()},
				}},
				relabelRules:            []monitoringv1.Rule{cached},
				userWorkloadByID:        map[string]bool{"user-id": true},
				prometheusRuleFilesByID: map[string][]string{"user-id": {"ns1-cr-a-uid-a.yaml"}},
				// The cache recorded the replacement's group only.
				originsByID: map[string][]k8s.RuleOrigin{"user-id": originFor("new-group", map[string]string{"severity": "warning"})},
			}
			groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			require.Len(t, groups[0].Rules, 1)
			got := groups[0].Rules[0].(*k8s.AlertingRule).Labels
			require.Equal(t, tc.wantID, got[k8s.AlertRuleLabelId])
			if tc.wantID == "" {
				require.Empty(t, got[k8s.PrometheusRuleLabelName],
					"a rule from another group must not borrow the CR identity")
			}
		})
	}
}

func TestEnrichRules_UserNamespaceMatcherIdentity(t *testing.T) {
	const servedExpr = `up{namespace="ns1"}`
	for _, tc := range []struct{ name, secondExpr, wantID string }{
		{"authored inequality replaced", "", "current"},
		{"two originals rewrite identically", `up{namespace=~"other.*"}`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := grFixture{
				userWorkloadByID: map[string]bool{"current": true, "other": true},
				groups: []k8s.PrometheusRuleGroup{{Rules: []k8s.Rule{&k8s.AlertingRule{
					Name: "Foo", Query: servedExpr,
					Labels: map[string]string{k8s.AlertSourceLabel: k8s.AlertSourceUser, "namespace": "ns1"},
				}}}},
				relabelRules: []monitoringv1.Rule{{
					Alert: "Foo", Expr: intstr.FromString(`up{namespace!="retired"}`),
					Labels: map[string]string{k8s.AlertRuleLabelId: "current", k8s.PrometheusRuleLabelNamespace: "ns1", "namespace": "overridden"},
				}},
				originsByID: map[string][]k8s.RuleOrigin{
					"current": originFor("", map[string]string{"namespace": "overridden"}),
					"other":   originFor("", map[string]string{"namespace": "overridden"}),
				},
			}
			if tc.secondExpr != "" {
				second := f.relabelRules[0].DeepCopy()
				second.Expr = intstr.FromString(tc.secondExpr)
				second.Labels[k8s.AlertRuleLabelId] = "other"
				f.relabelRules = append(f.relabelRules, *second)
			}
			groups, _, err := f.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			got := groups[0].Rules[0].(*k8s.AlertingRule).Labels
			require.Equal(t, tc.wantID, got[k8s.AlertRuleLabelId])
			require.Equal(t, "ns1", got["namespace"])
		})
	}
}

func TestEnrichRules_UserIDCannotBeBorrowed(t *testing.T) {
	cached := monitoringv1.Rule{Alert: "Foo", Expr: intstr.FromString("up"), Labels: map[string]string{
		k8s.PrometheusRuleLabelNamespace: "ns1", k8s.AlertRuleLabelId: "user-id",
	}}
	user := &k8s.AlertingRule{Name: "Foo", Query: `up{namespace="ns1"}`, Labels: map[string]string{
		k8s.AlertSourceLabel: k8s.AlertSourceUser, "namespace": "ns1",
	}}
	platform := &k8s.AlertingRule{Name: "Foo", Query: "up", Labels: map[string]string{k8s.AlertSourceLabel: k8s.AlertSourcePlatform}}
	for _, tc := range []struct {
		name         string
		first        *k8s.AlertingRule
		wantSecondID string
	}{
		{"platform versus user", platform, "user-id"},
		{"indistinguishable served user rules with partial cache", user, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			first := *tc.first
			f := grFixture{groups: []k8s.PrometheusRuleGroup{{Rules: []k8s.Rule{&first, user}}},
				relabelRules: []monitoringv1.Rule{cached}, userWorkloadByID: map[string]bool{"user-id": true},
				originsByID: map[string][]k8s.RuleOrigin{"user-id": originFor("", map[string]string{})}}
			groups, _, err := f.client(t).EnrichRules(t.Context(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups[0].Rules, 2)
			require.NotContains(t, groups[0].Rules[0].(*k8s.AlertingRule).Labels, k8s.AlertRuleLabelId)
			require.Equal(t, tc.wantSecondID, groups[0].Rules[1].(*k8s.AlertingRule).Labels[k8s.AlertRuleLabelId])
		})
	}
}

// TestEnrichRules_UserRulesSameNameInDifferentNamespacesMatchTheirOwnCacheEntry
// covers identical-spec user rules that live in different namespaces. Each
// served rule must resolve the cache entry of its own namespace, which rules
// out ignoring the namespace entirely.
// TestEnrichRules_UserRuleSharedAcrossNamespacesStaysUnmanaged covers the
// real cache state for a user rule whose identical content is defined in two
// namespaces: both copies hash to one shared ID whose entry records both rule
// files. Which PrometheusRule a write would target is ambiguous, so the rules
// API leaves every served copy unmanaged.
func TestEnrichRules_UserRuleSharedAcrossNamespacesStaysUnmanaged(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "shared-id",
			k8s.PrometheusRuleLabelNamespace: "ns1",
			k8s.PrometheusRuleLabelName:      "foo",
		},
	}

	served := func(namespace string) *k8s.AlertingRule {
		return &k8s.AlertingRule{
			Name:     alertName,
			Type:     k8s.RuleTypeAlerting,
			Query:    `up{namespace="` + namespace + `"} == 0`,
			Duration: 300,
			State:    "inactive",
			Labels: map[string]string{
				"namespace":          namespace,
				"severity":           "warning",
				k8s.AlertSourceLabel: k8s.AlertSourceUser,
			},
		}
	}

	fixture := grFixture{
		userWorkloadByID: map[string]bool{"shared-id": true},
		groups: []k8s.PrometheusRuleGroup{
			{
				Name:  "group-a",
				File:  "/etc/prometheus/rules/prometheus-rules/ns1-foo-uid-a.yaml",
				Rules: []k8s.Rule{served("ns1")},
			},
			{
				Name:  "group-a",
				File:  "/etc/prometheus/rules/prometheus-rules/ns2-foo-uid-b.yaml",
				Rules: []k8s.Rule{served("ns2")},
			},
		},
		relabelRules:            []monitoringv1.Rule{cached},
		prometheusRuleFilesByID: map[string][]string{"shared-id": {"ns1-foo-uid-a.yaml", "ns2-foo-uid-b.yaml"}},
		originsByID: map[string][]k8s.RuleOrigin{
			"shared-id": {
				{PrometheusRuleNamespace: "ns1", PrometheusRuleName: "foo", GroupName: "group-a", EffectiveLabels: map[string]string{"severity": "warning"}},
				{PrometheusRuleNamespace: "ns2", PrometheusRuleName: "foo", GroupName: "group-a", EffectiveLabels: map[string]string{"severity": "warning"}},
			},
		},
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 2)

	for _, group := range groups {
		require.Len(t, group.Rules, 1)
		rule := group.Rules[0].(*k8s.AlertingRule)
		require.Empty(t, rule.Labels[k8s.AlertRuleLabelId])
		require.Empty(t, rule.Labels[k8s.PrometheusRuleLabelName])
	}
}

// TestEnrichRules_UserRuleWithEnforcedNamespaceDoesNotMatchDifferentExpr
// covers a served user rule whose expression genuinely differs from the only
// cached candidate. No identity may be attached, which rules out an
// unconditional single-candidate shortcut.
func TestEnrichRules_UserRuleWithEnforcedNamespaceDoesNotMatchDifferentExpr(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString("up == 1"),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "rid-1",
			k8s.PrometheusRuleLabelNamespace: "ns1",
			k8s.PrometheusRuleLabelName:      "foo",
		},
	}

	served := &k8s.AlertingRule{
		Name:     alertName,
		Type:     k8s.RuleTypeAlerting,
		Query:    `up{namespace="ns1"} == 0`,
		Duration: 300,
		State:    "inactive",
		Labels: map[string]string{
			"namespace":          "ns1",
			"severity":           "warning",
			k8s.AlertSourceLabel: k8s.AlertSourceUser,
		},
	}

	fixture := grFixture{
		userWorkloadByID: map[string]bool{"rid-1": true},
		groups:           []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: []k8s.Rule{served}}},
		relabelRules:     []monitoringv1.Rule{cached},
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 1)

	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	require.NotEqual(t, "rid-1", rule.Labels[k8s.AlertRuleLabelId])
	require.NotEqual(t, "ns1", rule.Labels[k8s.PrometheusRuleLabelNamespace])
	require.True(t, rule.AlertingRuleEnabled)
}

// TestEnrichRules_DroppedRuleExposesRuleID covers a platform rule dropped by
// the relabel configs. The cache retains the dropped entry, so the served
// rule must expose its rule ID alongside alertingRuleEnabled=false.
func TestEnrichRules_DroppedRuleExposesRuleID(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	dropByAlertName := []*relabel.Config{{
		SourceLabels:         model.LabelNames{managementlabels.AlertNameLabel},
		Regex:                relabel.MustNewRegexp(alertName),
		Action:               relabel.Drop,
		NameValidationScheme: model.UTF8Validation,
	}}

	// The cache as collectAlerts builds it for a dropped rule: original
	// labels plus the dropped marker and identity labels.
	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString("up == 0"),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "rid-1",
			k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
			k8s.PrometheusRuleLabelName:      "rules",
			k8s.AlertRuleDroppedLabel:        k8s.AlertRuleDroppedValue,
		},
	}

	served := &k8s.AlertingRule{
		Name:     alertName,
		Type:     k8s.RuleTypeAlerting,
		Query:    "up == 0",
		Duration: 300,
		State:    "inactive",
		Labels: map[string]string{
			"severity":           "warning",
			k8s.AlertSourceLabel: k8s.AlertSourcePlatform,
		},
	}

	fixture := grFixture{
		groups:        []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: []k8s.Rule{served}}},
		relabelRules:  []monitoringv1.Rule{cached},
		relabelConfig: dropByAlertName,
		originsByID:   map[string][]k8s.RuleOrigin{"rid-1": originFor("group-a", map[string]string{"severity": "warning"})},
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 1)

	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	require.False(t, rule.AlertingRuleEnabled)
	require.Equal(t, "rid-1", rule.Labels[k8s.AlertRuleLabelId])
	require.NotContains(t, rule.Labels, k8s.AlertRuleDroppedLabel)
}

// TestEnrichRules_RuleLevelStatusWithInstanceLevelKeep locks the rule-level
// semantics of alertingRuleEnabled: the status is computed from the rule's own
// labels, while each alert is filtered by its own labels. A keep configuration
// on a label that only alert instances carry (e.g. pod) therefore reports the
// rule as not enabled while the matching alert is still returned.
func TestEnrichRules_RuleLevelStatusWithInstanceLevelKeep(t *testing.T) {
	keepPod := []*relabel.Config{{
		SourceLabels:         model.LabelNames{"pod"},
		Regex:                relabel.MustNewRegexp("keep-me"),
		Action:               relabel.Keep,
		NameValidationScheme: model.UTF8Validation,
	}}

	rule := &k8s.AlertingRule{
		Name:  "Foo",
		Type:  k8s.RuleTypeAlerting,
		Query: "up == 0",
		Labels: map[string]string{
			"severity":           "warning",
			k8s.AlertSourceLabel: k8s.AlertSourcePlatform,
		},
		Alerts: []k8s.PrometheusRuleAlert{{
			State: "firing",
			Labels: map[string]string{
				"alertname":          "Foo",
				"severity":           "warning",
				"pod":                "keep-me",
				k8s.AlertSourceLabel: k8s.AlertSourcePlatform,
			},
		}},
	}
	fixture := grFixture{
		groups:        []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: []k8s.Rule{rule}}},
		relabelConfig: keepPod,
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 1)
	enriched := groups[0].Rules[0].(*k8s.AlertingRule)

	// The rule's own labels lack pod, so the rule-level status is false, while
	// the alert instance carrying pod=keep-me is retained.
	require.False(t, enriched.AlertingRuleEnabled, "rule-level labels do not satisfy the keep config")
	require.Len(t, enriched.Alerts, 1, "the alert instance satisfies the keep config and must be retained")
	require.Equal(t, "keep-me", enriched.Alerts[0].Labels["pod"])
}

func TestEnrichRules_AppliesRelabelConfigsToPendingFiringOnly(t *testing.T) {
	f := grFixture{
		groups:        threeAlertGroup(),
		relabelRules:  []monitoringv1.Rule{},
		relabelConfig: dropAlert2ReplaceAlert1Severity(),
	}
	client := f.client(t)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("expected 1 group, got %d", len(groups))
	}
	rules := groups[0].Rules
	if len(rules) != 1 {
		t.Fatalf("expected 1 rule, got %d", len(rules))
	}
	alerts := rules[0].(*k8s.AlertingRule).Alerts
	require.True(t, rules[0].(*k8s.AlertingRule).AlertingRuleEnabled, "dropping an instance must not disable its rule")
	if len(alerts) != 2 {
		t.Fatalf("expected 2 alerts after drop, got %d", len(alerts))
	}
	if alerts[0].Labels["alertname"] != "Alert1" || alerts[0].Labels["severity"] != "critical" {
		t.Errorf("alert[0]: got alertname=%s severity=%s", alerts[0].Labels["alertname"], alerts[0].Labels["severity"])
	}
	if alerts[1].Labels["alertname"] != "Alert3" || alerts[1].Labels["severity"] != "warning" {
		t.Errorf("alert[1]: got alertname=%s severity=%s", alerts[1].Labels["alertname"], alerts[1].Labels["severity"])
	}
}

func TestEnrichRules_KeepsRuleWhenAllAlertsDropped(t *testing.T) {
	f := grFixture{
		groups: []k8s.PrometheusRuleGroup{{
			Name: "group-a",
			Rules: []k8s.Rule{&k8s.AlertingRule{
				Name: "rule-a",
				Type: k8s.RuleTypeAlerting,
				Alerts: []k8s.PrometheusRuleAlert{
					{State: "firing", Labels: map[string]string{"alertname": "Alert1"}},
					{State: "pending", Labels: map[string]string{"alertname": "Alert2"}},
				},
			}},
		}},
		relabelConfig: []*relabel.Config{{
			SourceLabels:         model.LabelNames{"alertname"},
			Regex:                relabel.MustNewRegexp(".*"),
			Action:               relabel.Drop,
			NameValidationScheme: model.UTF8Validation,
		}},
	}
	client := f.client(t)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 || groups[0].Name != "group-a" || len(groups[0].Rules) != 1 {
		t.Fatalf("expected group-a with 1 rule, got %+v", groups)
	}
	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	require.False(t, rule.AlertingRuleEnabled)
	if rule.Name != "rule-a" {
		t.Errorf("expected rule-a, got %q", rule.Name)
	}
	if rule.Alerts == nil || len(rule.Alerts) != 0 {
		t.Errorf("expected initialized empty alerts, got %#v", rule.Alerts)
	}
}

func TestEnrichRules_FiltersByStateAndLabels(t *testing.T) {
	f := grFixture{
		groups:        threeAlertGroup(),
		relabelRules:  []monitoringv1.Rule{},
		relabelConfig: dropAlert2ReplaceAlert1Severity(),
	}
	client := f.client(t)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{
		State:  "firing",
		Labels: map[string]string{"severity": "critical"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("expected 1 group, got %d", len(groups))
	}
	alerts := groups[0].Rules[0].(*k8s.AlertingRule).Alerts
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].Labels["alertname"] != "Alert1" || alerts[0].Labels["severity"] != "critical" {
		t.Errorf("unexpected alert: %v", alerts[0].Labels)
	}
}

func TestEnrichRules_DropsNonMatchingRulesWhenFiltered(t *testing.T) {
	f := grFixture{
		groups:        threeAlertGroup(),
		relabelRules:  []monitoringv1.Rule{},
		relabelConfig: dropAlert2ReplaceAlert1Severity(),
	}
	client := f.client(t)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{
		State:  "firing",
		Labels: map[string]string{"severity": "does-not-exist"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 0 {
		t.Errorf("expected 0 groups, got %d", len(groups))
	}
}

func TestEnrichRules_AddsManagedByLabelsFromRelabeledRules(t *testing.T) {
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchRulesFunc: func(_ context.Context, _ k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
					return []k8s.PrometheusRuleGroup{
						{
							Name: "group-a",
							Rules: []k8s.Rule{
								&k8s.AlertingRule{
									Name:        "AlertWithManagedBy",
									Type:        "alerting",
									Query:       "up == 0",
									Labels:      map[string]string{"severity": "critical"},
									Annotations: map[string]string{"summary": "test alert"},
								},
							},
						},
					}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule {
					return []monitoringv1.Rule{
						{
							Alert: "AlertWithManagedBy",
							Expr:  intstr.FromString("up ==\n  0"),
							Labels: map[string]string{
								"severity":                                   "critical",
								k8s.AlertRuleLabelId:                         "alert-id-1",
								k8s.PrometheusRuleLabelNamespace:             "openshift-monitoring",
								k8s.PrometheusRuleLabelName:                  "platform-rule",
								managementlabels.RuleManagedByLabel:          "operator",
								managementlabels.RelabelConfigManagedByLabel: "gitops",
							},
							Annotations: map[string]string{"summary": "test alert"},
						},
					}
				},
				ConfigFunc:  func() []*relabel.Config { return []*relabel.Config{} },
				OriginsByID: map[string][]k8s.RuleOrigin{"alert-id-1": originFor("group-a", map[string]string{"severity": "critical"})},
			}
		},
	}
	client := management.New(context.Background(), mockK8s)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 || len(groups[0].Rules) != 1 {
		t.Fatalf("expected 1 group with 1 rule")
	}
	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	checks := map[string]string{
		k8s.AlertRuleLabelId:                         "alert-id-1",
		k8s.PrometheusRuleLabelNamespace:             "openshift-monitoring",
		k8s.PrometheusRuleLabelName:                  "platform-rule",
		managementlabels.RuleManagedByLabel:          "operator",
		managementlabels.RelabelConfigManagedByLabel: "gitops",
	}
	for k, want := range checks {
		if got := rule.Labels[k]; got != want {
			t.Errorf("label[%s]: want %q, got %q", k, want, got)
		}
	}
}

func TestEnrichRules_EnrichesWithAllLabelTypes(t *testing.T) {
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchRulesFunc: func(_ context.Context, _ k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
					return []k8s.PrometheusRuleGroup{
						{
							Name: "group-a",
							Rules: []k8s.Rule{
								&k8s.AlertingRule{
									Name:   "ARCUpdatedRule",
									Type:   "alerting",
									Query:  "up == 0",
									Labels: map[string]string{"severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
								},
							},
						},
					}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule {
					return []monitoringv1.Rule{
						{
							Alert: "ARCUpdatedRule",
							Expr:  intstr.FromString("up ==\n  0"),
							Labels: map[string]string{
								"severity":                                   "critical",
								"team":                                       "sre",
								k8s.AlertRuleLabelId:                         "rid-arc-1",
								k8s.PrometheusRuleLabelNamespace:             "openshift-monitoring",
								k8s.PrometheusRuleLabelName:                  "platform-rule",
								k8s.AlertRuleClassificationComponentKey:      "compute",
								k8s.AlertRuleClassificationLayerKey:          "cluster",
								managementlabels.RuleManagedByLabel:          "operator",
								managementlabels.RelabelConfigManagedByLabel: "gitops",
							},
						},
					}
				},
				OriginalLabelsByID: map[string]map[string]string{"rid-arc-1": {"severity": "warning"}},
				OriginsByID:        map[string][]k8s.RuleOrigin{"rid-arc-1": originFor("group-a", map[string]string{"severity": "warning"})},
				// The configs that produced the cached labels; the cache and
				// its configs are kept consistent in production.
				ConfigFunc: func() []*relabel.Config {
					return []*relabel.Config{
						{
							SourceLabels:         model.LabelNames{"severity"},
							Regex:                relabel.MustNewRegexp("warning"),
							TargetLabel:          "severity",
							Replacement:          "critical",
							Action:               relabel.Replace,
							NameValidationScheme: model.UTF8Validation,
						},
						{
							SourceLabels:         model.LabelNames{managementlabels.AlertNameLabel},
							Regex:                relabel.MustNewRegexp("ARCUpdatedRule"),
							TargetLabel:          "team",
							Replacement:          "sre",
							Action:               relabel.Replace,
							NameValidationScheme: model.UTF8Validation,
						},
					}
				},
			}
		},
	}
	client := management.New(context.Background(), mockK8s)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 || len(groups[0].Rules) != 1 {
		t.Fatalf("expected 1 group with 1 rule")
	}
	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	checks := map[string]string{
		k8s.AlertSourceLabel:                         k8s.AlertSourcePlatform,
		k8s.AlertRuleLabelId:                         "rid-arc-1",
		k8s.PrometheusRuleLabelNamespace:             "openshift-monitoring",
		k8s.PrometheusRuleLabelName:                  "platform-rule",
		k8s.AlertRuleClassificationComponentKey:      "compute",
		k8s.AlertRuleClassificationLayerKey:          "cluster",
		"severity":                                   "critical",
		"team":                                       "sre",
		managementlabels.RuleManagedByLabel:          "operator",
		managementlabels.RelabelConfigManagedByLabel: "gitops",
	}
	for k, want := range checks {
		if got := rule.Labels[k]; got != want {
			t.Errorf("label[%s]: want %q, got %q", k, want, got)
		}
	}
}

func TestEnrichRules_EnrichesWhenAlertFieldEmpty(t *testing.T) {
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchRulesFunc: func(_ context.Context, _ k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
					return []k8s.PrometheusRuleGroup{
						{
							Name: "group-a",
							Rules: []k8s.Rule{
								&k8s.AlertingRule{
									Name:   "EmptyAlertFieldRule",
									Type:   "alerting",
									Query:  "up == 0",
									Labels: map[string]string{"severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
								},
							},
						},
					}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule {
					return []monitoringv1.Rule{
						{
							Alert: "",
							Expr:  intstr.FromString("up ==\n  0"),
							Labels: map[string]string{
								managementlabels.AlertNameLabel:  "EmptyAlertFieldRule",
								"severity":                       "critical",
								k8s.AlertRuleLabelId:             "rid-empty-alert-1",
								k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
								k8s.PrometheusRuleLabelName:      "platform-rule",
							},
						},
					}
				},
				OriginalLabelsByID: map[string]map[string]string{"rid-empty-alert-1": {"severity": "warning"}},
				OriginsByID:        map[string][]k8s.RuleOrigin{"rid-empty-alert-1": originFor("group-a", map[string]string{"severity": "warning"})},
				// The config that produced the cached labels; the cache and
				// its configs are kept consistent in production.
				ConfigFunc: func() []*relabel.Config {
					return []*relabel.Config{
						{
							SourceLabels:         model.LabelNames{"severity"},
							Regex:                relabel.MustNewRegexp("warning"),
							TargetLabel:          "severity",
							Replacement:          "critical",
							Action:               relabel.Replace,
							NameValidationScheme: model.UTF8Validation,
						},
					}
				},
			}
		},
	}
	client := management.New(context.Background(), mockK8s)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 || len(groups[0].Rules) != 1 {
		t.Fatalf("expected 1 group with 1 rule")
	}
	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	checks := map[string]string{
		k8s.AlertSourceLabel:             k8s.AlertSourcePlatform,
		k8s.AlertRuleLabelId:             "rid-empty-alert-1",
		k8s.PrometheusRuleLabelNamespace: "openshift-monitoring",
		k8s.PrometheusRuleLabelName:      "platform-rule",
		"severity":                       "critical",
	}
	for k, want := range checks {
		if got := rule.Labels[k]; got != want {
			t.Errorf("label[%s]: want %q, got %q", k, want, got)
		}
	}
}

func TestEnrichRules_NoEnrichmentWhenMultipleCandidatesMatch(t *testing.T) {
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchRulesFunc: func(_ context.Context, _ k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
					return []k8s.PrometheusRuleGroup{
						{
							Name: "group-a",
							Rules: []k8s.Rule{
								&k8s.AlertingRule{
									Name:   "AmbiguousRule",
									Type:   "alerting",
									Query:  "up == 0",
									Labels: map[string]string{"severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
								},
							},
						},
					}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule {
					return []monitoringv1.Rule{
						{
							Alert: "",
							Expr:  intstr.FromString("up ==\n  0"),
							Labels: map[string]string{
								managementlabels.AlertNameLabel: "AmbiguousRule",
								"severity":                      "warning",
								k8s.AlertRuleLabelId:            "rid-amb-1",
							},
						},
						{
							Alert: "",
							Expr:  intstr.FromString("up==0"),
							Labels: map[string]string{
								managementlabels.AlertNameLabel: "AmbiguousRule",
								"severity":                      "warning",
								k8s.AlertRuleLabelId:            "rid-amb-2",
							},
						},
					}
				},
				ConfigFunc: func() []*relabel.Config { return []*relabel.Config{} },
			}
		},
	}
	client := management.New(context.Background(), mockK8s)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 || len(groups[0].Rules) != 1 {
		t.Fatalf("expected 1 group with 1 rule")
	}
	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	if rule.Labels[k8s.AlertSourceLabel] != k8s.AlertSourcePlatform {
		t.Errorf("expected source=%s, got %s", k8s.AlertSourcePlatform, rule.Labels[k8s.AlertSourceLabel])
	}
	if _, hasId := rule.Labels[k8s.AlertRuleLabelId]; hasId {
		t.Errorf("expected no AlertRuleLabelId on ambiguous rule, but found: %s", rule.Labels[k8s.AlertRuleLabelId])
	}
	if rule.Labels["severity"] != "warning" {
		t.Errorf("expected severity=warning (from original), got %s", rule.Labels["severity"])
	}
}

func TestEnrichRules_PropagatesFetchWarnings(t *testing.T) {
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchRulesFunc: func(_ context.Context, _ k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
					return threeAlertGroup(), []string{"failed to get user workload rules: connection refused"}, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc:   func(_ context.Context) []monitoringv1.Rule { return nil },
				ConfigFunc: func() []*relabel.Config { return nil },
			}
		},
	}
	client := management.New(context.Background(), mockK8s)

	groups, warnings, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("expected 1 group, got %d", len(groups))
	}
	if len(warnings) != 1 {
		t.Fatalf("expected 1 warning, got %d: %v", len(warnings), warnings)
	}
	if warnings[0] != "failed to get user workload rules: connection refused" {
		t.Errorf("unexpected warning %q", warnings[0])
	}
}

func TestEnrichRules_NamespaceOnlyKeepsInactiveRules(t *testing.T) {
	f := grFixture{
		groups: []k8s.PrometheusRuleGroup{
			{
				Name: "group-a",
				Rules: []k8s.Rule{
					&k8s.AlertingRule{Name: "InactiveRule", Type: k8s.RuleTypeAlerting},
					&k8s.AlertingRule{
						Name: "FiringWithoutNamespaceLabel",
						Type: k8s.RuleTypeAlerting,
						Alerts: []k8s.PrometheusRuleAlert{
							{State: "firing", Labels: map[string]string{"alertname": "FiringWithoutNamespaceLabel", "severity": "warning"}},
						},
					},
					&k8s.RecordingRule{Name: "record:foo", Type: k8s.RuleTypeRecording, Query: "vector(1)"},
				},
			},
		},
	}
	client := f.client(t)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{
		Labels: map[string]string{"namespace": "ns1"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("expected 1 group, got %d", len(groups))
	}
	if len(groups[0].Rules) != 3 {
		t.Fatalf("expected 3 rules, got %d", len(groups[0].Rules))
	}
}

func TestEnrichRules_NamespaceAndSeverityStillFilters(t *testing.T) {
	f := grFixture{
		groups:        threeAlertGroup(),
		relabelConfig: dropAlert2ReplaceAlert1Severity(),
	}
	client := f.client(t)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{
		State: "firing",
		Labels: map[string]string{
			"namespace": "ns1",
			"severity":  "critical",
		},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("expected 1 group, got %d", len(groups))
	}
	alerts := groups[0].Rules[0].(*k8s.AlertingRule).Alerts
	if len(alerts) != 1 {
		t.Fatalf("expected 1 alert, got %d", len(alerts))
	}
	if alerts[0].Labels["alertname"] != "Alert1" {
		t.Errorf("expected Alert1, got %v", alerts[0].Labels)
	}
}

func promDuration(s string) *monitoringv1.Duration {
	d := monitoringv1.Duration(s)
	return &d
}

func TestEnrichRules_MatchesPrometheusDayDuration(t *testing.T) {
	mockK8s := &testutils.MockClient{
		PrometheusAlertsFunc: func() k8s.PrometheusAlertsInterface {
			return &testutils.MockPrometheusAlertsInterface{
				FetchRulesFunc: func(_ context.Context, _ k8s.GetRulesRequest) ([]k8s.PrometheusRuleGroup, []string, error) {
					return []k8s.PrometheusRuleGroup{
						{
							Name: "group-a",
							Rules: []k8s.Rule{
								&k8s.AlertingRule{
									Name:     "DayForRule",
									Type:     k8s.RuleTypeAlerting,
									Query:    "up == 0",
									Duration: (24 * time.Hour).Seconds(),
									Labels:   map[string]string{"severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
								},
							},
						},
					}, nil, nil
				},
			}
		},
		RelabeledRulesFunc: func() k8s.RelabeledRulesInterface {
			return &testutils.MockRelabeledRulesInterface{
				ListFunc: func(_ context.Context) []monitoringv1.Rule {
					return []monitoringv1.Rule{
						{
							Alert: "DayForRule",
							Expr:  intstr.FromString("up == 0"),
							For:   promDuration("1d"),
							Labels: map[string]string{
								"severity":           "warning",
								k8s.AlertRuleLabelId: "rid-day",
							},
						},
						{
							Alert: "DayForRule",
							Expr:  intstr.FromString("up == 0"),
							For:   promDuration("5m"),
							Labels: map[string]string{
								"severity":           "warning",
								k8s.AlertRuleLabelId: "rid-five-min",
							},
						},
					}
				},
				ConfigFunc:  func() []*relabel.Config { return []*relabel.Config{} },
				OriginsByID: map[string][]k8s.RuleOrigin{"rid-day": originFor("group-a", map[string]string{"severity": "warning"})},
			}
		},
	}
	client := management.New(context.Background(), mockK8s)

	groups, _, err := client.EnrichRules(context.Background(), k8s.GetRulesRequest{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(groups) != 1 || len(groups[0].Rules) != 1 {
		t.Fatalf("expected 1 group with 1 rule")
	}
	got := groups[0].Rules[0].(*k8s.AlertingRule).Labels[k8s.AlertRuleLabelId]
	if got != "rid-day" {
		t.Errorf("expected AlertRuleLabelId=rid-day, got %q", got)
	}
}

// Recording rules that carry a management ID deduplicate like alerting
// rules; the ID identifies one managed rule regardless of how many copies
// Prometheus serves.
func TestEnrichRules_DedupsRecordingRulesWithSameID(t *testing.T) {
	recA := &k8s.RecordingRule{
		Name:  "instance:node_cpu:ratio",
		Type:  k8s.RuleTypeRecording,
		Query: "sum(rate(node_cpu_seconds_total[5m]))",
		Labels: map[string]string{
			k8s.AlertRuleLabelId: "rid-rec",
		},
	}
	recB := &k8s.RecordingRule{
		Name:  "instance:node_cpu:ratio",
		Type:  k8s.RuleTypeRecording,
		Query: "sum(rate(node_cpu_seconds_total[5m]))",
		Labels: map[string]string{
			k8s.AlertRuleLabelId: "rid-rec",
		},
	}
	recOther := &k8s.RecordingRule{
		Name:  "other:rule",
		Type:  k8s.RuleTypeRecording,
		Query: "vector(1)",
		Labels: map[string]string{
			k8s.AlertRuleLabelId: "rid-other",
		},
	}

	fixture := grFixture{groups: []k8s.PrometheusRuleGroup{
		{Name: "group-a", Rules: []k8s.Rule{recA, recB, recOther}},
	}}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 2)
}

// The operator's namespace enforcer never descends into aggregate parameters,
// so the canonical form must not inject the namespace matcher there either;
// otherwise user rules like quantile(scalar(x), ...) never match their cache
// entry and lose their management ID.
func TestEnrichRules_UserRuleWithSelectorInAggregateParam(t *testing.T) {
	const alertName = "Foo"
	forDuration := monitoringv1.Duration("5m")

	cached := monitoringv1.Rule{
		Alert: alertName,
		Expr:  intstr.FromString(`quantile(scalar(quantile_param), rate(http_requests_total[5m]))`),
		For:   &forDuration,
		Labels: map[string]string{
			managementlabels.AlertNameLabel:  alertName,
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "rid-1",
			k8s.PrometheusRuleLabelNamespace: "ns1",
			k8s.PrometheusRuleLabelName:      "foo",
		},
	}

	served := &k8s.AlertingRule{
		Name:     alertName,
		Type:     k8s.RuleTypeAlerting,
		Query:    `quantile(scalar(quantile_param), rate(http_requests_total{namespace="ns1"}[5m]))`,
		Duration: 300,
		State:    "inactive",
		Labels: map[string]string{
			"namespace":          "ns1",
			"severity":           "warning",
			k8s.AlertSourceLabel: k8s.AlertSourceUser,
		},
	}

	fixture := grFixture{
		userWorkloadByID: map[string]bool{"rid-1": true},
		groups:           []k8s.PrometheusRuleGroup{{Name: "group-a", Rules: []k8s.Rule{served}}},
		relabelRules:     []monitoringv1.Rule{cached},
		originsByID:      map[string][]k8s.RuleOrigin{"rid-1": originFor("group-a", map[string]string{"severity": "warning"})},
	}

	groups, _, err := fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
	require.NoError(t, err)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Rules, 1)

	rule := groups[0].Rules[0].(*k8s.AlertingRule)
	require.Equal(t, "rid-1", rule.Labels[k8s.AlertRuleLabelId])
	require.Equal(t, "ns1", rule.Labels[k8s.PrometheusRuleLabelNamespace])
}

func TestEnrichRules_ClassifiesAlertingRules(t *testing.T) {
	platformGroups := []k8s.PrometheusRuleGroup{
		{
			Name: "group-etcd",
			Rules: []k8s.Rule{
				&k8s.AlertingRule{
					Name:   "EtcdHighNumberOfFailedGRPCRequests",
					Type:   k8s.RuleTypeAlerting,
					Query:  "up == 0",
					Labels: map[string]string{"severity": "warning", k8s.AlertSourceLabel: k8s.AlertSourcePlatform},
				},
			},
		},
	}
	userGroups := []k8s.PrometheusRuleGroup{
		{
			Name: "group-user",
			Rules: []k8s.Rule{
				&k8s.AlertingRule{
					Name:   "CustomAppDown",
					Type:   k8s.RuleTypeAlerting,
					Query:  "up == 0",
					Labels: map[string]string{"severity": "warning", "namespace": "openshift-operators", k8s.AlertSourceLabel: k8s.AlertSourceUser},
				},
			},
		},
	}

	cachedEtcdRule := func(extra map[string]string) monitoringv1.Rule {
		lbls := map[string]string{
			"severity":                       "warning",
			k8s.AlertRuleLabelId:             "rid-etcd-1",
			k8s.PrometheusRuleLabelNamespace: "openshift-etcd",
			k8s.PrometheusRuleLabelName:      "etcd-rules",
		}
		maps.Copy(lbls, extra)
		return monitoringv1.Rule{
			Alert:  "EtcdHighNumberOfFailedGRPCRequests",
			Expr:   intstr.FromString("up == 0"),
			Labels: lbls,
		}
	}
	cachedUserRule := monitoringv1.Rule{
		Alert: "CustomAppDown",
		Expr:  intstr.FromString("up == 0"),
		Labels: map[string]string{
			"severity":                       "warning",
			"namespace":                      "openshift-operators",
			k8s.AlertRuleLabelId:             "rid-user-1",
			k8s.PrometheusRuleLabelNamespace: "openshift-operators",
		},
	}

	platformOrigins := map[string][]k8s.RuleOrigin{
		"rid-etcd-1": originFor("group-etcd", map[string]string{"severity": "warning"}),
	}
	userOrigins := map[string][]k8s.RuleOrigin{
		"rid-user-1": originFor("group-user", map[string]string{"severity": "warning", "namespace": "openshift-operators"}),
	}

	tt := []struct {
		name          string
		fixture       grFixture
		wantComponent string
		wantLayer     string
	}{
		{
			name:          "platform rule classified by namespace matcher",
			fixture:       grFixture{originsByID: platformOrigins, groups: platformGroups, relabelRules: []monitoringv1.Rule{cachedEtcdRule(nil)}},
			wantComponent: "etcd",
			wantLayer:     "cluster",
		},
		{
			name: "static override labels win",
			fixture: grFixture{originsByID: platformOrigins, groups: platformGroups, relabelRules: []monitoringv1.Rule{cachedEtcdRule(map[string]string{
				k8s.AlertRuleClassificationComponentKey: "compute",
				k8s.AlertRuleClassificationLayerKey:     "cluster",
			})}},
			wantComponent: "compute",
			wantLayer:     "cluster",
		},
		{
			name: "invalid component override ignored",
			fixture: grFixture{originsByID: platformOrigins, groups: platformGroups, relabelRules: []monitoringv1.Rule{cachedEtcdRule(map[string]string{
				k8s.AlertRuleClassificationComponentKey: "In valid!",
			})}},
			wantComponent: "etcd",
			wantLayer:     "cluster",
		},
		{
			name: "invalid layer override ignored",
			fixture: grFixture{originsByID: platformOrigins, groups: platformGroups, relabelRules: []monitoringv1.Rule{cachedEtcdRule(map[string]string{
				k8s.AlertRuleClassificationLayerKey: "Cluster",
			})}},
			wantComponent: "etcd",
			wantLayer:     "cluster",
		},
		{
			name: "dynamic _from labels are not resolved on rules",
			fixture: grFixture{originsByID: platformOrigins, groups: platformGroups, relabelRules: []monitoringv1.Rule{cachedEtcdRule(map[string]string{
				k8s.AlertRuleClassificationComponentFromKey: "custom_component",
			})}},
			wantComponent: "etcd",
			wantLayer:     "cluster",
		},
		{
			name:          "rule without cache match falls back to source layer",
			fixture:       grFixture{groups: platformGroups},
			wantComponent: "others",
			wantLayer:     "cluster",
		},
		{
			name:          "user rule classified by workload namespace matcher",
			fixture:       grFixture{originsByID: userOrigins, groups: userGroups, relabelRules: []monitoringv1.Rule{cachedUserRule}},
			wantComponent: "openshift-operators",
			wantLayer:     "namespace",
		},
	}

	for _, tc := range tt {
		t.Run(tc.name, func(t *testing.T) {
			groups, _, err := tc.fixture.client(t).EnrichRules(context.Background(), k8s.GetRulesRequest{})
			require.NoError(t, err)
			require.Len(t, groups, 1)
			require.Len(t, groups[0].Rules, 1)
			rule := groups[0].Rules[0].(*k8s.AlertingRule)
			require.Equal(t, tc.wantComponent, rule.AlertComponent)
			require.Equal(t, tc.wantLayer, rule.AlertLayer)
		})
	}
}
