package k8s

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	osmv1 "github.com/openshift/api/monitoring/v1"
	osmv1client "github.com/openshift/client-go/monitoring/clientset/versioned"
	"github.com/stretchr/testify/require"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/rest"
)

func TestDeleteARC_RequiresValidatedUIDAndResourceVersion(t *testing.T) {
	arc := osmv1.AlertRelabelConfig{ObjectMeta: metav1.ObjectMeta{
		Namespace: ClusterMonitoringNamespace, Name: "arc-rule", UID: "validated-uid", ResourceVersion: "1",
	}}
	for _, tc := range []struct {
		name    string
		liveUID types.UID
		liveRV  string
	}{
		{name: "unchanged", liveUID: arc.UID, liveRV: arc.ResourceVersion},
		{name: "modified after validation", liveUID: arc.UID, liveRV: "2"},
		{name: "recreated after validation", liveUID: "replacement-uid", liveRV: "2"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deleted := false
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				require.Equal(t, http.MethodDelete, r.Method)
				require.Equal(t, "/apis/monitoring.openshift.io/v1/namespaces/"+arc.Namespace+"/alertrelabelconfigs/"+arc.Name, r.URL.Path)
				var options metav1.DeleteOptions
				require.NoError(t, json.NewDecoder(r.Body).Decode(&options))
				require.NotNil(t, options.Preconditions)
				require.Equal(t, &arc.UID, options.Preconditions.UID)
				require.Equal(t, &arc.ResourceVersion, options.Preconditions.ResourceVersion)
				if *options.Preconditions.UID != tc.liveUID || *options.Preconditions.ResourceVersion != tc.liveRV {
					err := apierrors.NewConflict(schema.GroupResource{Group: "monitoring.openshift.io", Resource: "alertrelabelconfigs"}, arc.Name, fmt.Errorf("delete preconditions failed"))
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusConflict)
					require.NoError(t, json.NewEncoder(w).Encode(err.Status()))
					return
				}
				deleted = true
				w.WriteHeader(http.StatusNoContent)
			}))
			defer server.Close()
			cs, err := osmv1client.NewForConfig(&rest.Config{Host: server.URL})
			require.NoError(t, err)
			manager := &alertRelabelConfigManager{clientset: cs}

			err = manager.Delete(t.Context(), arc)

			if tc.name == "unchanged" {
				require.NoError(t, err)
				require.True(t, deleted)
			} else {
				require.True(t, apierrors.IsConflict(err), "expected Kubernetes Conflict, got %v", err)
				require.False(t, deleted)
			}
		})
	}
}
