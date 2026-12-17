package server

import (
	"context"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gorilla/mux"
	"github.com/stretchr/testify/require"

	"github.com/openshift/monitoring-plugin/internal/managementrouter"
	"github.com/openshift/monitoring-plugin/pkg/management"
	"github.com/openshift/monitoring-plugin/pkg/management/testutils"
	"github.com/openshift/monitoring-plugin/pkg/monitoring"
)

const (
	expectedNoSniff = "nosniff"
	expectedHSTS    = "max-age=31536000"
)

func requireSecurityHeaders(t *testing.T, header http.Header) {
	t.Helper()
	require.Equal(t, []string{expectedNoSniff}, header.Values("X-Content-Type-Options"))
	require.Equal(t, []string{expectedHSTS}, header.Values("Strict-Transport-Security"))
}

func newHeadersTestHandler(t *testing.T) http.Handler {
	t.Helper()

	staticDir := t.TempDir()
	require.NoError(t, os.WriteFile(
		filepath.Join(staticDir, "plugin-manifest.json"),
		[]byte(`{"name":"monitoring-plugin","extensions":[]}`),
		0600,
	))
	require.NoError(t, os.WriteFile(
		filepath.Join(staticDir, "plugin-entry.js"),
		[]byte("export default {};"),
		0600,
	))

	httpServer, err := createHTTPServer(context.Background(), &Config{
		Features:         defaultFeatures,
		StaticPath:       staticDir,
		ConfigPath:       t.TempDir(),
		PluginConfigPath: filepath.Join(t.TempDir(), "plugin-config.yaml"),
	})
	require.NoError(t, err)
	return httpServer.Handler
}

func TestSecurityHeadersOnOrdinaryRoutes(t *testing.T) {
	handler := newHeadersTestHandler(t)

	for _, path := range []string{
		"/health",
		"/features",
		"/config",
		"/plugin-manifest.json",
		"/plugin-entry.js",
	} {
		t.Run(path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
			require.Equal(t, http.StatusOK, rec.Code)
			requireSecurityHeaders(t, rec.Result().Header)
		})
	}
}

func TestSecurityHeadersOnStaticAsset404(t *testing.T) {
	handler := newHeadersTestHandler(t)

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/does-not-exist.js", nil))
	require.Equal(t, http.StatusNotFound, rec.Code)
	requireSecurityHeaders(t, rec.Result().Header)
}

func TestSecurityHeadersOnCleanPathRedirect(t *testing.T) {
	handler := newHeadersTestHandler(t)

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/health//", nil))
	require.Equal(t, http.StatusMovedPermanently, rec.Code)
	result := rec.Result()
	require.Equal(t, "/health/", result.Header.Get("Location"))
	requireSecurityHeaders(t, result.Header)
}

func TestSecurityHeadersPreserveStaticAssetMIMEType(t *testing.T) {
	for _, tc := range []struct {
		name       string
		validTypes []string
	}{
		{"styles.css", []string{"text/css"}},
		{"app.js", []string{"text/javascript", "application/javascript"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			staticDir := t.TempDir()
			require.NoError(t, os.WriteFile(filepath.Join(staticDir, tc.name), []byte("/* asset */"), 0600))

			httpServer, err := createHTTPServer(context.Background(), &Config{
				Features:         defaultFeatures,
				StaticPath:       staticDir,
				ConfigPath:       t.TempDir(),
				PluginConfigPath: filepath.Join(t.TempDir(), "plugin-config.yaml"),
			})
			require.NoError(t, err)

			rec := httptest.NewRecorder()
			httpServer.Handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/"+tc.name, nil))
			require.Equal(t, http.StatusOK, rec.Code)
			result := rec.Result()

			mediaType, _, err := mime.ParseMediaType(result.Header.Get("Content-Type"))
			require.NoError(t, err)
			require.Contains(t, tc.validTypes, mediaType)
			requireSecurityHeaders(t, result.Header)
		})
	}
}

func TestSecurityHeadersOnManagementAPIMethodMismatch(t *testing.T) {
	managementClient := management.New(context.Background(), &testutils.MockClient{})
	managementRouter := managementrouter.New(managementClient)

	parent := mux.NewRouter()
	parent.PathPrefix("/api/v1/alerting").Handler(managementRouter)

	handler := securityHeadersMiddleware(parent)

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/alerting/rules/rule-1", nil))
	require.Equal(t, http.StatusMethodNotAllowed, rec.Code)
	requireSecurityHeaders(t, rec.Result().Header)
}

func TestACMProxyRouterHasSecurityHeaders(t *testing.T) {
	for _, kind := range []monitoring.KindType{monitoring.AlertManagerKind, monitoring.ThanosQuerierKind} {
		t.Run(string(kind), func(t *testing.T) {
			certPath := filepath.Join(t.TempDir(), "tls.crt")
			keyPath := filepath.Join(t.TempDir(), "tls.key")
			require.NoError(t, generateCertificate(t, certPath, keyPath, "127.0.0.1"))

			closedUpstream := httptest.NewTLSServer(http.NotFoundHandler())
			closedUpstreamURL := closedUpstream.URL
			closedUpstream.Close()

			cfg := &Config{
				CertFile:         certPath,
				AlertmanagerUrl:  closedUpstreamURL,
				ThanosQuerierUrl: closedUpstreamURL,
			}
			proxyRouter := setupProxyRoutes(cfg, nil, kind)
			handler := securityHeadersMiddleware(proxyRouter)

			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v2/status", nil))
			require.Equal(t, http.StatusBadGateway, rec.Code)
			requireSecurityHeaders(t, rec.Result().Header)
		})
	}
}
