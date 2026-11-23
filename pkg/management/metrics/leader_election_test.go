package metrics

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"
	coordinationv1 "k8s.io/api/coordination/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	restfake "k8s.io/client-go/rest/fake"
	clienttesting "k8s.io/client-go/testing"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

func TestLeaderShutdownWaitsForDrainOrDeadline(t *testing.T) {
	for _, tc := range []struct {
		name    string
		drained bool
	}{{"drained", true}, {"missing drain signal", false}} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				holder, err := os.Hostname()
				require.NoError(t, err)
				released := make(chan struct{})
				transport := restfake.CreateHTTPClient(func(req *http.Request) (*http.Response, error) {
					lease := coordinationv1.Lease{
						TypeMeta:   metav1.TypeMeta{Kind: "Lease", APIVersion: "coordination.k8s.io/v1"},
						ObjectMeta: metav1.ObjectMeta{Name: k8s.MetricsLeaderLeaseName, Namespace: "test"},
						Spec:       coordinationv1.LeaseSpec{HolderIdentity: &holder},
					}
					if req.Method == http.MethodPut {
						if err := json.NewDecoder(req.Body).Decode(&lease); err != nil {
							return nil, err
						}
						if *lease.Spec.HolderIdentity == "" {
							close(released)
						}
					}
					body, err := json.Marshal(lease)
					if err != nil {
						return nil, err
					}
					return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
				}).Transport
				cfg := &rest.Config{Host: "http://lease.test", Transport: transport, ContentConfig: rest.ContentConfig{ContentType: "application/json"}}
				ctx, signal := context.WithCancel(t.Context())
				defer signal()
				drained := make(chan struct{})
				started := make(chan context.Context, 1)
				start, wait, err := startLeaderElection(ctx, cfg, "test", drained, func(ctx context.Context) { started <- ctx }, func() {})
				require.NoError(t, err)
				start()
				var term context.Context
				select {
				case term = <-started:
				case <-time.After(time.Second):
					t.Fatal("elector did not acquire the test Lease")
				}
				signal()
				time.Sleep(leaseDrainWaitTimeout - time.Second)
				synctest.Wait()
				require.NoError(t, term.Err())
				if tc.drained {
					close(drained)
				} else {
					time.Sleep(time.Second)
				}
				synctest.Wait()
				require.ErrorIs(t, term.Err(), context.Canceled)
				select {
				case <-released:
				default:
					t.Fatal("elector did not release its Lease without an explicit wait")
				}
				wait()
			})
		})
	}
}

func TestLeaderElectionStopBeforeStart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start, wait, err := startLeaderElection(t.Context(), &rest.Config{Host: "https://localhost"}, "test", nil,
			func(context.Context) { t.Error("unexpected leadership") }, func() { t.Error("unexpected election") })
		require.NoError(t, err)
		before := time.Now()
		wait()
		start()
		wait()
		require.Equal(t, before, time.Now(), "an unstarted elector must not wait for the stop timeout")
	})
}

func TestReleaseMetricsLeaseOnlyUpdatesOwnLease(t *testing.T) {
	for _, holder := range []string{"this-pod", "another-pod"} {
		t.Run(holder, func(t *testing.T) {
			ctx := context.Background()
			lease := &coordinationv1.Lease{
				ObjectMeta: metav1.ObjectMeta{Name: k8s.MetricsLeaderLeaseName, Namespace: k8s.ClusterMonitoringNamespace, ResourceVersion: "17"},
				Spec:       coordinationv1.LeaseSpec{HolderIdentity: &holder},
			}
			client := fake.NewSimpleClientset(lease)
			leases := client.CoordinationV1().Leases(lease.Namespace)
			require.NoError(t, releaseMetricsLease(ctx, leases, "this-pod"))
			got, err := leases.Get(ctx, lease.Name, metav1.GetOptions{})
			require.NoError(t, err)
			if holder == "this-pod" {
				require.Empty(t, *got.Spec.HolderIdentity)
				require.EqualValues(t, 1, *got.Spec.LeaseDurationSeconds)
				require.Equal(t, lease.ResourceVersion, got.ResourceVersion)
			} else {
				require.Equal(t, lease.Spec, got.Spec)
				require.Len(t, client.Actions(), 2, "release must not update another pod's Lease")
			}
		})
	}
}

func TestLeaderElectionRejoinsAfterLeaseLoss(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	attempts := make(chan struct{}, 3)
	done := make(chan struct{})
	go func() {
		calls := 0

		rejoinUntilStopped(ctx, ctx, func() {
			calls++
			attempts <- struct{}{}

			if calls > 1 {
				<-ctx.Done()
			}
		})
		close(done)
	}()

	for range 2 {
		select {
		case <-attempts:
		case <-time.After(time.Second):
			t.Fatal("replica did not rejoin election after losing lease")
		}
	}

	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("leader election continued after shutdown")
	}
	if len(attempts) != 0 {
		t.Fatal("new election started after shutdown")
	}
}

func TestReleaseMetricsLeaseDoesNotRetryConflictingUpdate(t *testing.T) {
	holder := "this-pod"
	lease := &coordinationv1.Lease{
		ObjectMeta: metav1.ObjectMeta{Name: k8s.MetricsLeaderLeaseName, Namespace: k8s.ClusterMonitoringNamespace, ResourceVersion: "17"},
		Spec:       coordinationv1.LeaseSpec{HolderIdentity: &holder},
	}
	client := fake.NewSimpleClientset(lease)
	client.PrependReactor("update", "leases", func(action clienttesting.Action) (bool, runtime.Object, error) {
		update := action.(clienttesting.UpdateAction).GetObject().(*coordinationv1.Lease)
		require.Equal(t, "17", update.ResourceVersion)
		return true, nil, apierrors.NewConflict(coordinationv1.Resource("leases"), lease.Name, nil)
	})
	leases := client.CoordinationV1().Leases(lease.Namespace)
	require.True(t, apierrors.IsConflict(releaseMetricsLease(t.Context(), leases, holder)))
	require.Len(t, client.Actions(), 2)
}
