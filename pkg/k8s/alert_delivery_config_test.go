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
			// A delivered record carries the labels the ARC produced, so the
			// Alertmanager fixture must include them just like Prometheus
			// would have delivered the alert.
			amLabels := map[string]string{"alertname": "Collision", AlertBackendLabel: upstreamBackend}
			if upstreamBackend != "" {
				amLabels["copied_backend"] = upstreamBackend
			}
			alertsAM := []PrometheusAlert{{Labels: amLabels, State: "firing"}}

			applyAlertMetadata(alertsProm, AlertSourcePlatform, AlertBackendProm)
			applyAlertMetadata(alertsAM, AlertSourcePlatform, AlertBackendAM)

			copyBackend := relabel.DefaultRelabelConfig
			copyBackend.NameValidationScheme = model.UTF8Validation
			copyBackend.SourceLabels = model.LabelNames{AlertBackendLabel}
			copyBackend.TargetLabel = "copied_backend"

			drop := relabel.DefaultRelabelConfig
			drop.Action = relabel.Drop
			drop.SourceLabels = model.LabelNames{AlertBackendLabel}
			drop.Regex = relabel.MustNewRegexp("original|" + AlertBackendProm + "|" + AlertBackendAM)

			configs := []*relabel.Config{&copyBackend, &drop}

			merged := mergePlatformAlerts(alertsAM, alertsProm, configs, configs, true)
			require.Len(t, merged, 1)

			if upstreamBackend == "original" {
				require.Equal(t, AlertBackendProm, merged[0].Labels[AlertBackendLabel], "rejected instances come from live Prometheus data")
			} else {
				require.Equal(t, AlertBackendAM, merged[0].Labels[AlertBackendLabel], "plugin metadata must not cause rejection")
			}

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

func TestMergePlatformAlertsDeliveryCollision(t *testing.T) {
	keepReady := relabel.DefaultRelabelConfig
	keepReady.NameValidationScheme = model.UTF8Validation
	keepReady.Action = relabel.Keep
	keepReady.SourceLabels = model.LabelNames{"phase"}
	keepReady.Regex = relabel.MustNewRegexp("ready")

	replacePhase := relabel.DefaultRelabelConfig
	replacePhase.NameValidationScheme = model.UTF8Validation
	replacePhase.SourceLabels = model.LabelNames{"phase"}
	replacePhase.TargetLabel = "phase"
	replacePhase.Replacement = "blocked"

	configs := []*relabel.Config{&keepReady, &replacePhase}

	removeReplica := relabel.DefaultRelabelConfig
	removeReplica.Action = relabel.LabelDrop
	removeReplica.Regex = relabel.MustNewRegexp("prometheus_replica")
	delivery := []*relabel.Config{&removeReplica, &keepReady, &replacePhase}

	prom := []PrometheusAlert{
		{Labels: map[string]string{"alertname": "NodeAtRisk", "phase": "ready"}, State: "firing"},
		{Labels: map[string]string{"alertname": "NodeAtRisk", "phase": "not-ready"}, State: "firing"},
	}
	for i := range prom {
		prom[i].deliveryExternalLabels = map[string]string{"prometheus_replica": "prometheus-k8s-0"}
	}
	am := []PrometheusAlert{{Labels: map[string]string{"alertname": "NodeAtRisk", "phase": "blocked"}, State: "firing"}}
	applyAlertMetadata(prom, AlertSourcePlatform, AlertBackendProm)
	applyAlertMetadata(am, AlertSourcePlatform, AlertBackendAM)

	for range 2 {
		merged := mergePlatformAlerts(am, prom, configs, delivery, true)
		require.Len(t, merged, 2)
		enriched, keep := merged[0].ApplyRelabelConfigs(configs...)
		require.True(t, keep)
		require.Equal(t, am[0].Labels, enriched.Labels)
		dropped, keep := merged[1].ApplyRelabelConfigs(configs...)
		require.False(t, keep)
		require.Equal(t, "not-ready", dropped.Labels["phase"])
		prom[0], prom[1] = prom[1], prom[0]
	}
	// With only the rejected candidate, no identity corroborates the
	// delivered record: the instance was rejected at the first gate, before
	// any delivery transformation ran, so its rejection cannot attest to
	// the record's delivered labels. The record stays visible for
	// Alertmanager to resolve.
	merged := mergePlatformAlerts(am, prom[1:], configs, delivery, false)
	require.Len(t, merged, 1)
	require.Equal(t, AlertBackendAM, merged[0].Labels[AlertBackendLabel])
}

