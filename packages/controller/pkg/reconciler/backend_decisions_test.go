package reconciler

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

// TEST_OVERVIEW: The reconciler above the Agent store. The custom resources and
// TEST_OVERVIEW: the rows are one seam, and these specs hold the behavior that must not depend
// TEST_OVERVIEW: on which side of it is in use: no decision while the store cannot answer, no
// TEST_OVERVIEW: hibernation before the stop, the pool never guessed from an unread budget, a
// TEST_OVERVIEW: reclaim stamped at the version it read, no spec write once the rows own the
// TEST_OVERVIEW: definition, and an anchor that owns the children and outlives every cleanup
// TEST_OVERVIEW: that failed.
type recordingBackend struct {
	AgentBackend
	mu        sync.Mutex
	status    map[string]apiv1.AgentStatus
	writes    int
	lists     int
	gets      int
	patches   []map[string]*string
	reclaims  []string
	healthy   error
	writable  bool
	budget    *unstructured.Unstructured
	budgetErr error
	gone      bool
	onGet     func(name string)
	// UNIT_BOUNDARY_DESCRIPTION: rewrites what List answers, so a test makes the fleet list disagree with the live read of one Agent.
	listOnly func([]unstructured.Unstructured) []unstructured.Unstructured
}

func newRecordingBackend(inner AgentBackend) *recordingBackend {
	return &recordingBackend{AgentBackend: inner, status: map[string]apiv1.AgentStatus{}}
}

func (b *recordingBackend) Healthy() error { return b.healthy }

func (b *recordingBackend) SpecWritable() bool { return b.writable }

func (b *recordingBackend) List(ctx context.Context, selector labels.Selector) ([]unstructured.Unstructured, error) {
	b.mu.Lock()
	b.lists++
	gone := b.gone
	b.mu.Unlock()
	if gone {
		return nil, nil
	}
	out, err := b.AgentBackend.List(ctx, selector)
	if err != nil || b.listOnly == nil {
		return out, err
	}
	return b.listOnly(out), nil
}

func (b *recordingBackend) Get(ctx context.Context, name string) (*unstructured.Unstructured, error) {
	if b.onGet != nil {
		b.onGet(name)
	}
	b.mu.Lock()
	b.gets++
	gone := b.gone
	b.mu.Unlock()
	if gone {
		return nil, apierrors.NewNotFound(AgentsGVR.GroupResource(), name)
	}
	return b.AgentBackend.Get(ctx, name)
}

func (b *recordingBackend) UpdateStatus(_ context.Context, name string, mutate func(*apiv1.AgentStatus)) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.writes++
	current := b.status[name]
	mutate(&current)
	b.status[name] = current
	return nil
}

func (b *recordingBackend) PatchAgent(_ context.Context, _ string, ann map[string]*string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.patches = append(b.patches, ann)
	return nil
}

func (b *recordingBackend) StampReclaim(_ context.Context, _, _, revision string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.reclaims = append(b.reclaims, revision)
	return nil
}

func (b *recordingBackend) GetBudget(_ context.Context, owner string) (*unstructured.Unstructured, error) {
	if b.budgetErr != nil {
		return nil, b.budgetErr
	}
	if b.budget == nil {
		return nil, apierrors.NewNotFound(UserBudgetsGVR.GroupResource(), "budget-"+owner)
	}
	return b.budget, nil
}

func (b *recordingBackend) written(name string) apiv1.AgentStatus {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.status[name]
}

func (b *recordingBackend) writeCount() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.writes
}

// UNIT_BOUNDARY_DESCRIPTION: the reads a sweep made of the store: one list is the fleet, and a live read is one Agent.
func (b *recordingBackend) readCounts() (lists, gets int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.lists, b.gets
}

func timeAgo(d time.Duration) string {
	return time.Now().UTC().Add(-d).Format(time.RFC3339Nano)
}

func conditionReason(t *testing.T, status apiv1.AgentStatus, condType string) string {
	t.Helper()
	for _, condition := range status.Conditions {
		if condition.Type == condType {
			return condition.Reason
		}
	}
	return ""
}

