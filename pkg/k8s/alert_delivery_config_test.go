package k8s

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/prometheus/common/model"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/stretchr/testify/require"
)

func TestAlertRelabelingUsesUpstreamMetadata(t *testing.T) {
	for _, upstreamBackend := range []string{"", "original"} {
		t.Run("upstream="+upstreamBackend, func(t *testing.T) {
			alertsProm := []PrometheusAlert{{Labels: map[string]string{"alertname": "Collision", AlertBackendLabel: upstreamBackend}, State: "firing"}}

			applyAlertMetadata(alertsProm, AlertSourcePlatform, AlertBackendProm)

			copyBackend := relabel.DefaultRelabelConfig
			copyBackend.NameValidationScheme = model.UTF8Validation
			copyBackend.SourceLabels = model.LabelNames{AlertBackendLabel}
			copyBackend.TargetLabel = "copied_backend"

			drop := relabel.DefaultRelabelConfig
			drop.Action = relabel.Drop
			drop.SourceLabels = model.LabelNames{AlertBackendLabel}
			drop.Regex = relabel.MustNewRegexp("original|prom")

			configs := []*relabel.Config{&copyBackend, &drop}

			enriched, keep := alertsProm[0].ApplyRelabelConfigs(configs...)
			require.Equal(t, upstreamBackend != "original", keep)
			require.Equal(t, upstreamBackend, enriched.Labels["copied_backend"])
			require.Equal(t, AlertBackendProm, enriched.Labels[AlertBackendLabel])
			require.Equal(t, AlertSourcePlatform, enriched.Labels[AlertSourceLabel])
			require.Equal(t, AlertBackendProm, alertsProm[0].Labels[AlertBackendLabel], "receiver stays unmodified")
			require.NotContains(t, alertsProm[0].Labels, "copied_backend", "receiver stays unmodified")
		})
	}
}

func TestApplyRelabelConfigsReturnsDeepCopy(t *testing.T) {
	original := PrometheusAlert{
		Labels:         map[string]string{"alertname": "Deep"},
		Annotations:    map[string]string{"summary": "upstream"},
		originalLabels: map[string]string{"alertname": "Deep"},
		State:          "firing",
	}

	enriched, keep := original.ApplyRelabelConfigs()
	require.True(t, keep)

	enriched.Labels["alertname"] = "mutated"
	enriched.Annotations["summary"] = "mutated"
	enriched.originalLabels["alertname"] = "mutated"

	require.Equal(t, "Deep", original.Labels["alertname"], "receiver stays unmodified")
	require.Equal(t, "upstream", original.Annotations["summary"], "receiver stays unmodified")
	require.Equal(t, "Deep", original.originalLabels["alertname"], "receiver stays unmodified")
}

func TestApplyRelabelConfigsKeepsNilMapsNil(t *testing.T) {
	original := PrometheusAlert{Labels: map[string]string{"alertname": "Deep"}}

	enriched, keep := original.ApplyRelabelConfigs()
	require.True(t, keep)

	require.Nil(t, enriched.Annotations)
	require.Nil(t, enriched.originalLabels)
}

func TestEnrichActiveAtPreservesGenuineReservedLabels(t *testing.T) {
	now := time.Now().UTC()
	for _, name := range []string{AlertSourceLabel, AlertBackendLabel} {
		t.Run(name, func(t *testing.T) {
			prom := []PrometheusAlert{
				{Labels: map[string]string{"alertname": "Collision", name: "a"}, State: "firing", ActiveAt: now.Add(-time.Hour)},
				{Labels: map[string]string{"alertname": "Collision", name: "b"}, State: "firing", ActiveAt: now.Add(-2 * time.Hour)},
			}
			am := []PrometheusAlert{
				{Labels: map[string]string{"alertname": "Collision", name: "a"}, ActiveAt: now},
				{Labels: map[string]string{"alertname": "Collision", name: "b"}, ActiveAt: now},
			}

			applyAlertMetadata(prom, AlertSourcePlatform, AlertBackendProm)
			applyAlertMetadata(am, AlertSourcePlatform, AlertBackendAM)

			enrichActiveAt(am, prom, nil)

			require.Equal(t, prom[0].ActiveAt, am[0].ActiveAt)
			require.Equal(t, prom[1].ActiveAt, am[1].ActiveAt)
		})
	}
}

