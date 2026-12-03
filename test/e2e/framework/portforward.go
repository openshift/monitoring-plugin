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

	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"
)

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
	dialer := spdy.NewDialer(upgrader, &http.Client{Transport: roundTripper}, http.MethodPost, forwardURL)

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
