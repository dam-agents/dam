package reconciler

import (
	"context"
	stderrors "errors"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	metadatafake "k8s.io/client-go/metadata/fake"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

// TEST_OVERVIEW: The release-namespace sweep. An Agent's ext-authz Service and
// TEST_OVERVIEW: its AuthorizationPolicies cannot be owned across namespaces, so a delete
// TEST_OVERVIEW: that gave up, or an anchor removed out of band, leaves them behind. The sweep
// TEST_OVERVIEW: removes them only when the Agent's row is gone, only after the same grace a
// TEST_OVERVIEW: machine and an anchor get, and never for an Agent that is still there.
// TEST_OVERVIEW: The ext-authz policy belongs to no live Agent any more, so a pass removes one
// TEST_OVERVIEW: it finds at once, whether its Agent lives or not.
// TEST_OVERVIEW: The per-agent ext-authz Service an earlier release wrote is retired on the same pass,
// TEST_OVERVIEW: once no gateway pod can still dial it: a pod without the shared label holds back its
// TEST_OVERVIEW: own Agent's Service, or those of every Agent of its owner.

// TEST_SCENARIO: A clean pass over a fleet of healthy Agents lists the fleet once and reads no Agent
// TEST_SCENARIO: live; the one object whose Agent is gone is the only thing re-read, and only to
// TEST_SCENARIO: confirm the row is gone before its grace starts.
func TestReleaseNsSweepReadsTheFleetOnceAndRechecksOnlySuspects(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(5)
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	createAgents(t, r, agents...)
	for _, agent := range agents {
		_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Create(ctx, &corev1.Service{
			ObjectMeta: metav1.ObjectMeta{
				Name:      r.config.ExtAuthzServiceName(agent.Name),
				Namespace: r.config.ReleaseNamespace,
				Labels:    map[string]string{LabelAgent: agent.Name},
			},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}

	lists, gets := backend.readCounts()
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	afterLists, afterGets := backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 0, afterGets-gets, "the sweep read a healthy Agent live")
	for _, agent := range agents {
		_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(agent.Name), metav1.GetOptions{})
		require.NoError(t, err, "a live Agent's ext-authz Service was removed")
	}

	orphan := agents[3]
	deleteAgent(t, r, orphan.Name)
	now := time.Now()
	r.clock = func() time.Time { return now }
	lists, gets = backend.readCounts()
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	afterLists, afterGets = backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 1, afterGets-gets, "the sweep read more than the one suspect live")
	_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(orphan.Name), metav1.GetOptions{})
	require.NoError(t, err, "an orphan was removed before its grace ran out")
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(agents[0].Name), metav1.GetOptions{})
	require.NoError(t, err, "a live Agent's ext-authz Service was removed")

	now = now.Add(orphanGrace + time.Minute)
	lists, gets = backend.readCounts()
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	afterLists, afterGets = backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 1, afterGets-gets, "the sweep read more than the one suspect live")
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(orphan.Name), metav1.GetOptions{})
	assert.True(t, apierrors.IsNotFound(err), "an orphan outlived its grace")
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(agents[0].Name), metav1.GetOptions{})
	require.NoError(t, err, "a live Agent's ext-authz Service was removed")
}

// TEST_SCENARIO: The fleet list omits an Agent that is still there. The sweep must read that Agent live,
// TEST_SCENARIO: find it, and keep its release-namespace objects however long the omission lasts.
func TestReleaseNsSweepKeepsTheObjectsOfAnAgentOnlyTheListOmits(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(2)
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	createAgents(t, r, agents...)
	for _, agent := range agents {
		_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Create(ctx, &corev1.Service{
			ObjectMeta: metav1.ObjectMeta{
				Name:      r.config.ExtAuthzServiceName(agent.Name),
				Namespace: r.config.ReleaseNamespace,
				Labels:    map[string]string{LabelAgent: agent.Name},
			},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	omitted := agents[1]
	backend.listOnly = func(fleet []unstructured.Unstructured) []unstructured.Unstructured {
		out := make([]unstructured.Unstructured, 0, len(fleet))
		for _, agent := range fleet {
			if agent.GetName() != omitted.Name {
				out = append(out, agent)
			}
		}
		return out
	}

	now := time.Now()
	r.clock = func() time.Time { return now }
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	now = now.Add(orphanGrace + time.Minute)
	_, gets := backend.readCounts()
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	_, afterGets := backend.readCounts()
	assert.Equal(t, 1, afterGets-gets, "the sweep did not read the Agent the list omitted")
	_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(omitted.Name), metav1.GetOptions{})
	require.NoError(t, err, "the objects of a live Agent the list omitted went")
}

// TEST_SCENARIO: The fleet read takes longer than the grace. The grace runs from the read that confirmed the
// TEST_SCENARIO: Agent gone, so the pass that follows it still waits before it removes anything.
func TestReleaseNsSweepMeasuresTheGraceFromTheLiveRead(t *testing.T) {
	ctx := context.Background()
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Create(ctx, &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      r.config.ExtAuthzServiceName("gone-agent"),
			Namespace: r.config.ReleaseNamespace,
			Labels:    map[string]string{LabelAgent: "gone-agent"},
		},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	now := time.Now()
	r.clock = func() time.Time { return now }
	slow := true
	backend.listOnly = func(fleet []unstructured.Unstructured) []unstructured.Unstructured {
		if slow {
			slow = false
			now = now.Add(orphanGrace + time.Minute)
		}
		return fleet
	}

	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName("gone-agent"), metav1.GetOptions{})
	require.NoError(t, err, "the grace was measured from the pass's start, not from the read that confirmed the Agent gone")

	now = now.Add(orphanGrace + time.Minute)
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName("gone-agent"), metav1.GetOptions{})
	assert.True(t, apierrors.IsNotFound(err), "an orphan outlived its grace")
}

