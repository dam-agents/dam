package reconciler

import (
	"context"
	stderrors "errors"
	"fmt"
	"maps"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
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
// TEST_OVERVIEW: own Agent's Service, or every candidate's for an owner gateway pod. The legacy bootstrap
// TEST_OVERVIEW: ConfigMap of an Agent goes under the same hold.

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

// UNIT_BOUNDARY_DESCRIPTION: a per-agent ext-authz Service exactly as the old builder wrote it, labels and all, copied from
// UNIT_BOUNDARY_DESCRIPTION: `git show df75b75d0b:packages/controller/pkg/reconciler/extauthz_service.go`: a sweep keyed on any
// UNIT_BOUNDARY_DESCRIPTION: other label would pass a test that made its own Service up.
func legacyExtAuthzService(t *testing.T, r *AgentReconciler, agent, name string) {
	t.Helper()
	if name == "" {
		name = r.config.ExtAuthzServiceName(agent)
	}
	_, err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Create(context.Background(), &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: r.config.ReleaseNamespace,
			Labels: map[string]string{
				LabelAgent:                     agent,
				"app.kubernetes.io/component":  "apiserver",
				"app.kubernetes.io/managed-by": "platform-controller",
			},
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
	created     time.Time
	terminating bool
}

func createGatewayPodShape(t *testing.T, client *fake.Clientset, name string, shape gatewayPodShape) {
	t.Helper()
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "test-agents", Labels: shape.labels, CreationTimestamp: metav1.NewTime(shape.created)},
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
			Labels: map[string]string{
				LabelAgent:                     agents[0].Name,
				"app.kubernetes.io/component":  "apiserver",
				"app.kubernetes.io/managed-by": "platform-controller",
			},
		}}
		unmanaged := &corev1.Service{ObjectMeta: metav1.ObjectMeta{
			Name:      r.config.ExtAuthzServiceName(agents[2].Name),
			Namespace: r.config.ReleaseNamespace,
			Labels:    map[string]string{LabelAgent: agents[2].Name, "app.kubernetes.io/component": "apiserver"},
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

// TEST_SCENARIO: an Agent recreated under another owner can still be served by its old owner's gateway, so an owner gateway pod without the shared label holds back every candidate of the pass, whichever owner the Agent is labelled for and whether it has an owner at all, legacy bootstrap ConfigMaps included. Own-gateway holds stay per Agent, and with that pod gone every candidate retires.
func TestReleaseNsSweepHoldsBackEveryAgentForAnOwnerGatewayPod(t *testing.T) {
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
		legacyBootstrapConfigMap(t, client, "agent-only-bootstrap")
		createGatewayPodShape(t, client, "platform-gateway-owner-1-0", gatewayPodShape{labels: ownerGatewayPodLabels("owner-1"), phase: corev1.PodRunning})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range []string{"agent-0", "agent-1", "agent-2", "agent-unknown-owner"} {
			assert.False(t, perAgentServiceRetired(t, r, agent), "an unlabelled owner gateway pod did not hold back %s", agent)
		}
		assert.True(t, legacyBootstrapExists(t, client, "agent-only-bootstrap"), "an unlabelled owner gateway pod did not hold back a legacy bootstrap")

		require.NoError(t, client.CoreV1().Pods("test-agents").Delete(ctx, "platform-gateway-owner-1-0", metav1.DeleteOptions{}))
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range []string{"agent-0", "agent-1", "agent-2", "agent-unknown-owner"} {
			assert.True(t, perAgentServiceRetired(t, r, agent), "%s stayed after no owner gateway pod was left", agent)
		}
		assert.False(t, legacyBootstrapExists(t, client, "agent-only-bootstrap"))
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

// TEST_SCENARIO: a previous leader's last writes can land after this process starts, so the sweep retires nothing, Services and legacy bootstrap ConfigMaps alike, until this controller has run for the hold, and retires once it has.
func TestReleaseNsSweepWaitsOutTheControllersStart(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		legacyBootstrapConfigMap(t, client, agents[0].Name)

		r.clock = func() time.Time { return r.startedAt.Add(extAuthzRetireHold - time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, agents[0].Name), "a Service was retired before the start hold ran out")
		assert.True(t, legacyBootstrapExists(t, client, agents[0].Name), "a legacy bootstrap was retired before the start hold ran out")

		r.clock = func() time.Time { return r.startedAt.Add(extAuthzRetireHold) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.True(t, perAgentServiceRetired(t, r, agents[0].Name), "a Service nothing dials outlived the hold")
		assert.True(t, perAgentServiceRetired(t, r, agents[1].Name), "a Service nothing dials outlived the hold")
		assert.False(t, legacyBootstrapExists(t, client, agents[0].Name), "a legacy bootstrap nothing mounts outlived the hold")
	})
}

func ownGatewayStatefulSet(agent string) *appsv1.StatefulSet {
	labels := map[string]string{LabelAgent: agent, LabelPair: agent, LabelRole: RoleGateway}
	return &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName(agent), Namespace: "test-agents", Labels: labels},
		Spec: appsv1.StatefulSetSpec{Template: corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{
			LabelAgent: agent, LabelPair: agent, LabelRole: RoleGateway, envoyOwnerLabel: "owner-1",
		}}}},
	}
}

