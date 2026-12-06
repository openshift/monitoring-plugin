package k8s

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestWaitForCacheSyncReturnsWhenSynced(t *testing.T) {
	err := waitForCacheSync(context.Background(), "Test informer", func() bool { return true })
	require.NoError(t, err)
}

func TestWaitForCacheSyncFailsWhenNeverSynced(t *testing.T) {
	// A short parent deadline composes with the helper's own timeout,
	// so the test fails fast instead of waiting the full 30 seconds.
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	err := waitForCacheSync(ctx, "Test informer", func() bool { return false })
	require.ErrorContains(t, err, "failed to sync Test informer")
}

func TestWaitForCacheSyncFailsOnCancelledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	err := waitForCacheSync(ctx, "Test informer", func() bool { return false })
	require.ErrorContains(t, err, "failed to sync Test informer")
}
