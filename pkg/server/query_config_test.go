package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestPerSignalConfig(t *testing.T) {
	for _, tc := range []struct {
		name string
		yaml string
		json string
	}{
		{"independent timeouts", "timeout: 2m\nlogging:\n  timeout: 30s\ndistributedTracing:\n  timeout: 60s\ntroubleshootingPanel:\n  timeout: 45s\n", `{"timeout":120,"logging":{"timeout":30},"distributedTracing":{"timeout":60},"troubleshootingPanel":{"timeout":45}}`},
		{"explicit zero", "distributedTracing:\n  timeout: 0s\ntroubleshootingPanel:\n  timeout: 0s\n", `{"distributedTracing":{"timeout":0},"troubleshootingPanel":{"timeout":0}}`},
		{"omitted timeout", "distributedTracing: {}\ntroubleshootingPanel: {}\n", `{"distributedTracing":{},"troubleshootingPanel":{}}`},
		{"fractional seconds", "distributedTracing:\n  timeout: 2.5s\n", `{"distributedTracing":{"timeout":2.5}}`},
		{"legacy config", "timeout: 15s\n", `{"timeout":15}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.yaml")
			require.NoError(t, os.WriteFile(path, []byte(tc.yaml), 0600))
			handler, config := configHandler(&Config{PluginConfigPath: path})
			require.NotNil(t, config)
			response := httptest.NewRecorder()
			handler(response, httptest.NewRequest(http.MethodGet, "/config", nil))
			require.Equal(t, http.StatusOK, response.Code)
			require.JSONEq(t, tc.json, response.Body.String())
		})
	}
}

func TestPerSignalConfigStrictParsing(t *testing.T) {
	for _, contents := range []string{
		"distributedTracing:\n  unknown: true\n",
		"troubleshootingPanel:\n  timeout: invalid\n",
		"distributedTracing:\n  timeout: 1s\n  timeout: 2s\n",
	} {
		t.Run(contents, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.yaml")
			require.NoError(t, os.WriteFile(path, []byte(contents), 0600))
			handler, config := configHandler(&Config{PluginConfigPath: path})
			require.Nil(t, config)
			response := httptest.NewRecorder()
			handler(response, httptest.NewRequest(http.MethodGet, "/config", nil))
			require.Equal(t, http.StatusInternalServerError, response.Code)
		})
	}
}

func TestQueryTimeout(t *testing.T) {
	timeout := 5 * time.Millisecond
	zero := time.Duration(0)
	for _, tc := range []struct {
		name        string
		config      *QueryConfig
		hasDeadline bool
	}{
		{"omitted section", nil, false},
		{"omitted timeout", &QueryConfig{}, false},
		{"explicit zero", &QueryConfig{Timeout: &zero}, false},
		{"configured", &QueryConfig{Timeout: &timeout}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler := withQueryTimeout(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, hasDeadline := r.Context().Deadline()
				require.Equal(t, tc.hasDeadline, hasDeadline)
				if hasDeadline {
					<-r.Context().Done()
					require.ErrorIs(t, r.Context().Err(), context.DeadlineExceeded)
				}
			}), tc.config)
			handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
		})
	}
	t.Run("caller cancellation is preserved", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		handler := withQueryTimeout(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			require.ErrorIs(t, r.Context().Err(), context.Canceled)
		}), &QueryConfig{Timeout: &timeout})
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx))
	})
}

func TestQueryConfigMarshalDoesNotMutateTimeout(t *testing.T) {
	timeout := 2500 * time.Millisecond
	config := QueryConfig{Timeout: &timeout}
	data, err := json.Marshal(config)
	require.NoError(t, err)
	require.JSONEq(t, `{"timeout":2.5}`, string(data))
	require.Equal(t, 2500*time.Millisecond, timeout)
}
