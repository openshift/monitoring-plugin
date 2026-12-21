package k8s

import (
	"context"
	"fmt"

	osmv1 "github.com/openshift/api/monitoring/v1"
	osmv1client "github.com/openshift/client-go/monitoring/clientset/versioned"
	"k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
)

type alertingRuleManager struct {
	clientset *osmv1client.Clientset
	config    *rest.Config
}

func newAlertingRuleManager(clientset *osmv1client.Clientset, config *rest.Config) *alertingRuleManager {
	return &alertingRuleManager{
		clientset: clientset,
		config:    config,
	}
}

func (arm *alertingRuleManager) Get(ctx context.Context, name string) (*osmv1.AlertingRule, bool, error) {
	ar, err := arm.clientset.MonitoringV1().AlertingRules(ClusterMonitoringNamespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		if errors.IsNotFound(err) {
			return nil, false, nil
		}

		return nil, false, err
	}

	return ar, true, nil
}

func (arm *alertingRuleManager) Create(ctx context.Context, ar osmv1.AlertingRule) (*osmv1.AlertingRule, error) {
	if ar.Namespace != "" && ar.Namespace != ClusterMonitoringNamespace {
		return nil, fmt.Errorf("invalid namespace %q: AlertingRule manager only supports %q", ar.Namespace, ClusterMonitoringNamespace)
	}

	cs, err := arm.clientsetForCtx(ctx)
	if err != nil {
		return nil, err
	}

	created, err := cs.MonitoringV1().AlertingRules(ClusterMonitoringNamespace).Create(ctx, &ar, metav1.CreateOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to create AlertingRule %s/%s: %w", ClusterMonitoringNamespace, ar.Name, err)
	}

	return created, nil
}

func (arm *alertingRuleManager) Update(ctx context.Context, ar osmv1.AlertingRule) error {
	if ar.Namespace != "" && ar.Namespace != ClusterMonitoringNamespace {
		return fmt.Errorf("invalid namespace %q: AlertingRule manager only supports %q", ar.Namespace, ClusterMonitoringNamespace)
	}

	cs, err := arm.clientsetForCtx(ctx)
	if err != nil {
		return err
	}

	_, err = cs.MonitoringV1().AlertingRules(ClusterMonitoringNamespace).Update(ctx, &ar, metav1.UpdateOptions{})
	if err != nil {
		return fmt.Errorf("failed to update AlertingRule %s/%s: %w", ClusterMonitoringNamespace, ar.Name, err)
	}

	return nil
}

func (arm *alertingRuleManager) Delete(ctx context.Context, name string) error {
	cs, err := arm.clientsetForCtx(ctx)
	if err != nil {
		return err
	}

	err = cs.MonitoringV1().AlertingRules(ClusterMonitoringNamespace).Delete(ctx, name, metav1.DeleteOptions{})
	if err != nil {
		if errors.IsNotFound(err) {
			return nil
		}
		return fmt.Errorf("failed to delete AlertingRule %s/%s: %w", ClusterMonitoringNamespace, name, err)
	}

	return nil
}

// clientsetForCtx returns a user-scoped clientset when the context carries a
// bearer token (i.e. on API handler requests), or the SA-level clientset for
// background / informer bootstrap calls.
func (arm *alertingRuleManager) clientsetForCtx(ctx context.Context) (*osmv1client.Clientset, error) {
	token := BearerTokenFromContext(ctx)
	if token == "" {
		return arm.clientset, nil
	}
	cs, err := newUserScopedClientsets(arm.config, token)
	if err != nil {
		return nil, fmt.Errorf("failed to create user-scoped clientset: %w", err)
	}
	return cs.osmV1, nil
}
