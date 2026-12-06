//go:build e2e

package e2e

import (
	"context"
	"fmt"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/test/e2e/framework"
)

const (
	pluginDeploymentName = "monitoring-plugin"
	leaderPollInterval   = 5 * time.Second
	leaderPollTimeout    = 3 * time.Minute

	followerCheckTimeout  = 3 * time.Minute
	followerCheckMaxTries = 3
)

// TestAlertMetricsElectsSingleLeader verifies that with multiple plugin
// replicas available, only a single replica is elected as the alert-metrics
// leader: the holder of the monitoring-plugin-metrics Lease must be one of
// the ready plugin pods, and the metric family is still served.
func TestAlertMetricsElectsSingleLeader(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	requireMetricsClientCAWiring(t, f)

	ctx := context.Background()
	deployments := f.Clientset.AppsV1().Deployments(k8s.ClusterMonitoringNamespace)

	deployment, err := deployments.Get(ctx, pluginDeploymentName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("Failed to get deployment %s/%s: %v", k8s.ClusterMonitoringNamespace, pluginDeploymentName, err)
	}

	replicas := int32(1)
	if deployment.Spec.Replicas != nil {
		replicas = *deployment.Spec.Replicas
	}

	// The operator reconciles the deployment's replica count and schedules
	// replicas with a hard anti-affinity, so the test only observes the
	// deployment as deployed instead of scaling it. Clusters running a
	// single replica are skipped.
	if replicas < 2 {
		t.Skipf("Skipping leader-election check: %s runs %d replicas", pluginDeploymentName, replicas)
	}

	podSelector := metav1.FormatLabelSelector(deployment.Spec.Selector)

	// Wait for at least two ready replicas and a Lease holder that is one of
	// them. The holder is the single replica emitting the alert metrics.
	var holder string
	err = framework.PollWithContext(ctx, leaderPollInterval, leaderPollTimeout, func(ctx context.Context) error {
		lease, err := f.Clientset.CoordinationV1().Leases(k8s.ClusterMonitoringNamespace).Get(
			ctx, k8s.MetricsLeaderLeaseName, metav1.GetOptions{},
		)
		if err != nil {
			return err
		}
		if lease.Spec.HolderIdentity == nil || *lease.Spec.HolderIdentity == "" {
			return fmt.Errorf("waiting for the %s Lease to be acquired", k8s.MetricsLeaderLeaseName)
		}
		holder = *lease.Spec.HolderIdentity

		pods, err := f.Clientset.CoreV1().Pods(k8s.ClusterMonitoringNamespace).List(ctx, metav1.ListOptions{
			LabelSelector: podSelector,
		})
		if err != nil {
			return err
		}

		readyPods := 0
		holderReady := false
		for _, pod := range pods.Items {
			for _, condition := range pod.Status.Conditions {
				if condition.Type == corev1.PodReady && condition.Status == corev1.ConditionTrue {
					readyPods++
					if pod.Name == holder {
						holderReady = true
					}
					break
				}
			}
		}
		if readyPods < 2 {
			return fmt.Errorf("waiting for ready plugin replicas: %d/%d", readyPods, 2)
		}

		if !holderReady {
			return fmt.Errorf("waiting for the Lease holder %s to be a ready plugin pod", holder)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for a single leader among the plugin replicas: %v", err)
	}

	t.Logf("Lease %s is held by a single ready replica: %s", k8s.MetricsLeaderLeaseName, holder)

	// The leader keeps serving the metric family while other replicas stand by.
	samples := waitForMetricSamples(t, f, nil)
	t.Logf("Metric family %s is served by the leader (%d series)", alertsEffectiveMetricName, len(samples))

	// Followers must not emit the family: a collector running without
	// leadership would duplicate every series cluster-wide.
	assertFollowersExposeNoAlertMetrics(t, f, podSelector)
}

// assertFollowersExposeNoAlertMetrics scrapes every ready plugin replica
// except the current Lease holder and asserts that none exposes an
// effective-alert series. The check restarts when leadership changes
// mid-scrape, so a leader handover cannot be mistaken for a follower
// emitting metrics.
func assertFollowersExposeNoAlertMetrics(t *testing.T, f *framework.Framework, podSelector string) {
	t.Helper()

	ctx, cancel := context.WithTimeout(context.Background(), followerCheckTimeout)
	defer cancel()

	for try := 1; ; try++ {
		holder, err := leaseHolder(ctx, f)
		if err != nil {
			t.Fatalf("Failed to read the %s Lease: %v", k8s.MetricsLeaderLeaseName, err)
		}

		pods, err := f.Clientset.CoreV1().Pods(k8s.ClusterMonitoringNamespace).List(ctx, metav1.ListOptions{
			LabelSelector: podSelector,
		})
		if err != nil {
			t.Fatalf("Failed to list plugin pods: %v", err)
		}

		scraped := 0
		leadershipMoved := false
		for _, pod := range pods.Items {
			if pod.Name == holder || !podReady(pod) {
				continue
			}

			body, err := scrapePodMetrics(ctx, f, pod.Name)
			if err != nil {
				t.Fatalf("Failed to scrape follower %s: %v", pod.Name, err)
			}

			// Re-check the holder so a handover during the scrape cannot
			// make the old leader look like an emitting follower.
			currentHolder, err := leaseHolder(ctx, f)
			if err != nil {
				t.Fatalf("Failed to re-read the %s Lease: %v", k8s.MetricsLeaderLeaseName, err)
			}
			if currentHolder != holder {
				t.Logf("Leadership moved from %s to %s during the follower check, retrying",
					holder, currentHolder)
				leadershipMoved = true
				break
			}

			samples, err := parseMetricSamples(body)
			if err != nil {
				t.Fatalf("Failed to parse metrics of follower %s: %v", pod.Name, err)
			}
			if len(samples) != 0 {
				t.Errorf("Follower %s exposes %d %s series, expected 0: %s",
					pod.Name, len(samples), alertsEffectiveMetricName, samples[0].Metric.String())
			}
			scraped++
		}

		if !leadershipMoved {
			if scraped == 0 {
				t.Fatalf("No ready follower replica of %s found to scrape", pluginDeploymentName)
			}
			return
		}
		if try >= followerCheckMaxTries {
			t.Fatal("Leadership kept changing during the follower check")
		}
	}
}

// podReady reports whether the pod's Ready condition is true.
func podReady(pod corev1.Pod) bool {
	for _, condition := range pod.Status.Conditions {
		if condition.Type == corev1.PodReady {
			return condition.Status == corev1.ConditionTrue
		}
	}
	return false
}
