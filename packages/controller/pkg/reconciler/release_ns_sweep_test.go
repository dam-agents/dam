package reconciler

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// TEST_OVERVIEW: The release-namespace sweep. An Agent's ext-authz Service and
// TEST_OVERVIEW: its AuthorizationPolicies cannot be owned across namespaces, so a delete
// TEST_OVERVIEW: that gave up, or an anchor removed out of band, leaves them behind. The sweep
// TEST_OVERVIEW: removes them only when the Agent's row is gone, only after the same grace a
// TEST_OVERVIEW: machine and an anchor get, and never for an Agent that is still there.
// TEST_OVERVIEW: The ext-authz policy belongs to no live Agent any more, so a pass removes one
// TEST_OVERVIEW: it finds at once, whether its Agent lives or not.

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
				_, err := r.dynamic.Resource(authzPolicyGVR).Namespace(r.config.ReleaseNamespace).Create(ctx, p, metav1.CreateOptions{})
				require.NoError(t, err)
			}

			require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
			_, err := r.dynamic.Resource(authzPolicyGVR).Namespace(r.config.ReleaseNamespace).Get(ctx, retired.GetName(), metav1.GetOptions{})
			assert.True(t, apierrors.IsNotFound(err), "a retired ext-authz policy outlived the pass")
			for _, p := range kept {
				_, err = r.dynamic.Resource(authzPolicyGVR).Namespace(r.config.ReleaseNamespace).Get(ctx, p.GetName(), metav1.GetOptions{})
				assert.NoError(t, err, "%s went", p.GetName())
			}
		})
	}
}
