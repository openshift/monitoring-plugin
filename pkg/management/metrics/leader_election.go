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

	// Bound for waiting on the leader elector during shutdown: releasing
	// the lease is a single API call, and the lease expires on its own
	// after leaseDuration even when the release cannot be delivered.
	leaderElectionStopTimeout = 15 * time.Second

	// Bound for the lease release itself; it fits inside
	// leaderElectionStopTimeout.
	leaseReleaseTimeout = 10 * time.Second
)

// startLeaderElection sets up Lease-based leader election for the alerts
// metrics and connects its leadership lifecycle to the collector. The
// returned function blocks until the elector has stopped and released its
// lease after ctx is cancelled; it is safe to call multiple times.
func startLeaderElection(ctx context.Context, kubeConfig *rest.Config, namespace string, onStartedLeading func(context.Context), onStoppedLeading func()) (func(), error) {
	// Only in-cluster replicas join the election. A backend started locally
	// against a shared cluster (loadKubeConfig prefers KUBECONFIG) must not
	// win the lease from the deployed plugin replicas, which would stop them
	// serving alert metrics until the local process exits. POD_NAME (the
	// downward API) overrides the identity when set; a local backend can
	// opt in by setting it explicitly.
	identity := os.Getenv("POD_NAME")
	if identity == "" {
		if os.Getenv("KUBECONFIG") != "" {
			metricsLog.Info("KUBECONFIG is set; not joining the alert metrics leader election")
			return func() {}, nil
		}
		var err error
		identity, err = os.Hostname()
		if err != nil {
			return nil, fmt.Errorf("get hostname: %w", err)
		}
	}

	coordClient, err := coordinationv1client.NewForConfig(kubeConfig)
	if err != nil {
		return nil, fmt.Errorf("create coordination client: %w", err)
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
		// Releasing from inside the elector would run the lease-release
		// I/O before the collector's callback context is cancelled and
		// OnStoppedLeading fires, letting this replica publish metrics
		// while another replica acquires the expired lease. The release
		// happens in runLeaderElection, after the collector is fenced.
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
		runLeaderElection(ctx, le.Run, func() { releaseMetricsLease(lock) })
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

// runLeaderElection rejoins after losing a lease, until the server shuts down.
// Whenever run returns, the elector has already cancelled the collector's
// callback context and called OnStoppedLeading, so release never overlaps
// metric publication.
func runLeaderElection(ctx context.Context, run func(context.Context), release func()) {
	for ctx.Err() == nil {
		run(ctx)
		release()
	}
}

// releaseMetricsLease hands the metrics lease over to another replica. The
// lease is only rewritten while this replica still holds it, and the lease
// expires on its own after leaseDuration when the release cannot be
// delivered.
func releaseMetricsLease(lock *resourcelock.LeaseLock) {
	ctx, cancel := context.WithTimeout(context.Background(), leaseReleaseTimeout)
	defer cancel()

	record, _, err := lock.Get(ctx)
	if err != nil {
		if !apierrors.IsNotFound(err) {
			metricsLog.WithError(err).Warn("failed to read the metrics Lease for release")
		}
		return
	}
	if record.HolderIdentity != lock.Identity() {
		// Another replica already holds the lease.
		return
	}

	now := metav1.NewTime(time.Now())
	if err := lock.Update(ctx, resourcelock.LeaderElectionRecord{
		LeaderTransitions:    record.LeaderTransitions,
		LeaseDurationSeconds: 1,
		RenewTime:            now,
		AcquireTime:          now,
	}); err != nil {
		metricsLog.WithError(err).Warn("failed to release the metrics Lease")
	}
}
