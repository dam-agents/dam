package reconciler

import (
	"context"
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
// TEST_OVERVIEW: its two AuthorizationPolicies cannot be owned across namespaces, so a delete
// TEST_OVERVIEW: that gave up, or an anchor removed out of band, leaves them behind. The sweep
// TEST_OVERVIEW: removes them only when the Agent's row is gone, only after the same grace a
// TEST_OVERVIEW: machine and an anchor get, and never for an Agent that is still there.

// TEST_SCENARIO: A live Agent's release-namespace objects are left alone, and the
// TEST_SCENARIO: ones whose Agent is gone survive until the grace has run out.
func TestReleaseNsSweepRemovesOnlyOrphansAfterTheGrace(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	r, client := setupReconciler(t, agent)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)

	ctx := context.Background()
	_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Create(ctx, &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      r.config.ExtAuthzServiceName("my-agent"),
			Namespace: r.config.ReleaseNamespace,
			Labels:    map[string]string{LabelAgent: "my-agent"},
		},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Create(ctx, &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      r.config.ExtAuthzServiceName("gone-agent"),
			Namespace: r.config.ReleaseNamespace,
			Labels:    map[string]string{LabelAgent: "gone-agent"},
		},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	now := time.Now()
	r.clock = func() time.Time { return now }
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "a live Agent's ext-authz Service was removed")
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName("gone-agent"), metav1.GetOptions{})
	require.NoError(t, err, "an orphan was removed before its grace ran out")

	now = now.Add(orphanGrace + time.Minute)
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "a live Agent's ext-authz Service was removed")
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName("gone-agent"), metav1.GetOptions{})
	assert.True(t, apierrors.IsNotFound(err), "an orphan outlived its grace")
}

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
	require.NoError(t, r.dynamic.Resource(AgentsGVR).Namespace(r.config.Namespace).Delete(ctx, orphan.Name, metav1.DeleteOptions{}))
	now := time.Now()
	r.clock = func() time.Time { return now }
	lists, gets = backend.readCounts()
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	afterLists, afterGets = backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 1, afterGets-gets, "the sweep read more than the one suspect live")
	_, err := client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(orphan.Name), metav1.GetOptions{})
	require.NoError(t, err, "an orphan was removed before its grace ran out")

	now = now.Add(orphanGrace + time.Minute)
	lists, gets = backend.readCounts()
	require.NoError(t, r.ReconcileOrphanReleaseNsResources(ctx))
	afterLists, afterGets = backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 1, afterGets-gets, "the sweep read more than the one suspect live")
	_, err = client.CoreV1().Services(r.config.ReleaseNamespace).Get(ctx, r.config.ExtAuthzServiceName(orphan.Name), metav1.GetOptions{})
	assert.True(t, apierrors.IsNotFound(err), "an orphan outlived its grace")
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
