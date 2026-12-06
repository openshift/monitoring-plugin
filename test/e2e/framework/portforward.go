//go:build e2e

package framework

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"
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
	roundTripper, upgrader, err := spdy.RoundTripperFor(f.config)
	if err != nil {
		return "", nil, fmt.Errorf("port-forward transport: %w", err)
	}
	forwardURL := f.Clientset.CoreV1().RESTClient().Post().
		Resource("pods").
		Namespace(namespace).
		Name(podName).
		SubResource("portforward").
		URL()

	// spdy.NewDialer builds its upgrade request without a context, and
	// ForwardPorts only observes stopCh after dialing completes, so the
	// request is built here with a setup deadline instead. The context
	// bounds the TCP dial and the TLS handshake; an established tunnel is
	// not tied to it and stays open until the caller stops it.
	setupCtx, cancelSetup := context.WithTimeout(ctx, portForwardSetupTimeout)
	defer cancelSetup()
	dialer := dialerFunc(func(protocols ...string) (httpstream.Connection, string, error) {
		req, err := http.NewRequestWithContext(setupCtx, http.MethodPost, forwardURL.String(), nil)
		if err != nil {
			return nil, "", fmt.Errorf("port-forward pod %s/%s: creating request: %w", namespace, podName, err)
		}
		return spdy.Negotiate(upgrader, &http.Client{Transport: roundTripper}, req, protocols...)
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

// dialerFunc adapts a function to the httpstream.Dialer interface.
type dialerFunc func(protocols ...string) (httpstream.Connection, string, error)

func (d dialerFunc) Dial(protocols ...string) (httpstream.Connection, string, error) {
	return d(protocols...)
}
