package reconciler

import (
	"context"
	stderrors "errors"
	"fmt"
	"strings"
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
	annotations map[string]string
}

func createGatewayPodShape(t *testing.T, client *fake.Clientset, name string, shape gatewayPodShape) {
	t.Helper()
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "test-agents", Labels: shape.labels, Annotations: shape.annotations, CreationTimestamp: metav1.NewTime(shape.created)},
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
		"shared":      {pod: gatewayPodShape{labels: sharedExtAuthzPodLabels("agent-1"), created: bootstrapBase.Add(2 * time.Hour)}, holdsBack: false},
	} {
		t.Run(name, func(t *testing.T) {
			agents := anchorPassAgents(2)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range agents {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				cm := bootstrapConfigMap(t, r, "agent-1", false, bootstrapBase)
				cm.Namespace = "test-agents"
				_, err := client.CoreV1().ConfigMaps("test-agents").Create(ctx, cm, metav1.CreateOptions{})
				require.NoError(t, err)
				want.pod.annotations = map[string]string{annGatewayBootstrapRev: bootstrapRev(cm)}
				createGatewayPodShape(t, client, "agent-1-gateway-0", want.pod)

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-1"), "the Service of agent-1 was judged on the label alone")
				assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a Service no gateway pod holds back outlived the pass")
			})
		})
	}
}

// TEST_SCENARIO: an owner gateway renders every machine of its owner, so a pod of it without the shared label holds back the Services of every Agent of that owner, and only those: another owner's Agent is judged on its own gateway pods, and an Agent whose owner cannot be read waits with them. A proven files Secret does not lift that hold, since the pod that runs the old template still dials the per-agent host.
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
		ownerFilesSecret(t, r, "owner-1", ownerClusterFile("platform-extauthz.default.svc.cluster.local"))
		start := r.startedAt.Add(extAuthzRetireHold + time.Minute)
		r.clock = func() time.Time { return start }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-0"), "the owner's files are not proven yet")

		r.clock = func() time.Time { return start.Add(extAuthzOwnerFilesSyncWait + time.Minute) }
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

// UNIT_BOUNDARY_DESCRIPTION: an owner gateway's cluster file as this release writes it, with the one address in it.
func ownerClusterFile(host string) []byte {
	return []byte(`{"version_info":"o7","type_url":"type.googleapis.com/envoy.config.cluster.v3.Cluster","resources":[` +
		`{"name":"ext_authz_cluster_agent-0","load_assignment":{"cluster_name":"ext_authz_cluster_agent-0","endpoints":[` +
		`{"lb_endpoints":[{"endpoint":{"address":{"socket_address":{"address":"` + host + `","port_value":4002}}}}]}]}}]}`)
}

func ownerFilesSecret(t *testing.T, r *AgentReconciler, owner string, cds []byte) *corev1.Secret {
	t.Helper()
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      ownerGatewayName(r.config.ReleaseName, owner),
			Namespace: r.config.Namespace,
			Labels:    ownerGatewayPodLabels(owner),
		},
		Data: map[string][]byte{ownerGatewayCDSKey: cds},
	}
	created, err := r.client.CoreV1().Secrets(r.config.Namespace).Create(context.Background(), secret, metav1.CreateOptions{})
	require.NoError(t, err)
	return created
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

// TEST_SCENARIO: an owner gateway's pod list says nothing about a ReplicaSet an older template left behind: one that still has a replica creates a pod that may dial the per-agent host, and holds back every Service of its owner; one scaled to zero creates nothing and holds nothing back.
func TestReleaseNsSweepHoldsBackAnOwnerGatewaysOldReplicaSet(t *testing.T) {
	for name, want := range map[string]struct {
		rs        *appsv1.ReplicaSet
		holdsBack bool
	}{
		"one replica":    {rs: ownerGatewayReplicaSet("owner-1", 1, 1), holdsBack: true},
		"scaled to zero": {rs: ownerGatewayReplicaSet("owner-1", 0, 0)},
		"status only":    {rs: ownerGatewayReplicaSet("owner-1", 0, 1), holdsBack: true},
		"another owner":  {rs: ownerGatewayReplicaSet("owner-2", 1, 1)},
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

				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-0"), "the ReplicaSet's owner was judged wrongly")
				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-1"), "the ReplicaSet's owner was judged wrongly")
			})
		})
	}
}

