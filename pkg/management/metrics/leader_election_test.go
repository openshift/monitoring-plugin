package metrics

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	coordinationv1 "k8s.io/api/coordination/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	clienttesting "k8s.io/client-go/testing"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
)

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

		runLeaderElection(ctx, func(ctx context.Context) {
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
