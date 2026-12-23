package proxy

import (
	"context"
	"crypto/tls"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/mux"
	"github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"

	"github.com/openshift/monitoring-plugin/pkg/tracing/api"
)

// startTLSServer starts a test HTTPS server with the given TLS config.
// Returns the server and the path to a CA file containing the server's certificate.
func startTLSServer(t *testing.T, tlsConfig *tls.Config) (*httptest.Server, string) {
	t.Helper()

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("ok"))
	})

	server := httptest.NewUnstartedServer(handler)
	server.TLS = tlsConfig
	server.StartTLS()

	// Write the server's certificate to a temp file so the proxy can use it as CA
	caFile := t.TempDir() + "/ca.cert"
	certOut, err := os.Create(caFile)
	require.NoError(t, err)

	for _, cert := range server.TLS.Certificates {
		for _, certBytes := range cert.Certificate {
			_ = pem.Encode(certOut, &pem.Block{Type: "CERTIFICATE", Bytes: certBytes})
		}
	}
	certOut.Close()

	return server, caFile
}

// buildClientFromHandler creates an HTTP client using the TLS config that the
// proxy handler would use for outbound connections.
func buildClientFromHandler(t *testing.T, handler *ProxyHandler) *http.Client {
	t.Helper()

	tlsConfig, err := handler.buildTLSConfig()
	require.NoError(t, err)

	return &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: tlsConfig,
		},
	}
}

func TestProxyTLS13MinVersion(t *testing.T) {
	// Server requires TLS 1.3
	server, caFile := startTLSServer(t, &tls.Config{
		MinVersion: tls.VersionTLS13,
	})
	defer server.Close()

	// Proxy with TLS 1.3 min version should succeed
	handler13 := NewProxyHandler(nil, caFile, tls.VersionTLS13, nil)
	client13 := buildClientFromHandler(t, handler13)

	resp, err := client13.Get(server.URL + "/health")
	require.NoError(t, err, "TLS 1.3 proxy should be able to connect to TLS 1.3 server")
	resp.Body.Close()

	// Proxy with TLS 1.2 max version should be rejected by the TLS 1.3 server
	handler12 := NewProxyHandler(nil, caFile, 0, nil)
	tlsConfig, err := handler12.buildTLSConfig()
	require.NoError(t, err)
	tlsConfig.MaxVersion = tls.VersionTLS12

	client12 := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: tlsConfig,
		},
	}

	_, err = client12.Get(server.URL + "/health")
	require.Error(t, err, "TLS 1.2 client should be rejected by TLS 1.3 server")
}

func TestProxyCipherSuites(t *testing.T) {
	serverCipherSuite := tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256

	// Server only accepts a specific cipher suite
	server, caFile := startTLSServer(t, &tls.Config{
		MaxVersion:   tls.VersionTLS12,
		CipherSuites: []uint16{serverCipherSuite},
	})
	defer server.Close()

	// Proxy with matching cipher suite should succeed
	handlerMatch := NewProxyHandler(nil, caFile, 0, []uint16{serverCipherSuite})
	tlsConfig, err := handlerMatch.buildTLSConfig()
	require.NoError(t, err)
	tlsConfig.MaxVersion = tls.VersionTLS12

	clientMatch := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: tlsConfig,
		},
	}

	resp, err := clientMatch.Get(server.URL + "/health")
	require.NoError(t, err, "Client with matching cipher suite should connect")
	resp.Body.Close()

	// Proxy with non-matching cipher suite should be rejected
	handlerMismatch := NewProxyHandler(nil, caFile, 0, []uint16{tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384})
	tlsConfigMismatch, err := handlerMismatch.buildTLSConfig()
	require.NoError(t, err)
	tlsConfigMismatch.MaxVersion = tls.VersionTLS12

	clientMismatch := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: tlsConfigMismatch,
		},
	}

	_, err = clientMismatch.Get(server.URL + "/health")
	require.Error(t, err, "Client with non-matching cipher suite should be rejected")
}

func TestProxyTLSConfigNoCert(t *testing.T) {
	// When no CA file is provided, buildTLSConfig should still return a valid TLS config
	// with the min version and cipher suites applied
	handler := NewProxyHandler(nil, "", tls.VersionTLS13, []uint16{tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256})
	tlsConfig, err := handler.buildTLSConfig()
	require.NoError(t, err)
	require.NotNil(t, tlsConfig, "TLS config should not be nil even when no CA file is provided")
	require.Nil(t, tlsConfig.RootCAs, "RootCAs should be nil when no CA file is provided")
	require.Equal(t, uint16(tls.VersionTLS13), tlsConfig.MinVersion, "TLS min version should be set")
	require.Equal(t, []uint16{tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256}, tlsConfig.CipherSuites, "TLS cipher suites should be set")
}