// TEST_SCENARIO: gateways check against the release's own ext-authz Service now, so an install that still holds a per-agent ext-authz policy loses it on the first pass, though its Agent lives on, in either Agent store. The harness policy beside it stays, as the waypoint still enforces it, and so does a policy the controller did not make: one whose name is not its Agent's, or one without the controller's managed-by label.
func TestReleaseNsSweepRemovesARetiredExtAuthzPolicy(t *testing.T) {
	for _, crd := range []bool{false, true} {
		t.Run(fmt.Sprintf("crd=%v", crd), func(t *testing.T) {
			ctx := context.Background()
			agents := anchorPassAgents(2)
			r, _ := setupReconciler(t, nil)
			backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
			backend.writable = crd
			r.WithAgentBackend(backend)
			require.Equal(t, !crd, r.anchors)
			createAgents(t, r, agents...)
			agent := agents[0].Name
			owned := map[string]string{LabelAgent: agent, envoyManagedByLabel: "platform-controller"}
			retired := authzPolicy(agent+retiredExtAuthzPolicySuffix, r.config.ReleaseNamespace, r.config.Namespace, metav1.OwnerReference{}, owned, nil)
			kept := []*unstructured.Unstructured{
				authzPolicy(agent+"-harness-allow", r.config.ReleaseNamespace, r.config.Namespace, metav1.OwnerReference{}, owned, nil),
				authzPolicy("audit"+retiredExtAuthzPolicySuffix, r.config.ReleaseNamespace, r.config.Namespace, metav1.OwnerReference{}, owned, nil),
				authzPolicy(agents[1].Name+retiredExtAuthzPolicySuffix, r.config.ReleaseNamespace, r.config.Namespace, metav1.OwnerReference{}, map[string]string{LabelAgent: agents[1].Name}, nil),
			}
			for _, p := range append([]*unstructured.Unstructured{retired}, kept...) {
				_, err := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).Create(ctx, p, metav1.CreateOptions{})
				require.NoError(t, err)
			}

			require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
			_, err := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).Get(ctx, retired.GetName(), metav1.GetOptions{})
			assert.True(t, apierrors.IsNotFound(err), "a retired ext-authz policy outlived the pass")
			for _, p := range kept {
				_, err = r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).Get(ctx, p.GetName(), metav1.GetOptions{})
				assert.NoError(t, err, "%s went", p.GetName())
			}
		})
	}
}

// UNIT_BOUNDARY_DESCRIPTION: a per-agent ext-authz Service as the old builder wrote it: its Agent's exact name, and the controller's managed-by label.
func legacyExtAuthzService(t *testing.T, r *AgentReconciler, agent, name string) {
	t.Helper()
	if name == "" {
		name = r.config.ExtAuthzServiceName(agent)
	}
	_, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Create(context.Background(), &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: r.config.ReleaseNamespace,
			Labels:    map[string]string{LabelAgent: agent, discoveryv1.LabelManagedBy: "platform-controller"},
		},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
}

func perAgentServiceRetired(t *testing.T, r *AgentReconciler, agent string) bool {
	t.Helper()
	_, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Get(context.Background(), r.config.ExtAuthzServiceName(agent), metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return true
	}
	require.NoError(t, err)
	return false
}