// TEST_SCENARIO: an owner gateway Deployment whose template lacks the shared label is one no release has rewritten, such as a refused owner's, which mounts the files it has for as long as it lives: every Service of its owner waits for it.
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

// TEST_SCENARIO: a labelled owner gateway pod reads its files again, so the label is no proof of what the owner's cluster file dials: a file an older controller left naming a per-agent host holds its Agents back, and so does one the sweep cannot parse, which proves nothing either.
func TestReleaseNsSweepHoldsBackAnOwnerWhoseFilesStillDialThePerAgentHost(t *testing.T) {
	for name, cds := range map[string][]byte{
		"per-agent host":  ownerClusterFile("platform-extauthz-agent-0.default.svc.cluster.local"),
		"unparseable":     []byte("not a discovery response"),
		"no cluster file": nil,
	} {
		t.Run(name, func(t *testing.T) {
			agents := anchorPassAgents(2)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, _ *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range agents {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				ownerFilesSecret(t, r, "owner-1", cds)
				start := r.startedAt.Add(extAuthzRetireHold + time.Minute)
				r.clock = func() time.Time { return start }
				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				r.clock = func() time.Time { return start.Add(extAuthzOwnerFilesSyncWait + time.Minute) }
				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				for _, agent := range agents {
					assert.False(t, perAgentServiceRetired(t, r, agent.Name), "an owner whose cluster file does not prove the shared host was retired")
				}
			})
		})
	}
}

// TEST_SCENARIO: an owner gateway's cluster file that dials the shared Service is what the pods read within the kubelet's sync, so the sweep waits one sync interval after first seeing it before its Agents' Services go, and the kubelet asks no Agent for anything meanwhile.
func TestReleaseNsSweepWaitsForAnOwnerCleanFilesToReachItsPods(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, _ *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		secret := ownerFilesSecret(t, r, "owner-1", ownerClusterFile("platform-extauthz.default.svc.cluster.local"))
		start := r.startedAt.Add(extAuthzRetireHold + time.Minute)
		r.clock = func() time.Time { return start }

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-0"), "a clean file was trusted on the pass that first saw it")

		r.clock = func() time.Time { return start.Add(extAuthzOwnerFilesSyncWait - time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-0"), "a clean file was trusted before the kubelet could have synced it")

		r.clock = func() time.Time { return start.Add(extAuthzOwnerFilesSyncWait + time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a clean file held its owner's Services back past a sync")
		assert.True(t, perAgentServiceRetired(t, r, "agent-1"), "a clean file held its owner's Services back past a sync")
		_, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, secret.Name, metav1.GetOptions{})
		require.NoError(t, err, "the sweep removed the owner's files")
	})
}

// TEST_SCENARIO: the owner's cluster file cannot be read, so nothing proves what its gateway dials: the pass retires nothing and reports the failure, which the next pass answers with a fresh read.
func TestReleaseNsSweepRetiresNothingWhenAnOwnerFilesCannotBeRead(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		secret := ownerFilesSecret(t, r, "owner-1", ownerClusterFile("platform-extauthz.default.svc.cluster.local"))
		client.PrependReactor("get", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			if action.(k8stesting.GetAction).GetName() != secret.Name {
				return false, nil, nil
			}
			return true, nil, stderrors.New("the API server is not answering")
		})

		require.Error(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range agents {
			assert.False(t, perAgentServiceRetired(t, r, agent.Name), "%s went on a read that failed", agent.Name)
		}
	})
}