func ownerGatewayReplicaSet(owner string, replicas int32, statusReplicas int32) *appsv1.ReplicaSet {
	labels := map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: owner}
	return &appsv1.ReplicaSet{
		ObjectMeta: metav1.ObjectMeta{Name: "platform-gateway-" + runnerSuffix(owner) + "-old", Namespace: "test-agents", Labels: labels},
		Spec: appsv1.ReplicaSetSpec{
			Replicas: &replicas,
			Template: corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels}},
		},
		Status: appsv1.ReplicaSetStatus{Replicas: statusReplicas},
	}
}

func ownerGatewayDeploymentOnPerAgentHost(owner string) *appsv1.Deployment {
	labels := map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: owner}
	return &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: ownerGatewayName("platform", owner), Namespace: "test-agents", Labels: labels},
		Spec: appsv1.DeploymentSpec{
			Template: corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels}},
		},
	}
}

// TEST_SCENARIO: a StatefulSet's pod template is what its next pod is made from, so a pod list is not proof enough: a template that lacks the shared label holds its Agent's Service back even while no pod of it runs.
func TestReleaseNsSweepHoldsBackTheServiceOfAGatewayStatefulSetThatStillHasIt(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		_, err := client.AppsV1().StatefulSets("test-agents").Create(ctx, ownGatewayStatefulSet("agent-1"), metav1.CreateOptions{})
		require.NoError(t, err)

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		assert.False(t, perAgentServiceRetired(t, r, "agent-1"), "the Service of an Agent whose gateway template lacks the label went")
		assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a Service no gateway holds back outlived the pass")
	})
}

// TEST_SCENARIO: an owner gateway's pod list says nothing about a ReplicaSet an older template left behind: one that still has a replica creates a pod that may dial the per-agent host, and holds back every candidate; one scaled to zero holds nothing back once its controller has observed that, since until then a pod creation from before the scale-down may still be in admission.
func TestReleaseNsSweepHoldsBackAnOwnerGatewaysOldReplicaSet(t *testing.T) {
	zeroAt := func(generation, observed int64) *appsv1.ReplicaSet {
		rs := ownerGatewayReplicaSet("owner-1", 0, 0)
		rs.Generation, rs.Status.ObservedGeneration = generation, observed
		return rs
	}
	for name, want := range map[string]struct {
		rs        *appsv1.ReplicaSet
		holdsBack bool
	}{
		"one replica":                      {rs: ownerGatewayReplicaSet("owner-1", 1, 1), holdsBack: true},
		"scaled to zero":                   {rs: ownerGatewayReplicaSet("owner-1", 0, 0)},
		"status only":                      {rs: ownerGatewayReplicaSet("owner-1", 0, 1), holdsBack: true},
		"another owner holds every Agent":  {rs: ownerGatewayReplicaSet("owner-2", 1, 1), holdsBack: true},
		"zero replicas, generation unseen": {rs: zeroAt(2, 1), holdsBack: true},
		"zero replicas, generation seen":   {rs: zeroAt(2, 2)},
	} {
		t.Run(name, func(t *testing.T) {
			agents := anchorPassAgents(2)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range agents {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				_, err := client.AppsV1().ReplicaSets("test-agents").Create(ctx, want.rs, metav1.CreateOptions{})
				require.NoError(t, err)

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-0"), "the ReplicaSet was judged wrongly")
				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-1"), "the ReplicaSet was judged wrongly")
			})
		})
	}
}

// TEST_SCENARIO: an owner gateway Deployment whose template lacks the shared label is one no release has rewritten, such as a refused owner's, which mounts the files it has for as long as it lives: every candidate waits for it.
func TestReleaseNsSweepHoldsBackAnOwnerGatewaysOldDeployment(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		_, err := client.AppsV1().Deployments("test-agents").Create(ctx, ownerGatewayDeploymentOnPerAgentHost("owner-1"), metav1.CreateOptions{})
		require.NoError(t, err)

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range agents {
			assert.False(t, perAgentServiceRetired(t, r, agent.Name), "an owner gateway template without the label was not held back")
		}
	})
}

