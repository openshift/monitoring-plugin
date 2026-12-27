package metrics

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

func TestLeaderElectionRejoinsAfterLeaseLoss(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	attempts := make(chan struct{}, 3)
	done := make(chan struct{})
	go func() {
		calls := 0

		runLeaderElection(ctx, func(ctx context.Context) {
			calls++
			attempts <- struct{}{}

			if calls > 1 {
				<-ctx.Done()
			}
		}, func() {})
		close(done)
	}()

	for range 2 {
		select {
		case <-attempts:
		case <-time.After(time.Second):
			t.Fatal("replica did not rejoin election after losing lease")
		}
	}

	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("leader election continued after shutdown")
	}
	if len(attempts) != 0 {
		t.Fatal("new election started after shutdown")
	}
}

func TestLeaderElectionFencesCollectorBeforeLeaseRelease(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	events := make(chan string, 4)
	done := make(chan struct{})
	go func() {
		defer close(done)
		calls := 0
		runLeaderElection(ctx, func(ctx context.Context) {
			calls++
			events <- "collect"
			if calls > 1 {
				<-ctx.Done()
			}
		}, func() {
			events <- "release"
		})
	}()

	// A lease loss releases the lease before the election is rejoined.
	for _, want := range []string{"collect", "release"} {
		select {
		case got := <-events:
			if got != want {
				t.Fatalf("expected event %q, got %q", want, got)
			}
		case <-time.After(time.Second):
			t.Fatalf("expected event %q, got nothing", want)
		}
	}

	cancel()

	// Shutdown releases the lease only after the collector stopped.
	for _, want := range []string{"collect", "release"} {
		select {
		case got := <-events:
			if got != want {
				t.Fatalf("expected event %q, got %q", want, got)
			}
		case <-time.After(time.Second):
			t.Fatalf("expected event %q, got nothing", want)
		}
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("leader election continued after shutdown")
	}
}
func TestStartLeaderElectionSkipsWhenKubeconfigSet(t *testing.T) {
	// A locally started backend (KUBECONFIG set) must never join the
	// election and steal the lease from the deployed plugin replicas.
	t.Setenv("KUBECONFIG", "/tmp/not-a-real-kubeconfig")
	t.Setenv("POD_NAME", "")

	wait, err := startLeaderElection(context.Background(), &rest.Config{}, k8s.ClusterMonitoringNamespace, func(context.Context) {}, func() {})
	require.NoError(t, err)
	require.NotNil(t, wait)

	waited := make(chan struct{})
	go func() {
		wait()
		close(waited)
	}()
	select {
	case <-waited:
	case <-time.After(time.Second):
		t.Fatal("the wait function must return immediately when the election is skipped")
	}
}