// TEST_SCENARIO: an owner gateway's cluster file can go back to dialling a per-agent host — a rollback leaves the file that way — so a clean sighting from before it must not count when it comes back clean: the wait starts again, or the pods would be assumed to have read a file they have not.
func TestReleaseNsSweepWaitsAgainForAnOwnerFilesThatCameBackClean(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, _ *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		secret := ownerFilesSecret(t, r, "owner-1", ownerClusterFile("platform-extauthz.default.svc.cluster.local"))
		start := r.startedAt.Add(extAuthzRetireHold + time.Minute)
		r.clock = func() time.Time { return start }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		secret.Data[ownerGatewayCDSKey] = ownerClusterFile("platform-extauthz-agent-0.default.svc.cluster.local")
		_, err := r.client.CoreV1().Secrets(r.config.Namespace).Update(ctx, secret, metav1.UpdateOptions{})
		require.NoError(t, err)
		r.clock = func() time.Time { return start.Add(extAuthzOwnerFilesSyncWait + time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-0"), "a file that came back dialling the per-agent host was not held back")

		secret.Data[ownerGatewayCDSKey] = ownerClusterFile("platform-extauthz.default.svc.cluster.local")
		_, err = r.client.CoreV1().Secrets(r.config.Namespace).Update(ctx, secret, metav1.UpdateOptions{})
		require.NoError(t, err)
		r.clock = func() time.Time { return start.Add(extAuthzOwnerFilesSyncWait + 2*time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-0"), "a sighting from before the file went dirty was spent on its clean copy again")

		r.clock = func() time.Time { return start.Add(2*extAuthzOwnerFilesSyncWait + 2*time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a clean file held its owner's Services back past a sync")
	})
}

// UNIT_BOUNDARY_DESCRIPTION: an owner gateway pod as this release's template makes it: labelled, so only the files it mounts can still dial a
// UNIT_BOUNDARY_DESCRIPTION: per-agent host.
func sharedOwnerGatewayPodLabels(owner string) map[string]string {
	labels := ownerGatewayPodLabels(owner)
	labels[labelExtAuthzShared] = "shared"
	return labels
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

// TEST_SCENARIO: a labelled owner gateway pod whose files are gone still reads the files it mounted, so an owner with a pod but no files Secret is
// TEST_SCENARIO: not proven and holds its Agents back; an owner with neither has no gateway to dial anything, and its Agents' Services go.
func TestReleaseNsSweepHoldsBackAnOwnerGatewayWhoseFilesAreGone(t *testing.T) {
	for name, want := range map[string]struct {
		pod       bool
		holdsBack bool
	}{
		"pod and no files": {pod: true, holdsBack: true},
		"neither":          {},
	} {
		t.Run(name, func(t *testing.T) {
			agents := anchorPassAgents(2)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range agents {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				if want.pod {
					createGatewayPodShape(t, client, "platform-gateway-owner-1", gatewayPodShape{labels: sharedOwnerGatewayPodLabels("owner-1")})
				}

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				for _, agent := range agents {
					assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, agent.Name), "the owner's Agents were judged wrongly")
				}
			})
		})
	}
}

// TEST_SCENARIO: an Agent the fleet read cannot place may belong to any owner, so it waits while any owner's files are unproven, dirty or too
// TEST_SCENARIO: freshly clean, and goes once every one of them is proven. The owner in play serves no Agent of its own here, so only the files it
// TEST_SCENARIO: holds bring it into the pass at all.
func TestReleaseNsSweepHoldsBackAnAgentItCannotPlaceUntilEveryOwnerIsProven(t *testing.T) {
	unplaced := anchorPassAgents(1)[0]
	unplaced.Name, unplaced.UID = "agent-unplaced", "uid-agent-unplaced"
	unplaced.Labels = nil
	agents := append(anchorPassAgents(1), unplaced)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		createGatewayPodShape(t, client, "platform-gateway-owner-2", gatewayPodShape{labels: sharedOwnerGatewayPodLabels("owner-2")})
		files := ownerFilesSecret(t, r, "owner-2", ownerClusterFile("platform-extauthz-agent-9.default.svc.cluster.local"))
		start := r.startedAt.Add(extAuthzRetireHold + time.Minute)
		r.clock = func() time.Time { return start }

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-unplaced"), "an Agent with no owner went while an owner's files were dirty")
		assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "an Agent whose owner has no gateway at all was held back")

		files.Data[ownerGatewayCDSKey] = ownerClusterFile("platform-extauthz.default.svc.cluster.local")
		_, err := r.client.CoreV1().Secrets(r.config.Namespace).Update(ctx, files, metav1.UpdateOptions{})
		require.NoError(t, err)
		r.clock = func() time.Time { return start.Add(time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.False(t, perAgentServiceRetired(t, r, "agent-unplaced"), "an owner's files were trusted as soon as they were seen clean")

		r.clock = func() time.Time { return start.Add(extAuthzOwnerFilesSyncWait + 2*time.Minute) }
		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
		assert.True(t, perAgentServiceRetired(t, r, "agent-unplaced"), "an Agent with no owner outlived every owner being proven")
	})
}

// UNIT_BOUNDARY_DESCRIPTION: the time every bootstrap fixture is measured from.
var bootstrapBase = time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)

