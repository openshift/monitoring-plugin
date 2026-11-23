//go:build e2e

package framework

import (
	"context"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/portforward"
)

func TestPortForwardCancelsPendingUpgrade(t *testing.T) {
	received, disconnected := make(chan struct{}), make(chan struct{})
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(received)
		<-r.Context().Done()
		close(disconnected)
	}))
	defer server.Close()
	defer server.CloseClientConnections()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	d := testPortForwardDialer(t, ctx, server)
	done := make(chan error, 1)
	go func() { _, _, err := d.Dial(portforward.PortForwardProtocolV1Name); done <- err }()
	select {
	case <-received:
	case err := <-done:
		t.Fatalf("upgrade failed before reaching server: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	cancel()
	select {
	case err := <-done:
		require.ErrorIs(t, err, context.Canceled)
	case <-time.After(time.Second):
		t.Fatal("upgrade did not return on cancellation")
	}
	select {
	case <-disconnected:
	case <-time.After(time.Second):
		t.Fatal("upgrade connection remained open")
	}
}

func TestPortForwardNegotiatesSPDYStream(t *testing.T) {
	const protocol = portforward.PortForwardProtocolV1Name
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer test-token" {
			http.Error(w, "expected authenticated POST", http.StatusBadRequest)
			return
		}
		if _, err := httpstream.Handshake(r, w, []string{protocol}); err != nil {
			return
		}
		conn := spdy.NewResponseUpgrader().UpgradeResponse(w, r, httpstream.NoOpNewStreamHandler)
		if conn != nil {
			<-conn.CloseChan()
		}
	}))
	defer server.Close()
	d := testPortForwardDialer(t, t.Context(), server)
	conn, selected, err := d.Dial(protocol)
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	require.Equal(t, protocol, selected)
	stream, err := conn.CreateStream(http.Header{})
	require.NoError(t, err)
	require.NoError(t, stream.Close())
}

func testPortForwardDialer(t *testing.T, ctx context.Context, server *httptest.Server) httpstream.Dialer {
	t.Helper()
	u, err := url.Parse(server.URL)
	require.NoError(t, err)
	cfg := &rest.Config{Host: server.URL, BearerToken: "test-token", TLSClientConfig: rest.TLSClientConfig{
		CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}),
	}}
	d, err := NewPortForwardDialer(ctx, cfg, u)
	require.NoError(t, err)
	return d
}
