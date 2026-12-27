//go:build e2e

package framework

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"strconv"
	"strings"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/portforward"
)

// portForwardSetupTimeout bounds the SPDY upgrade request. Callers that
// pass an unbounded context would otherwise block in tunnel setup before
// their scrape timeout starts.
const portForwardSetupTimeout = 30 * time.Second

// PortForward forwards the container port of a pod to a random loopback
// port using the e2e kubeconfig and returns the local address to connect
// to. The returned stop function closes the tunnel and must be called once
// the caller is done with the address.
func (f *Framework) PortForward(ctx context.Context, namespace, podName string, port int) (string, func(), error) {
	config := rest.CopyConfig(f.config)
	config.NextProtos = []string{"http/1.1"} // SPDY uses an HTTP/1.1 Upgrade.
	transport, err := rest.TransportFor(config)
	if err != nil {
		return "", nil, fmt.Errorf("port-forward transport: %w", err)
	}
	forwardURL := f.Clientset.CoreV1().RESTClient().Post().
		Resource("pods").
		Namespace(namespace).
		Name(podName).
		SubResource("portforward").
		URL()

	setupCtx, cancelSetup := context.WithTimeout(ctx, portForwardSetupTimeout)
	defer cancelSetup()
	dialer := dialerFunc(func(protocols ...string) (httpstream.Connection, string, error) {
		return dialPortForward(setupCtx, transport, forwardURL.String(), protocols)
	})

	stopCh := make(chan struct{})
	readyCh := make(chan struct{})
	forwarder, err := portforward.NewOnAddresses(
		dialer,
		[]string{"127.0.0.1"},
		[]string{fmt.Sprintf("0:%d", port)},
		stopCh,
		readyCh,
		io.Discard,
		io.Discard,
	)
	if err != nil {
		return "", nil, fmt.Errorf("port-forward pod %s/%s: %w", namespace, podName, err)
	}

	errCh := make(chan error, 1)
	go func() {
		errCh <- forwarder.ForwardPorts()
	}()

	select {
	case <-readyCh:
		ports, err := forwarder.GetPorts()
		if err != nil {
			close(stopCh)
			return "", nil, fmt.Errorf("port-forward local port: %w", err)
		}
		if len(ports) == 0 || ports[0].Local == 0 {
			close(stopCh)
			return "", nil, fmt.Errorf("port-forward pod %s/%s has no local port", namespace, podName)
		}
		addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(int(ports[0].Local)))

		var once sync.Once
		return addr, func() { once.Do(func() { close(stopCh) }) }, nil
	case err := <-errCh:
		return "", nil, fmt.Errorf("port-forward pod %s/%s: %w", namespace, podName, err)
	case <-ctx.Done():
		close(stopCh)
		return "", nil, fmt.Errorf("port-forward pod %s/%s: %w", namespace, podName, ctx.Err())
	}
}

// Let net/http read the upgrade response: unlike the client-go SPDY transport,
// it interrupts that read when ctx expires and hands off the socket on a 101.
func dialPortForward(ctx context.Context, transport http.RoundTripper, url string, protocols []string) (httpstream.Connection, string, error) {
	var socket net.Conn
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) { socket = info.Conn },
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set(httpstream.HeaderConnection, httpstream.HeaderUpgrade)
	req.Header.Set(httpstream.HeaderUpgrade, spdy.HeaderSpdy31)
	for _, protocol := range protocols {
		req.Header.Add(httpstream.HeaderProtocolVersion, protocol)
	}
	resp, err := transport.RoundTrip(req)
	if err != nil {
		return nil, "", err
	}
	_, switched := resp.Body.(io.Writer) // net/http hands off a writable body only on a valid upgrade.
	if resp.StatusCode != http.StatusSwitchingProtocols || !switched || !strings.EqualFold(resp.Header.Get(httpstream.HeaderUpgrade), spdy.HeaderSpdy31) || socket == nil {
		err := fmt.Errorf("expected SPDY upgrade, got %s (Upgrade: %q)", resp.Status, resp.Header.Get(httpstream.HeaderUpgrade))
		return nil, "", errors.Join(err, resp.Body.Close())
	}
	conn, err := spdy.NewClientConnectionWithPings(upgradedConn{socket, resp.Body}, 5*time.Second)
	if err != nil {
		return nil, "", errors.Join(err, resp.Body.Close())
	}
	return conn, resp.Header.Get(httpstream.HeaderProtocolVersion), nil
}

// Read through the response body so bytes buffered alongside the 101 headers
// are delivered before reading more SPDY frames from the socket.
type upgradedConn struct {
	net.Conn
	body io.Reader
}

func (c upgradedConn) Read(p []byte) (int, error) { return c.body.Read(p) }

// dialerFunc adapts a function to the httpstream.Dialer interface.
type dialerFunc func(protocols ...string) (httpstream.Connection, string, error)

func (d dialerFunc) Dial(protocols ...string) (httpstream.Connection, string, error) {
	return d(protocols...)
}