func TestEnrichActiveAtRejectsAmbiguousOccurrences(t *testing.T) {
	firedAt := time.Now().UTC()
	for _, tc := range []struct {
		name     string
		state    string
		activeAt time.Time
		match    bool
	}{
		{name: "same firing occurrence", state: "firing", activeAt: firedAt.Add(-time.Minute), match: true},
		{name: "pending instance cannot replace firing occurrence", state: "pending", activeAt: firedAt.Add(-time.Minute)},
		{name: "reactivated pending instance", state: "pending", activeAt: firedAt.Add(time.Minute)},
		{name: "reactivated firing instance", state: "firing", activeAt: firedAt.Add(time.Minute)},
		{name: "clock skew remains ambiguous", state: "firing", activeAt: firedAt.Add(time.Millisecond)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			am := []PrometheusAlert{{Labels: map[string]string{"alertname": "Occurrence"}, ActiveAt: firedAt}}
			prom := []PrometheusAlert{{Labels: map[string]string{"alertname": "Occurrence"}, State: tc.state, ActiveAt: tc.activeAt}}

			enrichActiveAt(am, prom, nil)

			want := firedAt
			if tc.match {
				want = tc.activeAt
			}
			require.Equal(t, want, am[0].ActiveAt)
		})
	}
}

func TestEnrichActiveAtChecksEveryExternalLabel(t *testing.T) {
	for _, name := range []string{"cluster", "custom_rollout_label"} {
		for _, read := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/read=%t", name, read), func(t *testing.T) {
				config := &alertDeliveryConfig{}
				config.Global.ExternalLabels = map[string]string{name: "config-replica"}

				amLabels := map[string]string{"alertname": "External", name: "config-replica"}
				if read {
					copyLabel := relabel.DefaultRelabelConfig
					copyLabel.SourceLabels = model.LabelNames{model.LabelName(name)}
					copyLabel.TargetLabel = "copied"
					config.Alerting.RelabelConfigs = []*relabel.Config{&copyLabel}
					amLabels["copied"] = "config-replica"
				}

				now := time.Now().UTC()
				am := []PrometheusAlert{{Labels: amLabels, ActiveAt: now}}
				prom := []PrometheusAlert{{Labels: map[string]string{"alertname": "External"}, State: "firing", ActiveAt: now.Add(-time.Hour)}}

				enrichActiveAt(am, prom, config)

				// A rule that reads the label makes its absence on the
				// Prometheus side ambiguous; an unread default can match.
				want := now
				if !read {
					want = prom[0].ActiveAt
				}
				require.Equal(t, want, am[0].ActiveAt)
			})
		}
	}
}

func TestDeliveryConfigCache(t *testing.T) {
	pa := &prometheusAlerts{}
	var calls atomic.Int32
	get := func(ctx context.Context) ([]byte, error) {
		calls.Add(1)
		deadline, ok := ctx.Deadline()
		if !ok || time.Until(deadline) > alertDeliveryConfigTimeout {
			return nil, errors.New("configuration fetch is not bounded")
		}
		return []byte(`{"status":"success","data":{"yaml":"global: {}"}}`), nil
	}
	var wg sync.WaitGroup
	errorsCh := make(chan error, 8)
	for range 8 {
		wg.Go(func() {
			config, err := pa.cachedAlertDeliveryConfig(context.Background(), "route/platform", get)
			if err == nil && config == nil {
				err = errors.New("parsed configuration is nil")
			}
			errorsCh <- err
		})
	}
	wg.Wait()
	close(errorsCh)
	for err := range errorsCh {
		require.NoError(t, err)
	}
	require.EqualValues(t, 1, calls.Load(), "concurrent callers share the parsed configuration")
	_, err := pa.cachedAlertDeliveryConfig(context.Background(), "service/platform", get)
	require.NoError(t, err)
	require.EqualValues(t, 2, calls.Load(), "route and service settings must not share a key")
	pa.deliveryConfigMu.Lock()
	entry := pa.deliveryConfigs["route/platform"]
	entry.expiresAt = time.Now().Add(-time.Second)
	pa.deliveryConfigs["route/platform"] = entry
	pa.deliveryConfigMu.Unlock()
	_, err = pa.cachedAlertDeliveryConfig(context.Background(), "route/platform", get)
	require.NoError(t, err)
	require.EqualValues(t, 3, calls.Load(), "expired configuration must refresh")
}

