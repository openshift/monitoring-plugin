package metrics

import (
	"context"
	"testing"
	"time"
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
