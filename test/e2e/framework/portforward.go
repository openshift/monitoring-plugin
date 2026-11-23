//go:build e2e

package framework

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"slices"
	"time"

	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	"k8s.io/client-go/rest"
)

type portForwardDialer struct {
	ctx       context.Context
	transport http.RoundTripper
	url       *url.URL
}

// NewPortForwardDialer uses the kubeconfig transport for an HTTP/1.1 upgrade.
// Unlike the SPDY round tripper, net/http cancels a pending response-header read.
func NewPortForwardDialer(ctx context.Context, config *rest.Config, url *url.URL) (httpstream.Dialer, error) {
	cfg := rest.CopyConfig(config)
	cfg.NextProtos = []string{"http/1.1"}
	transport, err := rest.TransportFor(cfg)
	if err != nil {
		return nil, err
	}
	return &portForwardDialer{ctx, transport, url}, nil
}

func (d *portForwardDialer) Dial(protocols ...string) (httpstream.Connection, string, error) {
	var socket net.Conn
	ctx := httptrace.WithClientTrace(d.ctx, &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) { socket = info.Conn },
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.url.String(), nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set(httpstream.HeaderConnection, httpstream.HeaderUpgrade)
	req.Header.Set(httpstream.HeaderUpgrade, spdy.HeaderSpdy31)
	req.Header[httpstream.HeaderProtocolVersion] = protocols
	resp, err := d.transport.RoundTrip(req)
	if err != nil {
		return nil, "", err
	}
	protocol := resp.Header.Get(httpstream.HeaderProtocolVersion)
	stream, ok := resp.Body.(io.ReadWriteCloser)
	if resp.StatusCode != http.StatusSwitchingProtocols || !slices.Contains(protocols, protocol) || !ok || socket == nil {
		_ = resp.Body.Close()
		return nil, "", fmt.Errorf("port-forward upgrade failed: HTTP %s, protocol %q", resp.Status, protocol)
	}
	conn, err := spdy.NewClientConnectionWithPings(upgradedSocket{socket, stream}, 5*time.Second)
	if err != nil {
		_ = stream.Close()
	}
	return conn, protocol, err
}

// net/http may already have buffered SPDY frames while reading the 101
// response. Use its upgraded body for I/O, and the socket for net.Conn methods.
type upgradedSocket struct {
	net.Conn
	stream io.ReadWriteCloser
}

func (s upgradedSocket) Read(p []byte) (int, error)  { return s.stream.Read(p) }
func (s upgradedSocket) Write(p []byte) (int, error) { return s.stream.Write(p) }
func (s upgradedSocket) Close() error                { return s.stream.Close() }