func budgetWithMemory(memory string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": apiv1.GroupVersion.String(),
		"kind":       "UserBudget",
		"metadata":   map[string]any{"name": "budget-owner-1", "namespace": "test-agents"},
		"spec":       map[string]any{"memory": memory},
	}}
}

// TEST_SCENARIO: Hibernation is published only once the machine is stopped. A
// TEST_SCENARIO: runner that refused the stop, and one still stopping its guest, must not read
// TEST_SCENARIO: as hibernated: the api-server trusts a health answer on a wake from that
// TEST_SCENARIO: state.
func TestHibernationOnlyAfterTheStop(t *testing.T) {
	for _, tc := range []struct {
		name       string
		haltErr    error
		wantErr    bool
		hibernated bool
	}{
		{"the stop was refused", errors.New("runner unreachable"), true, false},
		{"the machine is still stopping", errMachineStopping, false, false},
		{"the machine stopped", nil, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, _ := setupReconciler(t, agentCR())
			backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
			halt := func(context.Context, string, string) error { return tc.haltErr }
			_, err := hibernateAgentPair(context.Background(), r.client, backend, halt, "owner-1", r.config.Namespace, "my-agent")
			if tc.wantErr {
				require.Error(t, err)
			} else {
				require.NoError(t, err)
			}
			status := backend.written("my-agent")
			got := conditionReason(t, status, apiv1.ConditionReady)
			if (got == apiv1.ReasonHibernated) != tc.hibernated {
				t.Fatalf("Ready reason = %q, hibernated = %v", got, tc.hibernated)
			}
		})
	}
}

// TEST_SCENARIO: A store that cannot answer lately is no basis for a sweep. The
// TEST_SCENARIO: idle checker must leave every machine alone, and the same sweep with a
// TEST_SCENARIO: healthy store must still hibernate, so the gate is what changed.
func TestIdleSweepWaitsForAHealthyStore(t *testing.T) {
	idle := agentCR()
	idle.Annotations = map[string]string{annLastActivity: timeAgo(2 * time.Hour)}
	r, client := setupReconciler(t, idle)
	checker := NewIdleChecker(client, r.dynamic, r.config)
	checker.idleProbe = func(context.Context, string) (bool, bool) { return true, true }
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	checker.WithAgentBackend(backend)

	backend.healthy = errors.New("the feed is down")
	checker.check(context.Background())
	assert.Zero(t, backend.writeCount(), "an unread store hibernated an agent")

	backend.healthy = nil
	checker.check(context.Background())
	assert.NotZero(t, backend.writeCount(), "a healthy sweep did not hibernate an idle agent")
	assert.Equal(t, apiv1.ReasonHibernated, conditionReason(t, backend.written("my-agent"), apiv1.ConditionReady))
}

// TEST_SCENARIO: An unread pool is unknown, not the install's default. A read
// TEST_SCENARIO: that failed must not become a size, and a lower budget read later must reach
// TEST_SCENARIO: the next decision.
func TestUnreadBudgetNeverBecomesASize(t *testing.T) {
	r, _ := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	backend.budgetErr = errors.New("the store timed out")
	r.WithAgentBackend(backend)

	if _, err := r.refreshVMPool(context.Background(), "owner-1"); !errors.Is(err, errVMPoolUnread) {
		t.Fatalf("an unread budget answered %v, want errVMPoolUnread", err)
	}

	backend.budgetErr = nil
	backend.budget = budgetWithMemory("8Gi")
	if limit, err := r.runnerLimitMiB(context.Background(), "owner-1"); err != nil || limit != 8192 {
		t.Fatalf("limit = %d, err = %v", limit, err)
	}
	backend.budget = budgetWithMemory("4Gi")
	r.ForgetVMPools()
	if limit, err := r.runnerLimitMiB(context.Background(), "owner-1"); err != nil || limit != 4096 {
		t.Fatalf("a lowered pool did not reach the next read: limit = %d, err = %v", limit, err)
	}
}

// TEST_SCENARIO: A reclaim names the signals version it decided from, so a wake
// TEST_SCENARIO: that landed in between makes the store refuse the stamp rather than spend an
// TEST_SCENARIO: activity somebody just made.
func TestReclaimStampsTheVersionItRead(t *testing.T) {
	r, _ := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	require.NoError(t, r.stampAnnotation(context.Background(), "my-agent", annReclaimedAt, timeAgo(0), "7"))
	assert.Equal(t, []string{"7"}, backend.reclaims)
}

