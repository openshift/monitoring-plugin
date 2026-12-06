//go:build e2e

package framework

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	authv1 "k8s.io/api/authentication/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
	clientcmd "k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestPortForwardUpgradeReadDeadline(t *testing.T) {
	received := make(chan struct{})
	disconnected := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(received)
		select {
		case <-r.Context().Done():
			close(disconnected)
		case <-time.After(5 * time.Second):
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	_, _, err := dialPortForward(ctx, server.Client().Transport, server.URL, []string{"portforward.k8s.io"})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("waiting for upgrade response: got %v, want deadline exceeded", err)
	}
	select {
	case <-received:
	default:
		t.Fatal("setup deadline expired before the server received the upgrade request")
	}
	select {
	case <-disconnected:
	case <-time.After(time.Second):
		t.Fatal("stalled upgrade connection was not closed")
	}
}

func TestPortForwardUpgradeOutlivesSetup(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(httpstream.HeaderProtocolVersion, r.Header.Get(httpstream.HeaderProtocolVersion))
		conn := spdy.NewResponseUpgrader().UpgradeResponse(w, r, func(s httpstream.Stream, replySent <-chan struct{}) error {
			go func() {
				<-replySent
				if _, err := s.Write([]byte("ok")); err != nil {
					t.Errorf("write response stream: %v", err)
				}
				if err := s.Close(); err != nil {
					t.Errorf("close response stream: %v", err)
				}
			}()
			return nil
		})
		if conn != nil {
			<-conn.CloseChan()
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	conn, protocol, err := dialPortForward(ctx, server.Client().Transport, server.URL, []string{"portforward.k8s.io"})
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := conn.Close(); err != nil {
			t.Errorf("close SPDY connection: %v", err)
		}
	}()
	if protocol != "portforward.k8s.io" {
		t.Fatalf("negotiated protocol %q", protocol)
	}
	stream, err := conn.CreateStream(http.Header{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := stream.Close(); err != nil {
			t.Errorf("close request stream: %v", err)
		}
	}()
	data, err := io.ReadAll(stream)
	if err != nil || string(data) != "ok" {
		t.Fatalf("read after setup cancellation: got %q, %v", data, err)
	}
}

func TestLoadE2EConfigMergesKubeconfigFiles(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "context")
	credentialsPath := filepath.Join(dir, "credentials")
	if err := clientcmd.WriteToFile(clientcmdapi.Config{
		CurrentContext: "e2e",
		Contexts: map[string]*clientcmdapi.Context{
			"e2e": {Cluster: "cluster", AuthInfo: "user"},
		},
	}, contextPath); err != nil {
		t.Fatalf("write context kubeconfig: %v", err)
	}
	if err := clientcmd.WriteToFile(clientcmdapi.Config{
		Clusters: map[string]*clientcmdapi.Cluster{
			"cluster": {Server: "https://api.example.test:6443"},
		},
		AuthInfos: map[string]*clientcmdapi.AuthInfo{
			"user": {Token: "token"},
		},
	}, credentialsPath); err != nil {
		t.Fatalf("write credentials kubeconfig: %v", err)
	}
	t.Setenv("KUBECONFIG", strings.Join([]string{contextPath, credentialsPath}, string(filepath.ListSeparator)))

	config, err := loadE2EConfig()
	if err != nil {
		t.Fatalf("load e2e config: %v", err)
	}
	if config.Host != "https://api.example.test:6443" {
		t.Fatalf("host = %q", config.Host)
	}
	if config.BearerToken != "token" {
		t.Fatalf("token = %q", config.BearerToken)
	}
}

func TestCreateAnonymousUserCleanupReturnsDeleteError(t *testing.T) {
	client := fake.NewClientset()
	client.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "token" {
			return false, nil, nil
		}
		return true, &authv1.TokenRequest{Status: authv1.TokenRequestStatus{Token: "test-token"}}, nil
	})
	f := &Framework{Clientset: client}
	user, err := f.CreateAnonymousUser(context.Background(), "anonymous", "default")
	if err != nil {
		t.Fatalf("create anonymous user: %v", err)
	}
	client.PrependReactor("delete", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("delete failed")
	})
	if err := user.Cleanup(); err == nil || !strings.Contains(err.Error(), "delete failed") {
		t.Fatalf("cleanup error = %v, want delete failure", err)
	}
}

func TestRetry_SucceedsOnFirstAttempt(t *testing.T) {
	calls := 0
	err := retry(3, func() error {
		calls++
		return nil
	})
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}
	if calls != 1 {
		t.Errorf("expected 1 call, got %d", calls)
	}
}

func TestRetry_SucceedsAfterTransientFailures(t *testing.T) {
	calls := 0
	err := retry(3, func() error {
		calls++
		if calls < 3 {
			return errors.New("transient")
		}
		return nil
	})
	if err != nil {
		t.Fatalf("expected no error after retry, got %v", err)
	}
	if calls != 3 {
		t.Errorf("expected 3 calls, got %d", calls)
	}
}

func TestRetry_ExhaustsAttempts(t *testing.T) {
	calls := 0
	err := retry(3, func() error {
		calls++
		return errors.New("persistent")
	})
	if err == nil {
		t.Fatal("expected error after exhausting retries")
	}
	if calls != 3 {
		t.Errorf("expected 3 calls, got %d", calls)
	}
}

func TestRetry_ZeroAttempts(t *testing.T) {
	calls := 0
	err := retry(0, func() error {
		calls++
		return errors.New("should not be called")
	})
	if err != nil {
		t.Fatalf("expected nil with 0 attempts, got %v", err)
	}
	if calls != 0 {
		t.Errorf("expected 0 calls with n=0, got %d", calls)
	}
}

func TestPoll_SucceedsImmediately(t *testing.T) {
	err := Poll(time.Millisecond, 50*time.Millisecond, func() error {
		return nil
	})
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}
}

func TestPoll_FailsOnTimeout(t *testing.T) {
	calls := 0
	err := Poll(time.Millisecond, 50*time.Millisecond, func() error {
		calls++
		return errors.New("still failing")
	})
	if err == nil {
		t.Fatal("expected error on timeout")
	}
}
