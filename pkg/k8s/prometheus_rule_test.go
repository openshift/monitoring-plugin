package k8s

import (
	"context"
	"testing"
	"time"

	monitoringv1 "github.com/prometheus-operator/prometheus-operator/pkg/apis/monitoring/v1"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/tools/cache"
)

// unsupportedWatchListClient marks the test's fake client as not
// supporting WatchList semantics, so the reflector falls back to the
// legacy list+watch flow, which the fake watch can serve. A fake watch
// never sends the initial-events bookmark a WatchList stream requires.
type unsupportedWatchListClient struct{}

func (unsupportedWatchListClient) IsWatchListSemanticsUnSupported() bool { return true }

// TestOnRuleChangeInvalidatesNamespaceCache covers the wiring that keeps the
// user-rule namespace list fresh: a PrometheusRule event must drop the cached
// list so the next no-namespace fan-out rebuilds it from the informer store
// instead of serving a stale list until the cache TTL expires.
func TestOnRuleChangeInvalidatesNamespaceCache(t *testing.T) {
	fakeWatch := watch.NewFake()
	lw := cache.ToListWatcherWithWatchListSemantics(&cache.ListWatch{
		ListWithContextFunc: func(_ context.Context, _ metav1.ListOptions) (runtime.Object, error) {
			return &monitoringv1.PrometheusRuleList{}, nil
		},
		WatchFuncWithContext: func(_ context.Context, _ metav1.ListOptions) (watch.Interface, error) {
			return fakeWatch, nil
		},
	}, unsupportedWatchListClient{})
	informer := cache.NewSharedIndexInformer(lw, &monitoringv1.PrometheusRule{}, 0, cache.Indexers{})

	nsCache := newNamespaceCache(time.Minute)
	nsCache.set([]string{"stale-ns"})

	prm := &prometheusRuleManager{informer: informer}
	require.NoError(t, prm.onRuleChange(nsCache.invalidate))

	stopCh := make(chan struct{})
	defer close(stopCh)
	go informer.Run(stopCh)
	require.True(t, cache.WaitForNamedCacheSync(t.Name(), stopCh, informer.HasSynced))

	fakeWatch.Add(&monitoringv1.PrometheusRule{
		ObjectMeta: metav1.ObjectMeta{Namespace: "ns-new", Name: "rule"},
	})

	require.Eventually(t, func() bool {
		_, ok := nsCache.get()
		return !ok
	}, 10*time.Second, 5*time.Millisecond, "cached namespace list not dropped after a rule event")
}