// A live instance rejected by the current ARC must replace its delivered
// record, so the alert is reported once, as dropped, from live data.
func TestMergeAlertsIncludingDroppedRejectedInstanceReplacesDeliveredRecord(t *testing.T) {
	replacePhase := relabel.DefaultRelabelConfig
	replacePhase.NameValidationScheme = model.UTF8Validation
	replacePhase.SourceLabels = model.LabelNames{"phase"}
	replacePhase.TargetLabel = "phase"
	replacePhase.Replacement = "blocked"

	dropBlocked := relabel.DefaultRelabelConfig
	dropBlocked.NameValidationScheme = model.UTF8Validation
	dropBlocked.Action = relabel.Drop
	dropBlocked.SourceLabels = model.LabelNames{"phase"}
	dropBlocked.Regex = relabel.MustNewRegexp("blocked")

	configs := []*relabel.Config{&replacePhase, &dropBlocked}

	prom := []PrometheusAlert{{Labels: map[string]string{"alertname": "NodeAtRisk", "phase": "ready"}, State: "firing"}}
	am := []PrometheusAlert{{Labels: map[string]string{"alertname": "NodeAtRisk", "phase": "blocked"}, State: "firing"}}
	applyAlertMetadata(prom, AlertSourcePlatform, AlertBackendProm)
	applyAlertMetadata(am, AlertSourcePlatform, AlertBackendAM)

	merged := mergePlatformAlerts(am, prom, configs, configs, true)
	require.Len(t, merged, 1)
	require.Equal(t, AlertBackendProm, merged[0].Labels[AlertBackendLabel], "the live instance carries the rejection")
	_, keep := merged[0].ApplyRelabelConfigs(configs...)
	require.False(t, keep)
}

// A rejected instance must not suppress a record through delivery
// transformations that run after the rejecting gate: those transformations
// never ran for the rejected instance, so a record at that identity is not
// corroborated and stays visible for Alertmanager to resolve.
func TestMergePlatformAlertsRejectedInstanceDoesNotSuppressPostGateRecord(t *testing.T) {
	replacePhase := relabel.DefaultRelabelConfig
	replacePhase.NameValidationScheme = model.UTF8Validation
	replacePhase.SourceLabels = model.LabelNames{"phase"}
	replacePhase.TargetLabel = "phase"
	replacePhase.Replacement = "ready"

	dropBlocked := relabel.DefaultRelabelConfig
	dropBlocked.NameValidationScheme = model.UTF8Validation
	dropBlocked.Action = relabel.Drop
	dropBlocked.SourceLabels = model.LabelNames{"phase"}
	dropBlocked.Regex = relabel.MustNewRegexp("blocked")

	// The current policy drops blocked instances; the delivery config that
	// produced the record replaced their phase instead.
	configs := []*relabel.Config{&dropBlocked}
	delivery := []*relabel.Config{&replacePhase}

	prom := []PrometheusAlert{{Labels: map[string]string{"alertname": "Probe", "phase": "blocked"}, State: "firing"}}
	am := []PrometheusAlert{{Labels: map[string]string{"alertname": "Probe", "phase": "ready"}, State: "firing"}}
	applyAlertMetadata(prom, AlertSourcePlatform, AlertBackendProm)
	applyAlertMetadata(am, AlertSourcePlatform, AlertBackendAM)

	merged := mergePlatformAlerts(am, prom, configs, delivery, true)
	require.Len(t, merged, 2)
	require.Equal(t, AlertBackendAM, merged[0].Labels[AlertBackendLabel],
		"the record at the post-gate identity is not corroborated and stays visible")
	require.Equal(t, AlertBackendProm, merged[1].Labels[AlertBackendLabel])
	_, keep := merged[1].ApplyRelabelConfigs(configs...)
	require.False(t, keep)
}

// A rejected instance must still suppress its own delivered record across a
// configuration change: the record matches the instance's current
// pre-delivery labels, so the alert is reported once, as dropped, from live
// data instead of twice.
func TestMergePlatformAlertsRejectedInstanceReplacesRecordAcrossConfigChange(t *testing.T) {
	replacePhase := relabel.DefaultRelabelConfig
	replacePhase.NameValidationScheme = model.UTF8Validation
	replacePhase.SourceLabels = model.LabelNames{"phase"}
	replacePhase.TargetLabel = "phase"
	replacePhase.Replacement = "blocked"

	dropProbe := relabel.DefaultRelabelConfig
	dropProbe.NameValidationScheme = model.UTF8Validation
	dropProbe.Action = relabel.Drop
	dropProbe.SourceLabels = model.LabelNames{"alertname"}
	dropProbe.Regex = relabel.MustNewRegexp("Probe")

	configs := []*relabel.Config{&replacePhase, &dropProbe}

	prom := []PrometheusAlert{{Labels: map[string]string{"alertname": "Probe", "phase": "ready"}, State: "firing"}}
	// The record was delivered before the phase replacement was configured,
	// so it still carries the instance's current labels.
	am := []PrometheusAlert{{Labels: map[string]string{"alertname": "Probe", "phase": "ready"}, State: "firing"}}
	applyAlertMetadata(prom, AlertSourcePlatform, AlertBackendProm)
	applyAlertMetadata(am, AlertSourcePlatform, AlertBackendAM)

	merged := mergePlatformAlerts(am, prom, configs, configs, true)
	require.Len(t, merged, 1)
	require.Equal(t, AlertBackendProm, merged[0].Labels[AlertBackendLabel], "the live instance carries the rejection")
	_, keep := merged[0].ApplyRelabelConfigs(configs...)
	require.False(t, keep)
}