// UNIT_BOUNDARY_DESCRIPTION: an Agent's envoy bootstrap ConfigMap as the API server keeps it: the bytes this release renders, or the legacy ones a rollback
// UNIT_BOUNDARY_DESCRIPTION: writes (the same bytes with the ext-authz cluster on the Agent's own host), and when a manager last wrote it. A zero write means no
// UNIT_BOUNDARY_DESCRIPTION: manager recorded a time.
func bootstrapConfigMap(t *testing.T, r *AgentReconciler, agent string, legacy bool, written time.Time) *corev1.ConfigMap {
	t.Helper()
	cm, err := BuildEnvoyBootstrapConfigMap(agent, "", r.config, metav1.OwnerReference{}, nil, nil, gatewayChoices{})
	require.NoError(t, err)
	if legacy {
		cm.Data["envoy.yaml"] = strings.ReplaceAll(cm.Data["envoy.yaml"], r.config.ExtAuthzHost(), r.config.ExtAuthzHostFor(agent))
	}
	require.Contains(t, cm.Data["envoy.yaml"], r.config.ExtAuthzHostFor(agent), "the authority names the per-agent host in either shape")
	cm.CreationTimestamp = metav1.NewTime(written)
	if !written.IsZero() {
		cm.ManagedFields = []metav1.ManagedFieldsEntry{{Manager: "platform-controller", Operation: metav1.ManagedFieldsOperationApply, Time: &metav1.Time{Time: written}}}
	}
	return cm
}

// TEST_SCENARIO: a labelled own gateway pod is no proof of what it dials: Envoy reads its bootstrap once, at start, and a rollback writes legacy bytes that
// TEST_SCENARIO: a still-labelled StatefulSet's new pod then starts on. A pod counts only when its ConfigMap dials the shared host, hashes to the digest the pod's
// TEST_SCENARIO: template carries, and was last written in an earlier second than the pod's creation; no ConfigMap, no recorded write time, the legacy bytes, a
// TEST_SCENARIO: digest that names other bytes, or the same second each hold the Agent's Service back.
func TestReleaseNsSweepHoldsBackALabelledGatewayPodUnlessItsBootstrapProvesIt(t *testing.T) {
	for name, want := range map[string]struct {
		build      func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap
		podCreated time.Time
		podRev     func(cm *corev1.ConfigMap) string
		holdsBack  bool
	}{
		"shared bytes, matching digest, strictly newer pod": {
			build: func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap {
				return bootstrapConfigMap(t, r, "agent-1", false, bootstrapBase)
			},
			podCreated: bootstrapBase.Add(time.Second),
		},
		"legacy bytes written before a newer labelled pod": {
			build: func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap {
				return bootstrapConfigMap(t, r, "agent-1", true, bootstrapBase)
			},
			podCreated: bootstrapBase.Add(time.Minute),
			holdsBack:  true,
		},
		"shared bytes but the pod digest names other bytes": {
			build: func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap {
				return bootstrapConfigMap(t, r, "agent-1", false, bootstrapBase)
			},
			podCreated: bootstrapBase.Add(time.Minute),
			podRev:     func(*corev1.ConfigMap) string { return "0123456789abcdef" },
			holdsBack:  true,
		},
		"shared bytes but the pod carries no digest": {
			build: func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap {
				return bootstrapConfigMap(t, r, "agent-1", false, bootstrapBase)
			},
			podCreated: bootstrapBase.Add(time.Minute),
			podRev:     func(*corev1.ConfigMap) string { return "" },
			holdsBack:  true,
		},
		"pod in the same second as the write": {
			build: func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap {
				return bootstrapConfigMap(t, r, "agent-1", false, bootstrapBase)
			},
			podCreated: bootstrapBase.Add(500 * time.Millisecond),
			holdsBack:  true,
		},
		"pod older than the write": {
			build: func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap {
				return bootstrapConfigMap(t, r, "agent-1", false, bootstrapBase.Add(time.Hour))
			},
			podCreated: bootstrapBase,
			holdsBack:  true,
		},
		"no managed write time": {
			build: func(t *testing.T, r *AgentReconciler) *corev1.ConfigMap {
				return bootstrapConfigMap(t, r, "agent-1", false, time.Time{})
			},
			podCreated: bootstrapBase.Add(time.Hour),
			holdsBack:  true,
		},
		"no bootstrap": {
			build:      func(*testing.T, *AgentReconciler) *corev1.ConfigMap { return nil },
			podCreated: bootstrapBase,
			holdsBack:  true,
		},
	} {
		t.Run(name, func(t *testing.T) {
			agents := anchorPassAgents(2)
			sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
				ctx := context.Background()
				for _, agent := range agents {
					legacyExtAuthzService(t, r, agent.Name, "")
				}
				podRev := ""
				if cm := want.build(t, r); cm != nil {
					cm.Namespace = "test-agents"
					_, err := client.CoreV1().ConfigMaps("test-agents").Create(ctx, cm, metav1.CreateOptions{})
					require.NoError(t, err)
					podRev = bootstrapRev(cm)
					if want.podRev != nil {
						podRev = want.podRev(cm)
					}
				}
				labels := sharedExtAuthzPodLabels("agent-1")
				createGatewayPodShape(t, client, "agent-1-gateway-0", gatewayPodShape{
					labels: labels, created: want.podCreated, annotations: map[string]string{annGatewayBootstrapRev: podRev},
				})

				require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

				assert.Equal(t, !want.holdsBack, perAgentServiceRetired(t, r, "agent-1"), "a labelled pod was judged wrongly against its bootstrap")
				assert.True(t, perAgentServiceRetired(t, r, "agent-0"), "a Service no gateway holds back outlived the pass")
			})
		})
	}
}