// UNIT_BOUNDARY_DESCRIPTION: a gateway pod as an earlier release's template made it — without labelExtAuthzShared — in the shape the pass must count: started, still pending, or already terminating.
type gatewayPodShape struct {
	labels      map[string]string
	phase       corev1.PodPhase
	terminating bool
}

func createGatewayPodShape(t *testing.T, client *fake.Clientset, name string, shape gatewayPodShape) {
	t.Helper()
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "test-agents", Labels: shape.labels},
		Status:     corev1.PodStatus{Phase: shape.phase},
	}
	if shape.terminating {
		now := metav1.Now()
		pod.DeletionTimestamp = &now
	}
	_, err := client.CoreV1().Pods("test-agents").Create(context.Background(), pod, metav1.CreateOptions{})
	require.NoError(t, err)
}

func ownGatewayPodLabels(agent string) map[string]string {
	return map[string]string{LabelAgent: agent, LabelPair: agent, LabelRole: RoleGateway, envoyOwnerLabel: "owner-1"}
}

func sharedExtAuthzPodLabels(agent string) map[string]string {
	labels := ownGatewayPodLabels(agent)
	labels[labelExtAuthzShared] = "shared"
	return labels
}

func ownerGatewayPodLabels(owner string) map[string]string {
	return map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, LabelRole: RoleGateway, envoyOwnerLabel: owner}
}

// UNIT_BOUNDARY_DESCRIPTION: the sweep's own setup as a test helper: a fresh reconciler on the given fleet, on the custom resources or on the rows, so every rule of the sweep is held in both Agent stores.
func sweepOnBothStores(t *testing.T, agents []*apiv1.Agent, run func(t *testing.T, r *AgentReconciler, client *fake.Clientset)) {
	t.Helper()
	for _, writable := range []bool{true, false} {
		t.Run(fmt.Sprintf("crd=%v", writable), func(t *testing.T) {
			r, client := setupReconciler(t, nil)
			backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
			backend.writable = writable
			r.WithAgentBackend(backend)
			require.Equal(t, !writable, r.anchors)
			createAgents(t, r, agents...)
			now := r.startedAt.Add(extAuthzRetireHold)
			r.clock = func() time.Time { return now }
			run(t, r, client)
		})
	}
}

// TEST_SCENARIO: no gateway pod goes without the shared label, so nothing can dial a per-agent ext-authz Service any more and the pass retires the ones an earlier release wrote, whether the fleet is the custom resources or the rows. A Service the controller did not make — another name, or no managed-by label — is not its to retire.
func TestReleaseNsSweepRetiresPerAgentExtAuthzServices(t *testing.T) {
	agents := anchorPassAgents(3)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, _ *fake.Clientset) {
		ctx := context.Background()
		legacyExtAuthzService(t, r, agents[0].Name, "")
		legacyExtAuthzService(t, r, agents[1].Name, "")
		foreign := &corev1.Service{ObjectMeta: metav1.ObjectMeta{
			Name:      r.config.ExtAuthzServiceName(agents[0].Name) + "-old",
			Namespace: r.config.ReleaseNamespace,
			Labels:    map[string]string{LabelAgent: agents[0].Name, discoveryv1.LabelManagedBy: "platform-controller"},
		}}
		unmanaged := &corev1.Service{ObjectMeta: metav1.ObjectMeta{
			Name:      r.config.ExtAuthzServiceName(agents[2].Name),
			Namespace: r.config.ReleaseNamespace,
			Labels:    map[string]string{LabelAgent: agents[2].Name},
		}}
		for _, svc := range []*corev1.Service{foreign, unmanaged} {
			_, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Create(ctx, svc, metav1.CreateOptions{})
			require.NoError(t, err)
		}

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		assert.True(t, perAgentServiceRetired(t, r, agents[0].Name), "a Service nothing dials outlived the pass")
		assert.True(t, perAgentServiceRetired(t, r, agents[1].Name), "a Service nothing dials outlived the pass")
		for _, svc := range []*corev1.Service{foreign, unmanaged} {
			_, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, svc.Name, metav1.GetOptions{})
			assert.NoError(t, err, "%s is not the controller's to retire", svc.Name)
		}
	})
}