// TEST_SCENARIO: Once the rows own the definition, the controller renders it and
// TEST_SCENARIO: writes no size into it, and the Agent's children are owned by its anchor.
func TestNoSpecWriteAndAnchorsOwnTheChildren(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	agent.Spec.Resources = apiv1.ResourceSpec{}
	r, client := setupReconciler(t, agent)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)

	// UNIT_BOUNDARY_DESCRIPTION: The machine never starts in this fake cluster; what this spec is about is
	// UNIT_BOUNDARY_DESCRIPTION: the definition write and the ownership, which both happen before it.
	_ = r.Reconcile(context.Background(), agent)

	stored, err := r.backend.Get(context.Background(), "my-agent")
	require.NoError(t, err)
	spec, _, _ := unstructured.NestedMap(stored.Object, "spec")
	limits, _, _ := unstructured.NestedStringMap(spec, "resources", "limits")
	assert.Empty(t, limits, "the controller filled a definition the rows own: %v", limits)

	anchor, err := client.CoreV1().ConfigMaps(r.config.Namespace).Get(context.Background(), anchorName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "agent-uid", anchor.Data[anchorIncarnation])
	sa, err := client.CoreV1().ServiceAccounts(r.config.Namespace).Get(context.Background(), "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	require.Len(t, sa.OwnerReferences, 1)
	assert.Equal(t, "ConfigMap", sa.OwnerReferences[0].Kind, "the ServiceAccount is not owned by the anchor")
	assert.Equal(t, anchor.UID, sa.OwnerReferences[0].UID)
}

// TEST_SCENARIO: The anchor is deleted last. It stays while the Agent is still
// TEST_SCENARIO: there, and it stays when a release-namespace cleanup failed, so the delete
// TEST_SCENARIO: worker retries instead of leaking the objects; the anchor of the previous
// TEST_SCENARIO: incarnation goes only once no row of that incarnation is left, and under the per-Agent lock
// TEST_SCENARIO: the anchor pass writes under.
func TestAnchorDeletionIsLastAndConditional(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	r, client := setupReconciler(t, agent)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	_ = r.Reconcile(context.Background(), agent)

	// UNIT_BOUNDARY_DESCRIPTION: The Agent still exists: the cleanup must wait and keep the anchor.
	assert.Error(t, r.Delete(context.Background(), "my-agent", "owner-1", ""))
	_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Get(context.Background(), anchorName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "the anchor went while its Agent was still there")

	// UNIT_BOUNDARY_DESCRIPTION: The row is gone, but the release-namespace cleanup fails: the anchor is
	// UNIT_BOUNDARY_DESCRIPTION: the record that there is work left.
	backend.gone = true
	failCleanup := true
	client.PrependReactor("delete", "services", func(k8stesting.Action) (bool, runtime.Object, error) {
		if failCleanup {
			return true, nil, errors.New("the API server is unavailable")
		}
		return false, nil, nil
	})
	assert.Error(t, r.Delete(context.Background(), "my-agent", "owner-1", ""))
	_, err = client.CoreV1().ConfigMaps(r.config.Namespace).Get(context.Background(), anchorName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "the anchor went while a cleanup was still failing")

	failCleanup = false
	anchorDeletedUnlocked := false
	client.PrependReactor("delete", "configmaps", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.(k8stesting.DeleteAction).GetName() == anchorName("my-agent") && !anchorLockHeld(r, "my-agent") {
			anchorDeletedUnlocked = true
		}
		return false, nil, nil
	})
	require.NoError(t, r.Delete(context.Background(), "my-agent", "owner-1", ""))
	assert.False(t, anchorDeletedUnlocked, "the delete worker removed the anchor without the lock the anchor pass writes under")
	_, err = client.CoreV1().ConfigMaps(r.config.Namespace).Get(context.Background(), anchorName("my-agent"), metav1.GetOptions{})
	assert.True(t, apierrors.IsNotFound(err), "the anchor outlived a completed cleanup")
}

