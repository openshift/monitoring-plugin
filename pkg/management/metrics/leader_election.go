package metrics

import (
	"context"
	"fmt"
	"os"
	"sync"
	"sync/atomic"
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

	// Bound for holding the Lease while the HTTP server drains in-flight
	// scrapes after a shutdown signal. The drain itself is bounded (10s), so
	// this only guards against a drain that never signals completion.
	leaseDrainWaitTimeout = 12 * time.Second
)

// startLeaderElection sets up Lease-based leader election for the alerts
// metrics and connects its leadership lifecycle to the collector. The
// returned start function begins the election; call it once the HTTP
// listener is bound, so a replica that cannot serve never becomes leader.
// The returned wait function stops the elector and waits, with a timeout,
// for its best-effort Lease release. Both are safe to call multiple times.
//
// releaseAfter, when not nil, is closed once the HTTP server finished
// draining after ctx was cancelled. The elector keeps renewing the Lease
// (and the collector keeps its snapshots) until the drain attempt finishes,
// bounded by leaseDrainWaitTimeout, so in-flight scrapes served by this
// replica complete before a newly elected replica serves the same series.
func startLeaderElection(ctx context.Context, kubeConfig *rest.Config, namespace string, releaseAfter <-chan struct{}, onStartedLeading func(context.Context), onStoppedLeading func()) (func(), func(), error) {
	coordClient, err := coordinationv1client.NewForConfig(kubeConfig)
	if err != nil {
		return nil, nil, fmt.Errorf("create coordination client: %w", err)
	}

	identity, err := os.Hostname()
	if err != nil {
		return nil, nil, fmt.Errorf("get hostname: %w", err)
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

	// Track the active term, not just the last observed Lease holder: after
	// renewal fails, this replica can be acquiring again with a stale record.
	var leading atomic.Bool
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
			OnStartedLeading: func(ctx context.Context) {
				leading.Store(true)
				onStartedLeading(ctx)
			},
			OnStoppedLeading: func() {
				leading.Store(false)
				onStoppedLeading()
			},
			OnNewLeader: func(string) {
				// Debug level, and without the identity: the identity is a
				// replica hostname, which does not belong in logs.
				metricsLog.Debug("another replica acquired the metrics leader Lease")
			},
		},
	})
	if err != nil {
		return nil, nil, fmt.Errorf("create leader elector: %w", err)
	}

	// The elector renews independently of ctx: ctx's cancellation starts the
	// HTTP drain, and leadership (with the collector's snapshots) must
	// survive it. The elector context is cancelled only after the drain
	// finished, or the drain wait timed out.
	electorCtx, cancelElector := context.WithCancel(context.Background())
	done := make(chan struct{})
	run := func() {
		defer close(done)
		drainDone := make(chan struct{})
		go func() {
			defer close(drainDone)
			select {
			case <-ctx.Done():
			case <-electorCtx.Done():
			}
			// Stop a follower's acquisition immediately. Even if a Lease
			// write was in flight, don't explicitly release it before drain.
			if !leading.Load() {
				cancelElector()
			}
			if releaseAfter != nil {
				select {
				case <-releaseAfter:
				case <-time.After(leaseDrainWaitTimeout):
					metricsLog.Warn("timed out waiting for the HTTP drain; releasing the metrics Lease")
				}
			}
			cancelElector()
		}()
		rejoinUntilStopped(ctx, electorCtx, func() { le.Run(electorCtx) })
		<-drainDone
		releaseCtx, cancel := context.WithTimeout(context.Background(), leaseReleaseTimeout)
		defer cancel()
		if err := releaseMetricsLease(releaseCtx, coordClient.Leases(namespace), identity); err != nil {
			metricsLog.WithError(err).Warn("failed to release metrics Lease on shutdown; it expires on its own")
		}
	}

	var launch sync.Once
	start := func() { launch.Do(func() { go run() }) }
	wait := sync.OnceFunc(func() {
		// A failed startup may stop the elector before the listener is bound.
		launch.Do(func() { close(done) })
		cancelElector()
		select {
		case <-done:
		case <-time.After(leaderElectionStopTimeout):
			metricsLog.Warn("timed out waiting for the metrics leader election to stop; the lease expires on its own")
		}
	})
	return start, wait, nil
}

// rejoinUntilStopped runs election rounds until a round ends with either
// context cancelled. A round that ends naturally (leadership lost) makes the
// next round rejoin the election, so a replica that lost its Lease keeps
// trying to lead again.
func rejoinUntilStopped(ctx, electorCtx context.Context, elect func()) {
	for {
		elect()
		if electorCtx.Err() != nil || ctx.Err() != nil {
			return
		}
	}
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
