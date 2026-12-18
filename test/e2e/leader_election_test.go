//go:build e2e

package e2e

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/tools/portforward"

	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/test/e2e/framework"
)

const (
	pluginDeploymentName = "monitoring-plugin"
	leaderPollInterval   = 5 * time.Second
	leaderPollTimeout    = 3 * time.Minute
	// exclusivePollTimeout bounds the per-replica emission check, which
	// scrapes every ready replica and may wait for the holder's first
	// sync to complete.
	exclusivePollTimeout = 2 * time.Minute
	// apiRequestTimeout bounds individual API requests so a stalled call
	// cannot hang the test phase that started it.
	apiRequestTimeout = 30 * time.Second
)

// TestAlertMetricsElectsSingleLeader verifies that with multiple plugin
// replicas available, only a single replica is elected as the alert-metrics
// leader: the holder of the monitoring-plugin-metrics Lease must be one of
// the ready plugin pods, and only the holder serves the alert metric
// families.
func TestAlertMetricsElectsSingleLeader(t *testing.T) {
	f, err := framework.New()
	if err != nil {
		t.Fatalf("Failed to create framework: %v", err)
	}

	probeCtx, cancelProbe := context.WithTimeout(context.Background(), routePollTimeout)
	defer cancelProbe()
	requireMetricsClientCAWiring(probeCtx, t, f)

	// Deployment setup requests get a bounded context of their own,
	// independent of the polling contexts below.
	setupCtx, cancelSetup := context.WithTimeout(context.Background(), apiRequestTimeout)
	defer cancelSetup()
	deployments := f.Clientset.AppsV1().Deployments(k8s.ClusterMonitoringNamespace)

	deployment, err := deployments.Get(setupCtx, pluginDeploymentName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("Failed to get deployment %s/%s: %v", k8s.ClusterMonitoringNamespace, pluginDeploymentName, err)
	}

	replicas := int32(1)
	if deployment.Spec.Replicas != nil {
		replicas = *deployment.Spec.Replicas
	}

	if replicas < 2 {
		t.Skipf("leader-election check requires at least two desired replicas; deployment has %d", replicas)
	}

	podSelector := metav1.FormatLabelSelector(deployment.Spec.Selector)

	// The polling context bounds every request the callback makes, so a
	// stalled call is cancelled when the poll budget is exhausted.
	pollCtx, cancelPoll := context.WithTimeout(context.Background(), leaderPollTimeout)
	defer cancelPoll()

	// Wait for at least two ready replicas and a Lease holder that is one of
	// them. The holder is the single replica emitting the alert metrics.
	var holder string
	err = framework.Poll(leaderPollInterval, leaderPollTimeout, func() error {
		_, _, state, err := pluginReplicas(pollCtx, f, podSelector)
		if err != nil {
			return err
		}
		holder = state.holder
		return nil
	})
	if err != nil {
		t.Fatalf("Timeout waiting for a single leader among the plugin replicas: %v", err)
	}

	t.Logf("Lease %s is held by a single ready replica: %s", k8s.MetricsLeaderLeaseName, holder)

	// Exclusive emission: scrape every ready replica directly, bypassing
	// the shared route, and require alert samples only from the holder.
	// The Lease holder and the ready replica set can change mid-check, as
	// the pods are scraped one after another. Re-reading both after
	// sampling and comparing them with the state captured before
	// therefore guards the whole sampling window; on any change the check
	// retries from scratch.
	checkCtx, cancelCheck := context.WithTimeout(context.Background(), exclusivePollTimeout)
	defer cancelCheck()

	var holderSamples int
	err = framework.Poll(leaderPollInterval, exclusivePollTimeout, func() error {
		pods, ready, before, err := pluginReplicas(checkCtx, f, podSelector)
		if err != nil {
			return err
		}
		target, err := httpsMetricsTarget(checkCtx, f)
		if err != nil {
			return err
		}
		podByName := make(map[string]*corev1.Pod, len(pods.Items))
		for i := range pods.Items {
			podByName[pods.Items[i].Name] = &pods.Items[i]
		}
		for name := range ready {
			// Each pod resolves the service target port on its own, so
			// replicas serving on different port numbers are contacted
			// correctly.
			port, err := pluginMetricsPort(podByName[name], target)
			if err != nil {
				return err
			}
			body, err := scrapePodMetrics(checkCtx, f, name, port)
			if err != nil {
				return err
			}
			samples := countAlertSamples(body)
			switch {
			case name == before.holder && samples == 0:
				return fmt.Errorf("holder %s does not serve %s samples yet", name, alertsEffectiveMetricName)
			case name != before.holder && samples > 0:
				return fmt.Errorf("replica %s also serves alert metric samples; expected them only from the holder %s", name, before.holder)
			}
			if name == before.holder {
				holderSamples = samples
			}
		}
		// A replica that became ready mid-check was never scraped, so the
		// ready set must be unchanged before the result is accepted.
		podsAfter, err := f.Clientset.CoreV1().Pods(k8s.ClusterMonitoringNamespace).List(checkCtx, metav1.ListOptions{
			LabelSelector: podSelector,
		})
		if err != nil {
			return err
		}
		if !sameReadySet(ready, readyPluginPods(podsAfter)) {
			return fmt.Errorf("the set of ready replicas changed while sampling, retrying")
		}
		after, err := metricsLeaseState(checkCtx, f)
		if err != nil {
			return err
		}
		// Comparing the UID as well rejects a recreated Lease, while
		// ordinary renewals of the same Lease keep the check valid.
		if after != before {
			return fmt.Errorf(
				"leadership changed while sampling the replicas (holder %s -> %s, transitions %d -> %d, lease %s -> %s), retrying",
				before.holder, after.holder, before.transitions, after.transitions, before.uid, after.uid,
			)
		}
		holder = before.holder
		return nil
	})
	if err != nil {
		t.Fatalf("Timeout verifying that only the Lease holder serves %s samples: %v", alertsEffectiveMetricName, err)
	}
	t.Logf("Alert metric samples are served only by the leader %s (%d series)", holder, holderSamples)
}