// TEST_SCENARIO: a ConfigMap rewritten between the listing of its write time and the read of its bytes is not the one the pod was judged against, so
// TEST_SCENARIO: the Agent waits for the next pass.
func TestReleaseNsSweepHoldsBackAPodWhoseBootstrapChangedMidPass(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, client *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		cm := bootstrapConfigMap(t, r, "agent-1", false, bootstrapBase)
		cm.Namespace = "test-agents"
		_, err := client.CoreV1().ConfigMaps("test-agents").Create(ctx, cm, metav1.CreateOptions{})
		require.NoError(t, err)
		createGatewayPodShape(t, client, "agent-1-gateway-0", gatewayPodShape{
			labels: sharedExtAuthzPodLabels("agent-1"), created: bootstrapBase.Add(time.Minute),
			annotations: map[string]string{annGatewayBootstrapRev: bootstrapRev(cm)},
		})
		client.PrependReactor("get", "configmaps", func(k8stesting.Action) (bool, runtime.Object, error) {
			newer := cm.DeepCopy()
			newer.ManagedFields[0].Time = &metav1.Time{Time: bootstrapBase.Add(30 * time.Second)}
			return true, newer, nil
		})

		require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))

		assert.False(t, perAgentServiceRetired(t, r, "agent-1"), "a bootstrap rewritten mid-pass was trusted")
	})
}

// TEST_SCENARIO: the bootstraps cannot be read, so nothing proves which bytes a labelled gateway pod started on: the pass retires nothing and reports the
// TEST_SCENARIO: failure, which the next pass answers with a fresh read.
func TestReleaseNsSweepRetiresNothingWhenTheBootstrapsCannotBeRead(t *testing.T) {
	agents := anchorPassAgents(2)
	sweepOnBothStores(t, agents, func(t *testing.T, r *AgentReconciler, _ *fake.Clientset) {
		ctx := context.Background()
		for _, agent := range agents {
			legacyExtAuthzService(t, r, agent.Name, "")
		}
		r.meta.(*metadatafake.FakeMetadataClient).PrependReactor("list", "configmaps", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, stderrors.New("the API server is not answering")
		})

		require.Error(t, r.ReconcileOrphanReleaseNsResources(ctx))

		for _, agent := range agents {
			assert.False(t, perAgentServiceRetired(t, r, agent.Name), "%s went on a read that failed", agent.Name)
		}
	})
}