// TEST_SCENARIO: a gateway pod without the shared label may still dial its own Agent's ext-authz Service, whatever its phase: a pending pod is about to answer with the configuration it was made from, and a terminating one answers until it is gone. It holds back that Agent's Service alone, while a pod carrying the label holds back nothing.
func TestReleaseNsSweepHoldsBackTheServiceOfTheGatewayPodThatStillHasIt(t *testing.T) {
	for name, want := range map[string]struct {
		pod       gatewayPodShape
		holdsBack bool
	}{
		"running":     {pod: gatewayPodShape{labels: ownGatewayPodLabels("agent-1")}, holdsBack: true},
		"pending":     {pod: gatewayPodShape{labels: ownGatewayPodLabels("agent-1"), phase: corev1.PodPending}, holdsBack: true},
		"terminating": {pod: gatewayPodShape{labels: ownGatewayPodLabels("agent-1"), terminating: true}, holdsBack: true},
		"shared":      {pod: gatewayPodShape{labels: sharedExtAuthzPodLabels("agent-1")}, holdsBack: false},
	} {
		t.Run(name, func(t *testing.T) {
			agents := anchorPassAgents(2)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range agents {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				createGatewayPodShape(t, client, "agent-1-gateway-0", want.pod)

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-1"), "the Service of agent-1 was judged on the label alone")
				assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a Service no gateway pod holds back outlived the pass")
			})
		})
	}
}

// TEST_SCENARIO: an owner gateway renders every machine of its owner, so a pod of it without the shared label holds back the Services of every Agent of that owner, and only those: another owner's Agent, and one the fleet read does not place, are judged on their own gateway pods — an Agent whose owner cannot be read is held back, since that pod may be serving it.
func TestReleaseNsSweepHoldsBackAnOwnerGatewaysAgents(t *testing.T) {
	agents := anchorPassAgents(3)
	agents[2].Labels = map[string]string{envoyOwnerLabel: "owner-2"}
	unplaced := anchorPassAgents(1)[0]
	unplaced.Name, unplaced.UID = "agent-unknown-owner", "uid-agent-unknown-owner"
	unplaced.Labels = nil
	sweepOnBothStores(t, append(agents, unplaced), func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range append(agents, unplaced) {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		createGatewayPodShape(t, client, "platform-gateway-owner-1-0", gatewayPodShape{labels: ownerGatewayPodLabels("owner-1"), phase: corev1.PodRunning})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		assert.False(t, perAgentServiceRetired(t, r, "agent-0"), "an owner gateway pod without the label still renders this Agent")
		assert.False(t, perAgentServiceRetired(t, r, "agent-1"), "an owner gateway pod without the label still renders this Agent")
		assert.True(t, perAgentServiceRetired(t, r, "agent-2"), "another owner's Agent was held back")
		assert.False(t, perAgentServiceRetired(t, r, "agent-unknown-owner"), "an Agent the fleet read cannot place was judged anyway")
	})
}

// TEST_SCENARIO: the gateway pods cannot be read, so the pass does not know whether anything still dials a per-agent Service: it deletes none of them and reports the failure, which the next pass ten minutes later answers with a fresh read.
func TestReleaseNsSweepRetiresNothingWhenItCannotReadTheGatewayPods(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, _ *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		r.meta.(*metadatafake.FakeMetadataClient).PrependReactor("list", "pods", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, stderrors.New("the API server is not answering")
		})

		require.Error(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range agents {
			assert.False(t, perAgentServiceRetired(t, r, agent.Name), "%s went on a read that failed", agent.Name)
		}
	})
}

// TEST_SCENARIO: every gateway dials the release's own ext-authz Service, so a new Agent is given no Service of its own: one fewer object per Agent, and one that would have needed this sweep to retire it.
func TestANewAgentGetsNoPerAgentExtAuthzService(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)

	require.NoError(t, r.Reconcile(context.Background(), agent))

	assert.True(t, perAgentServiceRetired(t, r, "my-agent"), "a new Agent was given a per-agent ext-authz Service")
}

// TEST_SCENARIO: a label says what the controller that set a pod's template rendered, not what the pod mounted, so after a rollback and a roll forward an owner gateway pod can carry it while its files Secret still holds the per-agent clusters of the older release. The sweep therefore retires nothing until this controller has run long enough for its owner rollout sweep and the kubelet's sync to have rewritten that Secret, and it retires once it has.
func TestReleaseNsSweepWaitsOutTheControllersStart(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, _ *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}

		r.clock = func() time.Time { return r.startedAt.Add(extAuthzRetireHold - time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, agents[0].Name), "a Service was retired before this controller could have rewritten its gateway")

		r.clock = func() time.Time { return r.startedAt.Add(extAuthzRetireHold) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.True(t, perAgentServiceRetired(t, r, agents[0].Name), "a Service nothing dials outlived the hold")
		assert.True(t, perAgentServiceRetired(t, r, agents[1].Name), "a Service nothing dials outlived the hold")
	})
}