// pluginReplicas lists the plugin pods, the subset that is ready, and the
// current metrics Lease state. It returns an error while fewer than two
// replicas are ready or the holder is not one of them, which makes it
// directly usable inside poll callbacks.
func pluginReplicas(ctx context.Context, f *framework.Framework, podSelector string) (*corev1.PodList, map[string]struct{}, leaseState, error) {
	pods, err := f.Clientset.CoreV1().Pods(k8s.ClusterMonitoringNamespace).List(ctx, metav1.ListOptions{
		LabelSelector: podSelector,
	})
	if err != nil {
		return nil, nil, leaseState{}, err
	}

	ready := readyPluginPods(pods)
	if len(ready) < 2 {
		return nil, nil, leaseState{}, fmt.Errorf("waiting for ready plugin replicas: %d/%d", len(ready), 2)
	}

	state, err := metricsLeaseState(ctx, f)
	if err != nil {
		return nil, nil, leaseState{}, err
	}
	if state.holder == "" {
		return nil, nil, leaseState{}, fmt.Errorf("waiting for the %s Lease to be acquired", k8s.MetricsLeaderLeaseName)
	}

	// Check the freshly read holder against this iteration's ready set; a
	// holder from a previous iteration may have been replaced since.
	if _, ok := ready[state.holder]; !ok {
		return nil, nil, leaseState{}, fmt.Errorf("waiting for the Lease holder %s to be a ready plugin pod", state.holder)
	}
	return pods, ready, state, nil
}

// readyPluginPods returns the names of the pods in the list that report the
// ready condition.
func readyPluginPods(pods *corev1.PodList) map[string]struct{} {
	ready := make(map[string]struct{})
	for _, pod := range pods.Items {
		for _, condition := range pod.Status.Conditions {
			if condition.Type == corev1.PodReady && condition.Status == corev1.ConditionTrue {
				ready[pod.Name] = struct{}{}
				break
			}
		}
	}
	return ready
}

// sameReadySet reports whether two ready sets contain the same pod names.
func sameReadySet(a, b map[string]struct{}) bool {
	if len(a) != len(b) {
		return false
	}
	for name := range a {
		if _, ok := b[name]; !ok {
			return false
		}
	}
	return true
}

// leaseState captures the metrics Lease attributes compared around a scrape
// window to detect a leadership change that happened mid-check. The UID
// rejects a recreated Lease whose holder and transition count match.
type leaseState struct {
	holder      string
	transitions int32
	uid         types.UID
}

