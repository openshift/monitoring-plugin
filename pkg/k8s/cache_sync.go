package k8s

import (
	"context"
	"fmt"
	"time"

	"k8s.io/client-go/tools/cache"
)

// cacheSyncTimeout bounds the initial cache synchronization of every
// informer created by NewClient. The informers themselves keep running
// with the server lifetime context; only the startup wait is bounded, so
// an API that cannot serve the initial list, for example because a CRD
// is missing or list permissions are absent, fails client construction
// instead of blocking it, and with it the whole server startup,
// indefinitely.
const cacheSyncTimeout = 30 * time.Second

// waitForCacheSync waits until the informer's cache has synced, bounded
// by cacheSyncTimeout or by the caller's context, whichever ends first.
func waitForCacheSync(ctx context.Context, name string, hasSynced cache.InformerSynced) error {
	syncCtx, cancel := context.WithTimeout(ctx, cacheSyncTimeout)
	defer cancel()

	if !cache.WaitForNamedCacheSync(name, syncCtx.Done(), hasSynced) {
		return fmt.Errorf("failed to sync %s", name)
	}
	return nil
}