// TEST_SCENARIO: The sweep that runs cold hands the delete worker every anchor
// TEST_SCENARIO: whose Agent is gone, and leaves the anchors of Agents that are still there:
// TEST_SCENARIO: a deletion the controller never saw is recovered from the cluster, not from a
// TEST_SCENARIO: cache.
func TestAnchorSweepFindsMissedDeletions(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	r, _ := setupReconciler(t, agent)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	_ = r.Reconcile(context.Background(), agent)

	now := time.Now()
	r.clock = func() time.Time { return now }
	var enqueued []string
	require.NoError(t, r.ReconcileOrphanAnchors(context.Background(), func(name string) { enqueued = append(enqueued, name) }, func() {}))
	assert.Empty(t, enqueued, "a live Agent's anchor was enqueued")

	backend.gone = true
	require.NoError(t, r.ReconcileOrphanAnchors(context.Background(), func(name string) { enqueued = append(enqueued, name) }, func() {}))
	assert.Empty(t, enqueued, "an anchor was enqueued before its grace ran out")

	now = now.Add(orphanGrace + time.Minute)
	require.NoError(t, r.ReconcileOrphanAnchors(context.Background(), func(name string) { enqueued = append(enqueued, name) }, func() {}))
	assert.Equal(t, []string{"my-agent"}, enqueued)
}

// TEST_SCENARIO: A clean anchor sweep over a fleet of healthy Agents lists the fleet once and reads
// TEST_SCENARIO: no Agent live; the anchor whose Agent is gone is the only one re-read, and it still
// TEST_SCENARIO: waits the grace before the delete worker hears of it.
func TestTheAnchorSweepReadsTheFleetOnceAndRechecksOnlySuspects(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(5)
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	createAgents(t, r, agents...)
	for _, agent := range agents {
		_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name: anchorName(agent.Name), Namespace: r.config.Namespace,
				Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
			},
			Data: map[string]string{anchorIncarnation: string(agent.UID)},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}

	var enqueued []string
	enqueue := func(name string) { enqueued = append(enqueued, name) }
	lists, gets := backend.readCounts()
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	afterLists, afterGets := backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 0, afterGets-gets, "the sweep read a healthy Agent live")
	assert.Empty(t, enqueued, "a live Agent's anchor was enqueued")

	orphan := agents[3]
	require.NoError(t, r.dynamic.Resource(AgentsGVR).Namespace(r.config.Namespace).Delete(ctx, orphan.Name, metav1.DeleteOptions{}))
	now := time.Now()
	r.clock = func() time.Time { return now }
	lists, gets = backend.readCounts()
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	afterLists, afterGets = backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 1, afterGets-gets, "the sweep read more than the one suspect live")
	assert.Empty(t, enqueued, "an anchor was enqueued before its grace ran out")

	now = now.Add(orphanGrace + time.Minute)
	lists, gets = backend.readCounts()
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	afterLists, afterGets = backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the sweep read the fleet more than once")
	assert.Equal(t, 1, afterGets-gets, "the sweep read more than the one suspect live")
	assert.Equal(t, []string{orphan.Name}, enqueued)
}

// TEST_SCENARIO: The fleet list omits an Agent that is still there. The sweep must read that Agent live,
// TEST_SCENARIO: find it, and keep its anchor however long the omission lasts.
func TestTheAnchorSweepKeepsTheAnchorOfAnAgentOnlyTheListOmits(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(2)
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	createAgents(t, r, agents...)
	for _, agent := range agents {
		_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name: anchorName(agent.Name), Namespace: r.config.Namespace,
				Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
			},
			Data: map[string]string{anchorIncarnation: string(agent.UID)},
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

	var enqueued []string
	enqueue := func(name string) { enqueued = append(enqueued, name) }
	now := time.Now()
	r.clock = func() time.Time { return now }
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	assert.Empty(t, enqueued, "an anchor was enqueued before its grace ran out")

	now = now.Add(orphanGrace + time.Minute)
	_, gets := backend.readCounts()
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	_, afterGets := backend.readCounts()
	assert.Equal(t, 1, afterGets-gets, "the sweep did not read the Agent the list omitted")
	assert.Empty(t, enqueued, "the sweep enqueued an anchor whose Agent the live read found")
	_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Get(ctx, anchorName(omitted.Name), metav1.GetOptions{})
	require.NoError(t, err, "the anchor of a live Agent the list omitted went")
}

