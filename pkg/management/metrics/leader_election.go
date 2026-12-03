package metrics

import (
	"context"
	"fmt"
	"os"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	coordinationv1client "k8s.io/client-go/kubernetes/typed/coordination/v1"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/leaderelection"
	"k8s.io/client-go/tools/leaderelection/resourcelock"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

const (
	// OpenShift defaults tolerate at least 60 seconds of API disruption.
	leaseDuration = 137 * time.Second
	leaseRenew    = 107 * time.Second
	leaseRetry    = 26 * time.Second

	// Bound shutdown even if the API is unavailable.
	leaderElectionStopTimeout = 15 * time.Second
	leaseReleaseTimeout       = 5 * time.Second
)

// startLeaderElection sets up Lease-based leader election for the alerts
// metrics and connects its leadership lifecycle to the collector. The
// returned function waits for the elector and its best-effort shutdown
// release, up to the stop timeout. It is safe to call multiple times.
func startLeaderElection(ctx context.Context, kubeConfig *rest.Config, namespace string, onStartedLeading func(context.Context), onStoppedLeading func()) (func(), error) {
	coordClient, err := coordinationv1client.NewForConfig(kubeConfig)
	if err != nil {
		return nil, fmt.Errorf("create coordination client: %w", err)
	}

	identity, err := os.Hostname()
	if err != nil {
		return nil, fmt.Errorf("get hostname: %w", err)
	}

	lock := &resourcelock.LeaseLock{
		LeaseMeta: metav1.ObjectMeta{
			Name:      k8s.MetricsLeaderLeaseName,
			Namespace: namespace,
		},
		Client: coordClient,
		LockConfig: resourcelock.ResourceLockConfig{
			Identity: identity,
		},
	}

	le, err := leaderelection.NewLeaderElector(leaderelection.LeaderElectionConfig{
		Lock:          lock,
		LeaseDuration: leaseDuration,
		RenewDeadline: leaseRenew,
		RetryPeriod:   leaseRetry,
		// ReleaseOnCancel must remain false. With release enabled, the release
		// attempt after a failed renewal runs before OnStoppedLeading fires and
		// can itself block for the RenewDeadline, so this replica would keep
		// exposing metrics while the expired Lease is acquired by another
		// replica, producing duplicate alert series. Without release, leadership
		// stops as soon as renewal gives up. Release explicitly on shutdown
		// only after the last OnStoppedLeading callback has completed.
		ReleaseOnCancel: false,
		Callbacks: leaderelection.LeaderCallbacks{
			OnStartedLeading: onStartedLeading,
			OnStoppedLeading: onStoppedLeading,
			OnNewLeader: func(identity string) {
				metricsLog.Infof("new leader for alert management metrics: %s", identity)
			},
		},
	})
	if err != nil {
		return nil, fmt.Errorf("create leader elector: %w", err)
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		runLeaderElection(ctx, le.Run)
		releaseCtx, cancel := context.WithTimeout(context.Background(), leaseReleaseTimeout)
		defer cancel()
		if err := releaseMetricsLease(releaseCtx, coordClient.Leases(namespace), identity); err != nil {
			metricsLog.WithError(err).Warn("failed to release metrics Lease on shutdown; it expires on its own")
		}
	}()

	var once sync.Once
	return func() {
		once.Do(func() {
			select {
			case <-done:
			case <-time.After(leaderElectionStopTimeout):
				metricsLog.Warn("timed out waiting for the metrics leader election to stop; the lease expires on its own")
			}
		})
	}, nil
}

func releaseMetricsLease(ctx context.Context, leases coordinationv1client.LeaseInterface, identity string) error {
	lease, err := leases.Get(ctx, k8s.MetricsLeaderLeaseName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if lease.Spec.HolderIdentity == nil || *lease.Spec.HolderIdentity != identity {
		return nil
	}
	// Update uses the resource version from Get; it cannot clear a Lease
	// that another replica has acquired in the meantime.
	holder, duration, renewTime := "", int32(1), metav1.NowMicro()
	lease.Spec.HolderIdentity = &holder
	lease.Spec.LeaseDurationSeconds = &duration
	lease.Spec.RenewTime = &renewTime
	_, err = leases.Update(ctx, lease, metav1.UpdateOptions{})
	return err
}

// runLeaderElection rejoins after losing a lease, until the server shuts down.
func runLeaderElection(ctx context.Context, run func(context.Context)) {
	for ctx.Err() == nil {
		run(ctx)
	}
}