// metricsLeaseState reads the current metrics Lease holder, its transition
// count, and its UID.
func metricsLeaseState(ctx context.Context, f *framework.Framework) (leaseState, error) {
	lease, err := f.Clientset.CoordinationV1().Leases(k8s.ClusterMonitoringNamespace).Get(
		ctx, k8s.MetricsLeaderLeaseName, metav1.GetOptions{},
	)
	if err != nil {
		return leaseState{}, err
	}
	state := leaseState{uid: lease.UID}
	if lease.Spec.HolderIdentity != nil {
		state.holder = *lease.Spec.HolderIdentity
	}
	if lease.Spec.LeaseTransitions != nil {
		state.transitions = *lease.Spec.LeaseTransitions
	}
	return state, nil
}

// httpsMetricsTarget returns the https port reference the plugin service
// targets; each pod resolves it to its own serving port.
func httpsMetricsTarget(ctx context.Context, f *framework.Framework) (intstr.IntOrString, error) {
	service, err := f.Clientset.CoreV1().Services(k8s.ClusterMonitoringNamespace).Get(ctx, pluginDeploymentName, metav1.GetOptions{})
	if err != nil {
		return intstr.IntOrString{}, fmt.Errorf("get %s service: %w", pluginDeploymentName, err)
	}
	for _, port := range service.Spec.Ports {
		if port.Name == "https" {
			return port.TargetPort, nil
		}
	}
	return intstr.IntOrString{}, fmt.Errorf("service %s exposes no https port", pluginDeploymentName)
}

// pluginMetricsPort resolves the https metrics port for a single pod.
// Numeric service targets name the port directly; named targets resolve
// against that pod's own container ports.
func pluginMetricsPort(pod *corev1.Pod, target intstr.IntOrString) (int32, error) {
	if target.Type == intstr.Int {
		return int32(target.IntValue()), nil
	}
	for _, container := range pod.Spec.Containers {
		for _, port := range container.Ports {
			if port.Name == target.String() {
				return port.ContainerPort, nil
			}
		}
	}
	return 0, fmt.Errorf("pod %s declares no container port named %s", pod.Name, target.String())
}

// scrapePodMetrics scrapes /metrics from one specific plugin pod through an
// API-server port forward, so the result is tied to that replica instead of
// whichever backend the shared route happens to pick. The metrics endpoint
// authenticates the scrape client certificate, which requires the TLS
// session to reach the pod itself.
func scrapePodMetrics(ctx context.Context, f *framework.Framework, podName string, port int32) (string, error) {
	apiURL, err := url.Parse(f.RestConfig.Host)
	if err != nil {
		return "", fmt.Errorf("parse API server URL: %w", err)
	}
	apiURL.Path = fmt.Sprintf("/api/v1/namespaces/%s/pods/%s/portforward", k8s.ClusterMonitoringNamespace, podName)
	dialer, err := framework.NewPortForwardDialer(ctx, f.RestConfig, apiURL)
	if err != nil {
		return "", fmt.Errorf("create port-forward transport: %w", err)
	}

	ready := make(chan struct{})
	stop := make(chan struct{})
	forwarder, err := portforward.NewOnAddresses(
		dialer,
		[]string{"127.0.0.1"},
		[]string{fmt.Sprintf("0:%d", port)},
		stop,
		ready,
		os.Stderr,
		os.Stderr,
	)
	if err != nil {
		return "", fmt.Errorf("create port forward to pod %s: %w", podName, err)
	}

	forwardErr := make(chan error, 1)
	go func() {
		defer close(forwardErr)
		forwardErr <- forwarder.ForwardPorts()
	}()
	defer func() {
		close(stop)
		<-forwardErr
	}()

	select {
	case <-ready:
	case err := <-forwardErr:
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		return "", fmt.Errorf("port forward to pod %s: %w", podName, err)
	case <-ctx.Done():
		return "", fmt.Errorf("port forward to pod %s: %w", podName, ctx.Err())
	}

	ports, err := forwarder.GetPorts()
	if err != nil {
		return "", fmt.Errorf("read local port-forward port: %w", err)
	}
	return scrapeMetrics(ctx, f, fmt.Sprintf("https://127.0.0.1:%d", ports[0].Local))
}

// countAlertSamples counts sample lines of the alert metric families. Every
// replica serves the families' HELP/TYPE exposition, so comment lines are
// ignored: only the holder reports samples.
func countAlertSamples(body string) int {
	count := 0
	for _, line := range strings.Split(body, "\n") {
		if strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, alertsEffectiveMetricName) || strings.HasPrefix(line, alertsDroppedMetricName) {
			count++
		}
	}
	return count
}