// A delivered record for an alert the live source no longer reports stays
// as-is: the merge must not conflate it with a different live instance.
func TestMergeAlertsIncludingDroppedKeepsUnmatchedDeliveredRecord(t *testing.T) {
	replacePhase := relabel.DefaultRelabelConfig
	replacePhase.NameValidationScheme = model.UTF8Validation
	replacePhase.SourceLabels = model.LabelNames{"phase"}
	replacePhase.TargetLabel = "phase"
	replacePhase.Replacement = "blocked"

	configs := []*relabel.Config{&replacePhase}

	prom := []PrometheusAlert{{Labels: map[string]string{"alertname": "NodeAtRisk", "phase": "ready"}, State: "firing"}}
	am := []PrometheusAlert{{Labels: map[string]string{"alertname": "Gone", "phase": "blocked"}, State: "firing"}}
	applyAlertMetadata(prom, AlertSourcePlatform, AlertBackendProm)
	applyAlertMetadata(am, AlertSourcePlatform, AlertBackendAM)

	merged := mergePlatformAlerts(am, prom, configs, configs, true)
	require.Len(t, merged, 1)
	require.Equal(t, "Gone", merged[0].Labels["alertname"])
	require.Equal(t, AlertBackendAM, merged[0].Labels[AlertBackendLabel])
	// No upstream labels were copied from the unrelated live instance.
	require.Equal(t, map[string]string{"alertname": "Gone", "phase": "blocked"}, merged[0].originalLabels)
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

func TestDeliveryConfigCacheRejectsSupersededWrites(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pa := &prometheusAlerts{}
		releaseStale := make(chan struct{})
		staleDone := make(chan error, 1)
		go func() {
			// A service-account fetch reads the pre-reload settings, then
			// pauses before its cache write.
			_, err := pa.cachedAlertDeliveryConfig(t.Context(), "route/platform", func(context.Context) ([]byte, error) {
				<-releaseStale
				return []byte(`{"status":"success","data":{"yaml":"global:\n  external_labels:\n    cluster: alpha"}}`), nil
			})
			staleDone <- err
		}()
		synctest.Wait()

		// After a Prometheus reload, a user fetch reads newer settings and
		// stores them.
		_, err := pa.cachedAlertDeliveryConfig(WithBearerToken(t.Context(), "user-token"), "route/platform", func(context.Context) ([]byte, error) {
			return []byte(`{"status":"success","data":{"yaml":"global:\n  external_labels:\n    cluster: beta"}}`), nil
		})
		require.NoError(t, err)

		pa.deliveryConfigMu.Lock()
		fresh := pa.deliveryConfigs["route/platform"]
		pa.deliveryConfigMu.Unlock()
		require.Equal(t, "beta", fresh.config.Global.ExternalLabels["cluster"], "user fetch stores the post-reload settings")

		// The paused service-account fetch resumes with older settings; its
		// write must be rejected rather than overwrite the newer entry or
		// refresh its TTL.
		close(releaseStale)
		require.NoError(t, <-staleDone)

		pa.deliveryConfigMu.Lock()
		entry := pa.deliveryConfigs["route/platform"]
		pa.deliveryConfigMu.Unlock()
		require.Equal(t, "beta", entry.config.Global.ExternalLabels["cluster"], "superseded fetch must not resurrect pre-reload settings, got cluster=%q", entry.config.Global.ExternalLabels["cluster"])
		require.Equal(t, fresh.writeSeq, entry.writeSeq, "superseded fetch must not update the cached entry, got writeSeq=%d want %d", entry.writeSeq, fresh.writeSeq)
		require.Equal(t, fresh.expiresAt, entry.expiresAt, "superseded fetch must not refresh the TTL, got expiresAt=%v want %v", entry.expiresAt, fresh.expiresAt)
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