// TEST_SCENARIO: the pass reads the producers of gateway pods before the pods themselves, so a pod an old template starts while the pass runs is
// TEST_SCENARIO: caught either way round: its workload was read first, and it is in the pod list read last. Here a StatefulSet an older controller
// TEST_SCENARIO: left creates its pod while the list of them is being answered.
func TestReleaseNsSweepSeesAPodItsWorkloadCreatedMidPass(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		created := false
		client.PrependReactor("list", "statefulsets", func(k8stesting.Action) (bool, runtime.Object, error) {
			if created {
				return false, nil, nil
			}
			created = true
			pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: GatewayName("agent-1") + "-0", Namespace: "test-agents", Labels: ownGatewayPodLabels("agent-1")}}
			require.NoError(t, client.Tracker().Create(podsGVR, pod, "test-agents"))
			return false, nil, nil
		})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		assert.False(t, perAgentServiceRetired(t, r, "agent-1"), "a pod started mid-pass was not seen")
		assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a Service no gateway holds back outlived the pass")
	})
}

// UNIT_BOUNDARY_DESCRIPTION: the bootstrap ConfigMap an earlier release mounted into an Agent's own gateway, as its builder wrote it, with the UID the API server gives it.
func legacyBootstrapConfigMap(t *testing.T, client *fake.Clientset, agent string) {
	t.Helper()
	_, err := client.CoreV1().ConfigMaps("test-agents").Create(context.Background(), &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{
		Name: legacyEnvoyBootstrapName(agent), Namespace: "test-agents", Labels: map[string]string{LabelAgent: agent}, UID: types.UID("cm-uid-" + agent),
	}}, metav1.CreateOptions{})
	require.NoError(t, err)
}

func legacyBootstrapExists(t *testing.T, client *fake.Clientset, agent string) bool {
	t.Helper()
	_, err := client.CoreV1().ConfigMaps("test-agents").Get(context.Background(), legacyEnvoyBootstrapName(agent), metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return false
	}
	require.NoError(t, err)
	return true
}

// TEST_SCENARIO: an Agent's legacy bootstrap ConfigMap goes under the hold its Service goes under: with its Service, and alone when the Service is already gone. The bootstrap the labelled gateway mounts, and a ConfigMap another name, stay, and the delete carries the UID the list showed.
func TestReleaseNsSweepRetiresLegacyBootstrapConfigMaps(t *testing.T) {
	agents := anchorPassAgents(3)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		legacyExtAuthzService(t, r, "agent-0", "")
		legacyBootstrapConfigMap(t, client, "agent-0")
		legacyBootstrapConfigMap(t, client, "agent-1")
		for _, name := range []string{EnvoyBootstrapName("agent-1"), "agent-1-envoy-bootstrap-copy"} {
			_, err := client.CoreV1().ConfigMaps("test-agents").Create(ctx, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{
				Name: name, Namespace: "test-agents", Labels: map[string]string{LabelAgent: "agent-1"},
			}}, metav1.CreateOptions{})
			require.NoError(t, err)
		}
		var preconditions []*metav1.Preconditions
		client.PrependReactor("delete", "configmaps", func(action k8stesting.Action) (bool, runtime.Object, error) {
			preconditions = append(preconditions, action.(k8stesting.DeleteActionImpl).DeleteOptions.Preconditions)
			return false, nil, nil
		})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		assert.True(t, perAgentServiceRetired(t, r, "agent-0"))
		assert.False(t, legacyBootstrapExists(t, client, "agent-0"), "the legacy bootstrap outlived its Agent's Service")
		assert.False(t, legacyBootstrapExists(t, client, "agent-1"), "a legacy bootstrap with no Service to retire was left")
		for _, name := range []string{EnvoyBootstrapName("agent-1"), "agent-1-envoy-bootstrap-copy"} {
			_, err := client.CoreV1().ConfigMaps("test-agents").Get(ctx, name, metav1.GetOptions{})
			assert.NoError(t, err, "%s is not a legacy bootstrap", name)
		}
		require.Len(t, preconditions, 2)
		for _, p := range preconditions {
			require.NotNil(t, p)
			require.NotNil(t, p.UID)
			assert.Contains(t, string(*p.UID), "cm-uid-agent-")
		}
	})
}