// newSearchResponse builds a fake response as returned by the reverse proxy's
// transport, i.e. with Request populated (ModifyResponse reads resp.Request).
func newSearchResponse(t *testing.T, path string, statusCode int, contentType string, body string) *http.Response {
	t.Helper()

	req, err := http.NewRequest(http.MethodGet, "http://tempo"+path, nil)
	require.NoError(t, err)
	req.URL, err = url.Parse("http://tempo" + path)
	require.NoError(t, err)

	resp := &http.Response{
		Request:    req,
		StatusCode: statusCode,
		Header:     http.Header{},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
	if contentType != "" {
		resp.Header.Set("Content-Type", contentType)
	}
	return resp
}

func readBody(t *testing.T, resp *http.Response) string {
	t.Helper()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return string(body)
}

func TestFilterHeadersStripsSecurityHeaders(t *testing.T) {
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "application/json", "{}")
	resp.Header.Set("X-Content-Type-Options", "sniff-anyway")
	resp.Header.Set("Strict-Transport-Security", "max-age=1")

	require.NoError(t, FilterHeaders(resp))

	require.Empty(t, resp.Header.Values("X-Content-Type-Options"))
	require.Empty(t, resp.Header.Values("Strict-Transport-Security"))
	require.Equal(t, "application/json", resp.Header.Get("Content-Type"))
}

func TestProxyHandlerStripsUpstreamSecurityHeaders(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "sniff-anyway")
		w.Header().Set("Strict-Transport-Security", "max-age=1")
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	handler := NewProxyHandler(nil, "", 0, nil)
	reverseProxy, err := handler.createProxy(api.TempoResource{Kind: api.KindTempoStack, Namespace: "ns", Name: "name"}, "")
	require.NoError(t, err)

	upstreamAddr := upstream.Listener.Addr().String()
	transport := reverseProxy.Transport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, upstreamAddr)
	}
	reverseProxy.Transport = transport

	rec := httptest.NewRecorder()
	rec.Header().Set("X-Content-Type-Options", "nosniff")
	rec.Header().Set("Strict-Transport-Security", "max-age=31536000")
	reverseProxy.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/other", nil))

	require.Equal(t, http.StatusOK, rec.Code)
	result := rec.Result()
	require.Equal(t, []string{"nosniff"}, result.Header.Values("X-Content-Type-Options"))
	require.Equal(t, []string{"max-age=31536000"}, result.Header.Values("Strict-Transport-Security"))
}

func TestAddEmptyTracesFieldAddsMissingTraces(t *testing.T) {
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "application/json", `{"metrics":{"inspectedTraces":5}}`)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	newBody := readBody(t, resp)
	require.JSONEq(t, `{"metrics":{"inspectedTraces":5},"traces":[]}`, newBody)
	require.Equal(t, fmt.Sprintf("%d", len(newBody)), resp.Header.Get("Content-Length"))
}

func TestAddEmptyTracesFieldLeavesExistingTraces(t *testing.T) {
	original := `{"traces":[{"traceID":"abc"}]}`
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "application/json", original)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.JSONEq(t, original, readBody(t, resp))
}

func TestAddEmptyTracesFieldIgnoresOtherPaths(t *testing.T) {
	original := `{"metrics":{}}`
	resp := newSearchResponse(t, "/api/v2/traces/abc", http.StatusOK, "application/json", original)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.Equal(t, original, readBody(t, resp))
}

func TestAddEmptyTracesFieldIgnoresNonOKStatus(t *testing.T) {
	original := `{"metrics":{}}`
	resp := newSearchResponse(t, "/api/search", http.StatusInternalServerError, "application/json", original)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.Equal(t, original, readBody(t, resp))
}

func TestAddEmptyTracesFieldHandlesMissingContentType(t *testing.T) {
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "", `{"metrics":{}}`)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.JSONEq(t, `{"metrics":{},"traces":[]}`, readBody(t, resp))
}

func TestAddEmptyTracesFieldIgnoresNonJSONContentType(t *testing.T) {
	original := `not json`
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "text/plain", original)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.Equal(t, original, readBody(t, resp))
}

func TestAddEmptyTracesFieldHandlesContentTypeCaseAndParameters(t *testing.T) {
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "Application/JSON; charset=utf-8", `{"metrics":{}}`)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.JSONEq(t, `{"metrics":{},"traces":[]}`, readBody(t, resp))
}

func TestAddEmptyTracesFieldPassesThroughOversizedResponse(t *testing.T) {
	// Build a valid JSON body (missing "traces") that exceeds maxSearchResponseBytes,
	// so it must not be buffered and rewritten, only passed through unmodified.
	padding := strings.Repeat("a", maxSearchResponseBytes+1)
	original := fmt.Sprintf(`{"metrics":{"padding":"%s"}}`, padding)
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "application/json", original)

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.Equal(t, original, readBody(t, resp))
}

// closeTrackingReader wraps a reader and records whether Close was called on it.
type closeTrackingReader struct {
	io.Reader
	closed bool
}

func (c *closeTrackingReader) Close() error {
	c.closed = true
	return nil
}