// TEST_SCENARIO: The sweep tells the leader's liveness how far it has got as it goes: it advances the clock once per anchor it processes, not once per sweep and not only when it reads an Agent live, because a sweep of a large fleet is minutes of steady work and a leader counts only one that stands still.
func TestAnchorSweepReportsProgressBetweenAnchors(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(2)
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	createAgents(t, r, agents...)
	for _, agent := range agents {
		_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name: anchorName(agent.Name), Namespace: r.config.Namespace,
				Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
			},
			Data: map[string]string{anchorIncarnation: string(agent.UID)},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: a fleet list that holds none of the Agents makes every anchor a suspect, so each one's work passes the live read the clock is sampled at.
	backend.listOnly = func([]unstructured.Unstructured) []unstructured.Unstructured { return nil }
	advanced := 0
	var advancedAtRead []int
	backend.onGet = func(string) { advancedAtRead = append(advancedAtRead, advanced) }
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, func(string) {}, func() { advanced++ }))
	assert.Equal(t, []int{1, 2}, advancedAtRead, "the sweep read an anchor without advancing the clock for the one before it")

	// UNIT_BOUNDARY_DESCRIPTION: an anchor the fleet list vouches for costs no live read, and it must still advance the clock: the bound covers a sweep that works through every anchor, not only the suspects.
	advanced = 0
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
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, func(string) {}, func() { advanced++ }))
	assert.Equal(t, 2, advanced, "a sweep that took two anchors advanced the clock fewer times than it took them")
}

// TEST_SCENARIO: An Agent of the same name is created again, so the fleet lists a new incarnation and the
// TEST_SCENARIO: anchor still names the previous one. The sweep must read that Agent live and compare the
// TEST_SCENARIO: incarnation, then hand the old anchor over only after the grace.
func TestTheAnchorSweepEnqueuesTheAnchorOfAPreviousIncarnationAfterTheGrace(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	previous := agents[0]
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	createAgents(t, r, previous)
	_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Create(ctx, &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name: anchorName(previous.Name), Namespace: r.config.Namespace,
			Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: previous.Name},
		},
		Data: map[string]string{anchorIncarnation: string(previous.UID)},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.dynamic.Resource(AgentsGVR).Namespace(r.config.Namespace).Delete(ctx, previous.Name, metav1.DeleteOptions{}))
	next := agentCR()
	next.Name = previous.Name
	next.UID = "uid-of-the-next-incarnation"
	next.Labels = previous.Labels
	createAgents(t, r, next)

	var enqueued []string
	enqueue := func(name string) { enqueued = append(enqueued, name) }
	now := time.Now()
	r.clock = func() time.Time { return now }
	_, gets := backend.readCounts()
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	_, afterGets := backend.readCounts()
	assert.Equal(t, 1, afterGets-gets, "the sweep took the list's name for the anchor's incarnation")
	assert.Empty(t, enqueued, "the previous incarnation's anchor was enqueued before its grace ran out")

	now = now.Add(orphanGrace + time.Minute)
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	assert.Equal(t, []string{previous.Name}, enqueued, "the previous incarnation's anchor was never handed over")
}

// TEST_SCENARIO: The fleet read takes longer than the grace. The grace runs from the read that confirmed the
// TEST_SCENARIO: anchor's Agent gone, so the pass that follows it still waits.
func TestTheAnchorSweepMeasuresTheGraceFromTheLiveRead(t *testing.T) {
	ctx := context.Background()
	gone := anchorPassAgents(1)[0]
	r, client := setupReconciler(t, nil)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Create(ctx, &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name: anchorName(gone.Name), Namespace: r.config.Namespace,
			Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: gone.Name},
		},
		Data: map[string]string{anchorIncarnation: string(gone.UID)},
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

	var enqueued []string
	enqueue := func(name string) { enqueued = append(enqueued, name) }
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	assert.Empty(t, enqueued, "an anchor was enqueued before its grace ran out")

	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	assert.Empty(t, enqueued, "the grace was measured from the pass's start, not from the read that confirmed the anchor unclaimed")

	now = now.Add(orphanGrace + time.Minute)
	require.NoError(t, r.ReconcileOrphanAnchors(ctx, enqueue, func() {}))
	assert.Equal(t, []string{gone.Name}, enqueued)
}