// TEST_SCENARIO: a gateway pod without the shared label, or an old workload that makes one, may still mount the legacy bootstrap, so it holds the ConfigMap back with the Service. A pod that carries the label mounts the new name and holds nothing.
func TestReleaseNsSweepHoldsBackALegacyBootstrapUnderTheServicesHold(t *testing.T) {
	for name, want := range map[string]struct {
		labels    map[string]string
		holdsBack bool
	}{
		"unlabelled pod": {labels: ownGatewayPodLabels("agent-1"), holdsBack: true},
		"labelled pod":   {labels: sharedExtAuthzPodLabels("agent-1")},
	} {
		t.Run(name, func(t *testing.T) {
			agents := anchorPassAgents(4)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				legacyExtAuthzService(t, r, "agent-1", "")
				for _, agent := range []string{"agent-0", "agent-1", "agent-2"} {
					legacyBootstrapConfigMap(t, client, agent)
				}
				createGatewayPodShape(t, client, "agent-1-gateway-0", gatewayPodShape{labels: want.labels})
				legacyBootstrapConfigMap(t, client, "agent-3")
				labels := maps.Clone(want.labels)
				labels[LabelAgent], labels[LabelPair] = "agent-3", "agent-3"
				createGatewayPodShape(t, client, "agent-3-gateway-0", gatewayPodShape{labels: labels})

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				assert.Equal(t, want.holdsBack, legacyBootstrapExists(t, client, "agent-3"), "a bootstrap with no Service was not held back with its pod")

				assert.Equal(t, want.holdsBack, legacyBootstrapExists(t, client, "agent-1"), "the held Agent's bootstrap was judged wrongly")
				assert.Equal(t, want.holdsBack, !perAgentServiceRetired(t, r, "agent-1"), "the Service and the bootstrap were not held together")
				assert.False(t, legacyBootstrapExists(t, client, "agent-0"), "a bootstrap no gateway holds back outlived the pass")
				assert.False(t, legacyBootstrapExists(t, client, "agent-2"), "a bootstrap no gateway holds back outlived the pass")
			})
		})
	}
}

// TEST_SCENARIO: a legacy bootstrap that is gone by the time it is deleted is done, not an error, and one whose list fails keeps every Service, since the pass cannot say what it would retire.
func TestReleaseNsSweepLegacyBootstrapReadsAndDeletesFailSafely(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		legacyBootstrapConfigMap(t, client, "agent-0")
		client.PrependReactor("delete", "configmaps", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewNotFound(corev1.Resource("configmaps"), "agent-0-envoy-bootstrap")
		})
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx), "a bootstrap deleted by someone else was an error")

		legacyExtAuthzService(t, r, "agent-0", "")
		r.meta.(*metadatafake.FakeMetadataClient).PrependReactor("list", "configmaps", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, stderrors.New("the API server is not answering")
		})
		require.Error(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-0"), "a Service went on a read that failed")
	})
}

// TEST_SCENARIO: an owner gateway pod with the shared label mounts only the new files Secret, so it holds back no Agent, whatever it is doing.
func TestReleaseNsSweepIgnoresALabelledOwnerGatewayPod(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		labels := ownerGatewayPodLabels("owner-1")
		labels[labelExtAuthzShared] = "shared"
		createGatewayPodShape(t, client, "platform-gateway-owner-1-0", gatewayPodShape{labels: labels, phase: corev1.PodPending})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range agents {
			assert.True(t, perAgentServiceRetired(t, r, agent.Name), "a labelled owner gateway pod held back %s", agent.Name)
		}
	})
}

// TEST_SCENARIO: a labelled template is no proof while its controller has not observed the generation that wrote it: a pod creation from the previous generation's unlabelled template can still be in flight. An unobserved StatefulSet holds its Agent back and an unobserved owner Deployment holds every candidate back; once observed, they retire.
func TestReleaseNsSweepHoldsBackAWorkloadWhoseGenerationIsNotObserved(t *testing.T) {
	for name, want := range map[string]struct {
		observed  int64
		holdsBack bool
	}{
		"unobserved": {observed: 1, holdsBack: true},
		"observed":   {observed: 2},
	} {
		t.Run("statefulset "+name, func(t *testing.T) {
			agents := anchorPassAgents(2)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range agents {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				sts := ownGatewayStatefulSet("agent-1")
				sts.Spec.Template.Labels[labelExtAuthzShared] = "shared"
				sts.Generation, sts.Status.ObservedGeneration = 2, want.observed
				_, err := client.AppsV1().StatefulSets("test-agents").Create(ctx, sts, metav1.CreateOptions{})
				require.NoError(t, err)

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-1"), "a labelled StatefulSet was judged wrongly against its generation")
				assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a Service no gateway holds back outlived the pass")
			})
		})
		t.Run("deployment "+name, func(t *testing.T) {
			agents := anchorPassAgents(3)
			agents[2].Labels = map[string]string{envoyOwnerLabel: "owner-2"}
			unplaced := anchorPassAgents(1)[0]
			unplaced.Name, unplaced.UID, unplaced.Labels = "agent-unknown-owner", "uid-agent-unknown-owner", nil
			sweepOnBothStores(t, append(agents, unplaced), func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range append(agents, unplaced) {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				dep := ownerGatewayDeploymentOnPerAgentHost("owner-1")
				dep.Spec.Template.Labels = sharedOwnerGatewayLabels("owner-1")
				dep.Generation, dep.Status.ObservedGeneration = 2, want.observed
				_, err := client.AppsV1().Deployments("test-agents").Create(ctx, dep, metav1.CreateOptions{})
				require.NoError(t, err)

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-0"), "a labelled Deployment was judged wrongly against its generation")
				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-1"), "a labelled Deployment was judged wrongly against its generation")
				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-unknown-owner"), "an Agent with no known owner was judged wrongly against the Deployment's generation")
				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-2"), "another owner's Agent was judged wrongly against the Deployment's generation")
			})
		})
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the labels of an owner gateway template this release makes: the shared label on the ones the Deployment always had.
func sharedOwnerGatewayLabels(owner string) map[string]string {
	return map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: owner, labelExtAuthzShared: "shared"}
}