func TestDeliveryConfigCacheFailureAndCancellation(t *testing.T) {
	pa := &prometheusAlerts{}
	calls := 0
	get := func(context.Context) ([]byte, error) {
		calls++
		return nil, errors.New("unavailable")
	}
	for range 2 {
		_, err := pa.cachedAlertDeliveryConfig(context.Background(), "route/platform", get)
		require.Error(t, err)
	}
	require.Equal(t, 1, calls, "cache failures briefly to avoid repeated blocking requests")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := pa.cachedAlertDeliveryConfig(ctx, "route/canceled", get)
	require.ErrorIs(t, err, context.Canceled)
	_, exists := pa.deliveryConfigs["route/canceled"]
	require.False(t, exists, "a canceled caller must not poison the shared cache")
}

func TestDeliveryConfigCacheIsolatesDeniedCaller(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pa := &prometheusAlerts{}
		denied := &upstreamHTTPError{statusCode: http.StatusForbidden}
		deniedResult := make(chan error, 1)
		releaseDenied := make(chan struct{})
		defer close(releaseDenied)
		go func() {
			_, err := pa.cachedAlertDeliveryConfig(WithBearerToken(t.Context(), "denied"), "route/platform", func(ctx context.Context) ([]byte, error) {
				select {
				case <-releaseDenied:
					return nil, denied
				case <-ctx.Done():
					return nil, denied
				}
			})
			deniedResult <- err
		}()
		synctest.Wait()

		config, err := pa.cachedAlertDeliveryConfig(t.Context(), "route/platform", func(context.Context) ([]byte, error) {
			return []byte(`{"status":"success","data":{"yaml":"global: {}"}}`), nil
		})
		require.NoError(t, err)
		require.NotNil(t, config)
		select {
		case err := <-deniedResult:
			t.Fatalf("denied fetch finished before release: %v", err)
		default:
		}
	})
}

func TestDeliveryConfigCacheCanceledWaiterDoesNotCancelFetch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pa := &prometheusAlerts{}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		release := make(chan struct{})
		released := false
		defer func() {
			if !released {
				close(release)
			}
		}()
		first, second := make(chan error, 1), make(chan error, 1)
		go func() {
			_, err := pa.cachedAlertDeliveryConfig(ctx, "route/platform", func(fetchCtx context.Context) ([]byte, error) {
				select {
				case <-release:
					return []byte(`{"status":"success","data":{"yaml":"global: {}"}}`), nil
				case <-fetchCtx.Done():
					return nil, fetchCtx.Err()
				}
			})
			first <- err
		}()
		synctest.Wait()
		go func() {
			_, err := pa.cachedAlertDeliveryConfig(t.Context(), "route/platform", func(context.Context) ([]byte, error) {
				return nil, errors.New("second caller must share the in-flight fetch")
			})
			second <- err
		}()
		synctest.Wait()

		cancel()
		require.ErrorIs(t, <-first, context.Canceled)
		close(release)
		released = true
		require.NoError(t, <-second)
	})
}

func TestDeliveryConfigCacheNegativeEntryPerToken(t *testing.T) {
	pa := &prometheusAlerts{}
	calls := 0
	get := func(context.Context) ([]byte, error) {
		calls++
		return nil, errors.New("config endpoint down")
	}
	ctx := WithBearerToken(t.Context(), "token-1")
	for range 2 {
		_, err := pa.cachedAlertDeliveryConfig(ctx, "route/platform", get)
		require.Error(t, err)
	}
	require.Equal(t, 1, calls, "a failing config endpoint must not be retried on every request")

	// A different token does not reuse another token's negative entry.
	_, err := pa.cachedAlertDeliveryConfig(WithBearerToken(t.Context(), "token-2"), "route/platform", get)
	require.Error(t, err)
	require.Equal(t, 2, calls, "negative entries are scoped to the caller's token")

	// An expired negative entry is fetched again.
	pa.deliveryConfigMu.Lock()
	for key, entry := range pa.deliveryConfigs {
		if key != "route/platform" {
			entry.expiresAt = time.Now().Add(-time.Second)
			pa.deliveryConfigs[key] = entry
		}
	}
	pa.deliveryConfigMu.Unlock()
	_, err = pa.cachedAlertDeliveryConfig(ctx, "route/platform", get)
	require.Error(t, err)
	require.Equal(t, 3, calls, "an expired negative entry must be fetched again")
}