func TestAddEmptyTracesFieldOversizedResponseStillClosesOriginalBody(t *testing.T) {
	padding := strings.Repeat("a", maxSearchResponseBytes+1)
	original := fmt.Sprintf(`{"metrics":{"padding":"%s"}}`, padding)

	tracker := &closeTrackingReader{Reader: strings.NewReader(original)}
	resp := newSearchResponse(t, "/api/search", http.StatusOK, "application/json", "")
	resp.Body = tracker

	err := addEmptyTracesField(resp)
	require.NoError(t, err)
	require.Equal(t, original, readBody(t, resp))

	require.NoError(t, resp.Body.Close())
	require.True(t, tracker.closed, "closing the replacement body should close the original underlying body")
}

func TestBuildTLSConfigMissingCADoesNotLeakPath(t *testing.T) {
	dir := t.TempDir()
	handler := NewProxyHandler(nil, dir+"/ca.crt", 0, nil)
	_, err := handler.buildTLSConfig()
	require.Error(t, err)
	require.NotContains(t, err.Error(), dir)
}

// TestProxyErrorHandlerDoesNotLeakUpstream verifies that transport errors,
// which embed the upstream URL, are neither logged nor returned to the client.
func TestProxyErrorHandlerDoesNotLeakUpstream(t *testing.T) {
	hook := logtest.NewGlobal()
	t.Cleanup(func() { logrus.StandardLogger().ReplaceHooks(make(logrus.LevelHooks)) })

	handler := NewProxyHandler(nil, "", 0, nil)
	proxy, err := handler.createProxy(api.TempoResource{Kind: api.KindTempoStack, Namespace: "ns", Name: "name", Tenants: []string{"dev"}}, "dev")
	require.NoError(t, err)

	const upstream = "tempo-name-gateway.ns.svc:8080"
	transportErr := &url.Error{Op: "Get", URL: "https://" + upstream + "/api/traces/v1/dev/tempo", Err: fmt.Errorf("dial tcp 10.0.0.1:8080: connection refused")}
	rec := httptest.NewRecorder()
	proxy.ErrorHandler(rec, httptest.NewRequest(http.MethodGet, "/api/search", nil), transportErr)

	require.Equal(t, http.StatusBadGateway, rec.Code)
	require.NotContains(t, rec.Body.String(), upstream)
	require.NotContains(t, rec.Body.String(), "10.0.0.1")
	require.Len(t, hook.AllEntries(), 1)
	line, err := hook.LastEntry().String()
	require.NoError(t, err)
	require.NotContains(t, line, upstream)
	require.NotContains(t, line, "10.0.0.1")
}

// TestProxyLookupErrorDoesNotLeakAPIAddress verifies that a failed Tempo
// resource lookup, whose transport error embeds the API server address, is
// neither logged nor returned to the client.
func TestProxyLookupErrorDoesNotLeakAPIAddress(t *testing.T) {
	apiServer := httptest.NewServer(http.NotFoundHandler())
	apiURL, err := url.Parse(apiServer.URL)
	require.NoError(t, err)
	apiServer.Close()

	k8sclient, err := dynamic.NewForConfig(&rest.Config{Host: apiServer.URL})
	require.NoError(t, err)

	hook := logtest.NewGlobal()
	t.Cleanup(func() { logrus.StandardLogger().ReplaceHooks(make(logrus.LevelHooks)) })

	// Route through mux so the path parameters are populated, as in server.go.
	router := mux.NewRouter()
	router.PathPrefix("/proxy/{namespace}/{name}/{tenant}").Handler(NewProxyHandler(k8sclient, "", 0, nil))

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/proxy/ns/name/tenant/api/search", nil))

	require.Equal(t, http.StatusInternalServerError, rec.Code)
	require.NotContains(t, rec.Body.String(), apiURL.Host)
	require.Len(t, hook.AllEntries(), 1)
	entry := hook.LastEntry()
	require.Equal(t, "connection_refused", entry.Data["error_kind"])
	line, err := entry.String()
	require.NoError(t, err)
	require.NotContains(t, line, apiURL.Host)
}

func TestProxyErrorHandlerClassifiesResponseRewrite(t *testing.T) {
	hook := logtest.NewGlobal()
	t.Cleanup(func() { logrus.StandardLogger().ReplaceHooks(make(logrus.LevelHooks)) })

	handler := NewProxyHandler(nil, "", 0, nil)
	proxy, err := handler.createProxy(api.TempoResource{Kind: api.KindTempoStack, Namespace: "ns", Name: "name", Tenants: []string{"dev"}}, "dev")
	require.NoError(t, err)

	rewriteErr := fmt.Errorf("%w: %w", errResponseRewrite, errors.New("read tcp 10.0.0.1:8080: connection reset by peer"))
	rec := httptest.NewRecorder()
	proxy.ErrorHandler(rec, httptest.NewRequest(http.MethodGet, "/api/search", nil), rewriteErr)

	require.Equal(t, http.StatusBadGateway, rec.Code)
	require.Len(t, hook.AllEntries(), 1)
	entry := hook.LastEntry()
	require.Equal(t, "response_rewrite", entry.Data["error_kind"])
	line, err := entry.String()
	require.NoError(t, err)
	require.NotContains(t, line, "10.0.0.1")
}