// TEST_SCENARIO: the legacy bootstrap ConfigMap is deleted with the UID and resource version the list showed, so one changed since is not the one judged: the API server refuses the delete, which skips it without an error, and the next pass judges the new one.
func TestReleaseNsSweepKeepsALegacyBootstrapChangedSinceTheList(t *testing.T) {
	agents := anchorPassAgents(1)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		legacyBootstrapConfigMap(t, client, "agent-0")
		changed := false
		client.PrependReactor("list", "statefulsets", func(k8stesting.Action) (bool, runtime.Object, error) {
			if !changed {
				changed = true
				current, err := client.Tracker().Get(configMapsGVR, "test-agents", legacyEnvoyBootstrapName("agent-0"))
				require.NoError(t, err)
				cm := current.(*corev1.ConfigMap).DeepCopy()
				cm.ResourceVersion = "changed"
				require.NoError(t, client.Tracker().Update(configMapsGVR, cm, "test-agents"))
			}
			return false, nil, nil
		})
		// UNIT_BOUNDARY_DESCRIPTION: the API server's side of a precondition, which the fake does not enforce.
		client.PrependReactor("delete", "configmaps", func(action k8stesting.Action) (bool, runtime.Object, error) {
			current, err := client.Tracker().Get(configMapsGVR, "test-agents", action.(k8stesting.DeleteActionImpl).Name)
			require.NoError(t, err)
			if version := action.(k8stesting.DeleteActionImpl).DeleteOptions.Preconditions.ResourceVersion; version == nil || *version != current.(*corev1.ConfigMap).ResourceVersion {
				return true, nil, apierrors.NewConflict(corev1.Resource("configmaps"), "agent-0-envoy-bootstrap", stderrors.New("resourceVersion changed"))
			}
			return false, nil, nil
		})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx), "a conflict on the ConfigMap delete was an error")
		assert.True(t, legacyBootstrapExists(t, client, "agent-0"), "a ConfigMap changed since the list was deleted")

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, legacyBootstrapExists(t, client, "agent-0"), "the next pass did not judge the changed ConfigMap again")
	})
}

// TEST_SCENARIO: an owner's workloads are read parent-first, so a ReplicaSet an older Deployment template makes while the Deployments are being read is in the ReplicaSet read that follows; read the other way round, the pass would see a clean Deployment and no ReplicaSet and retire under a pod that is about to start.
func TestReleaseNsSweepReadsDeploymentsBeforeTheirReplicaSets(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		dep := ownerGatewayDeploymentOnPerAgentHost("owner-1")
		dep.Spec.Template.Labels = sharedOwnerGatewayLabels("owner-1")
		_, err := client.AppsV1().Deployments("test-agents").Create(ctx, dep, metav1.CreateOptions{})
		require.NoError(t, err)
		created := false
		client.PrependReactor("list", "deployments", func(k8stesting.Action) (bool, runtime.Object, error) {
			if !created {
				created = true
				require.NoError(t, client.Tracker().Create(schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "replicasets"}, ownerGatewayReplicaSet("owner-1", 1, 1), "test-agents"))
			}
			return false, nil, nil
		})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range agents {
			assert.False(t, perAgentServiceRetired(t, r, agent.Name), "a ReplicaSet made mid-pass was not seen for %s", agent.Name)
		}
	})
}