// TEST_SCENARIO: An Agent re-created under the same name gets a new anchor and
// TEST_SCENARIO: a new incarnation, and the children already in the cluster still name the
// TEST_SCENARIO: old authority. Converging their metadata hands them to the new anchor before
// TEST_SCENARIO: the old one is collected; without it the gateway would be garbage-collected
// TEST_SCENARIO: from under a live Agent.
func TestARecreatedAgentsChildrenAreHandedToTheNewAnchor(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	r, client := setupReconciler(t, agent)
	_, err := client.CoreV1().ServiceAccounts(r.config.Namespace).Create(context.Background(), &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{
			Name: "my-agent", Namespace: r.config.Namespace, UID: "old-sa",
			OwnerReferences: []metav1.OwnerReference{{
				APIVersion: apiv1.GroupVersion.String(), Kind: "Agent", Name: "my-agent", UID: "old-agent-uid",
			}},
		},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	_ = r.Reconcile(context.Background(), agent)

	sa, err := client.CoreV1().ServiceAccounts(r.config.Namespace).Get(context.Background(), "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	require.Len(t, sa.OwnerReferences, 1)
	assert.NotEqual(t, "old-agent-uid", string(sa.OwnerReferences[0].UID))
	assert.Equal(t, "ConfigMap", sa.OwnerReferences[0].Kind)
}

// TEST_SCENARIO: The custom-resource path is byte-identical to what it was:
// TEST_SCENARIO: an owner reference it does not recognize is appended beside, never adopted
// TEST_SCENARIO: away. Adoption exists because the rows have no object for a child to name,
// TEST_SCENARIO: and it must not change the CR path's behavior.
func TestCRDModeKeepsAnExistingOwnerReference(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	r, client := setupReconciler(t, agent)
	_, err := client.CoreV1().ServiceAccounts(r.config.Namespace).Create(context.Background(), &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{
			Name: "my-agent", Namespace: r.config.Namespace,
			OwnerReferences: []metav1.OwnerReference{{
				APIVersion: apiv1.GroupVersion.String(), Kind: "Agent", Name: "my-agent", UID: "old-agent-uid",
			}},
		},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	_ = r.Reconcile(context.Background(), agent)

	sa, err := client.CoreV1().ServiceAccounts(r.config.Namespace).Get(context.Background(), "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	assert.Len(t, sa.OwnerReferences, 2, "the CR path adopted an owner reference away")
}

// TEST_SCENARIO: A re-created Agent can find its predecessor's anchor at startup, before any reconcile ran.
// TEST_SCENARIO: The anchor pass must not loop on it: it reports the Agent as pending and hands the name to the
// TEST_SCENARIO: delete worker, and only records the pass once that anchor is gone and the new one exists.
func TestAnchorPassHandsAStaleAnchorToTheDeleteWorker(t *testing.T) {
	agent := agentCR()
	agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
	r, client := setupReconciler(t, agent)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	_, err := client.CoreV1().ConfigMaps(r.config.Namespace).Create(context.Background(), &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name: anchorName("my-agent"), Namespace: r.config.Namespace,
			Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: "my-agent"},
		},
		Data: map[string]string{anchorIncarnation: "previous-agent-uid"},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	var enqueued []string
	retry, err := r.EnsureAnchors(context.Background(), func(name string) { enqueued = append(enqueued, name) }, nil)
	require.NoError(t, err)
	assert.Equal(t, []string{"my-agent"}, retry)
	assert.Equal(t, []string{"my-agent"}, enqueued)

	require.NoError(t, client.CoreV1().ConfigMaps(r.config.Namespace).Delete(context.Background(), anchorName("my-agent"), metav1.DeleteOptions{}))
	retry, err = r.EnsureAnchors(context.Background(), func(name string) { enqueued = append(enqueued, name) }, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)
	anchor, err := client.CoreV1().ConfigMaps(r.config.Namespace).Get(context.Background(), anchorName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "agent-uid", anchor.Data[anchorIncarnation])
}
