package main

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/tools/leaderelection"
	"k8s.io/client-go/util/workqueue"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/reconciler"
	"net/http"
	"net/http/httptest"
	"strings"
)

func agentObj(name, resourceVersion string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetName(name)
	u.SetResourceVersion(resourceVersion)
	return u
}

func TestResourceVersionChanged_SameVersionIsUnchanged(t *testing.T) {
	assert.False(t, resourceVersionChanged(agentObj("a", "100"), agentObj("a", "100")))
}

func TestResourceVersionChanged_NewVersionIsChanged(t *testing.T) {
	assert.True(t, resourceVersionChanged(agentObj("a", "100"), agentObj("a", "101")))
}

func TestResourceVersionChanged_NonObjectFailsOpen(t *testing.T) {
	assert.True(t, resourceVersionChanged("not-an-object", agentObj("a", "100")))
	assert.True(t, resourceVersionChanged(agentObj("a", "100"), "not-an-object"))
}

// TEST_SCENARIO: a settled agent, asleep or running, sits out five drift passes of six, and the settled agents are spread over the passes rather than all visited on one, while every other agent is visited on every pass.
func TestTheDriftPassVisitsASettledAgentEverySixthPass(t *testing.T) {
	var names []string
	for i := range 60 {
		names = append(names, fmt.Sprintf("agent-%d", i))
	}
	settled := func(name string) bool { return name != "agent-0" }
	visits := map[string]int{}
	for pass := 1; pass <= sleeperDriftPasses; pass++ {
		due := driftDue(names, pass, settled)
		assert.Contains(t, due, "agent-0", "an agent that is not settled was skipped")
		assert.Less(t, len(due), 30, "the settled agents were not spread over the passes")
		for _, name := range due {
			visits[name]++
		}
	}
	assert.Equal(t, sleeperDriftPasses, visits["agent-0"])
	for _, name := range names[1:] {
		assert.Equal(t, 1, visits[name], "%s was not visited exactly once in %d passes", name, sleeperDriftPasses)
	}
}

// TEST_SCENARIO: a budget change reaches the agents whose machine should run at once, because the spread would hand the last of them the change later than the drift pass a running machine was sure of, and the rest — asleep, or with nothing left to converge — take their turn in the spread.
func TestABudgetChangeIsHandedToTheRunningAgentsAtOnce(t *testing.T) {
	queue := &spyQueue{}
	n := enqueueBudgetChange([]string{"up", "asleep", "booting", "other"}, queue, func(name string) bool { return name == "up" || name == "booting" }, time.Minute)

	assert.Equal(t, 4, n)
	assert.Equal(t, []string{"up", "booting"}, queue.now)
	assert.Equal(t, []string{"asleep", "other"}, queue.later)
}

// UNIT_BOUNDARY_DESCRIPTION: a queue that remembers which names it was handed now and which after a delay, without running anything.
type spyQueue struct{ now, later []string }

func (q *spyQueue) add(_ bool, name string) { q.now = append(q.now, name) }

func (q *spyQueue) AddAfter(name string, _ time.Duration) { q.later = append(q.later, name) }

// TEST_SCENARIO: the sweep must still re-check every agent, but not by handing the worker all of them at once — a queue that deep is what an agent someone is waiting for ends up behind. The count in the queue right after the sweep is the whole point: every agent arrives, only not yet.
func TestTheDriftSweepReachesEveryAgentWithoutFloodingTheQueue(t *testing.T) {
	store := cache.NewStore(cache.MetaNamespaceKeyFunc)
	for _, name := range []string{"agent-one", "agent-two", "agent-three", "agent-four"} {
		require.NoError(t, store.Add(agentObj(name, "1")))
	}
	queue := workqueue.NewTypedRateLimitingQueue(workqueue.DefaultTypedControllerRateLimiter[string]())
	defer queue.ShutDown()

	n := spreadNames(storeNames(store), queue, 200*time.Millisecond)

	assert.Equal(t, 4, n)
	assert.Equal(t, 1, queue.Len(), "the fleet was handed over at once instead of across the interval")

	seen := map[string]bool{}
	require.Eventually(t, func() bool {
		for queue.Len() > 0 {
			name, _ := queue.Get()
			seen[name] = true
			queue.Done(name)
		}
		return len(seen) == 4
	}, 5*time.Second, 10*time.Millisecond, "an agent was never re-checked at all")
}

func drain(queue agentQueue) []string {
	var order []string
	for queue.Len() > 0 {
		name, _ := queue.Get()
		order = append(order, name)
		queue.Done(name)
	}
	return order
}

// TEST_SCENARIO: after a controller restart the startup list puts every agent in the queue, and a wake used to wait behind all of them — 22 to 41 seconds measured. The woken agent must come out next, and the backlog must still come out whole and in order after it.
func TestAWokenAgentIsReconciledBeforeTheStartupBacklog(t *testing.T) {
	queue := newAgentQueue("agent")
	defer queue.ShutDown()
	var backlog []string
	for i := range 100 {
		name := fmt.Sprintf("idle-%d", i)
		backlog = append(backlog, name)
		queue.add(true, name)
	}

	queue.AddUrgent("woken")

	assert.Equal(t, append([]string{"woken"}, backlog...), drain(queue))
}

// TEST_SCENARIO: a controller restart lands while agents are starting. The event that made each start urgent died with the old process, and the startup list puts the whole fleet in the background lane, where a worker holding 285 agents kept one start waiting six minutes, past its idle timeout. An agent whose readiness is neither ready nor hibernated, or that has none yet, comes out of the startup list ahead of the settled fleet.
func TestAStartTheRestartCutComesBeforeTheSettledFleet(t *testing.T) {
	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{})
	for name, ready := range map[string][]string{"up": {"True", "AllPodsReady"}, "asleep": {"False", apiv1.ReasonHibernated}, "starting": {"False", "PodsNotReady"}, "new": nil} {
		u := agentObj(name, "1")
		u.SetNamespace("agents")
		if ready != nil {
			u.Object["status"] = map[string]any{"conditions": []any{map[string]any{"type": apiv1.ConditionReady, "status": ready[0], "reason": ready[1]}}}
		}
		require.NoError(t, indexer.Add(u))
	}
	queue := shardedAgentQueue{shards: []agentQueue{newAgentQueue("agent")}, agents: cache.NewGenericLister(indexer, schema.GroupResource{Group: "agent-platform.ai", Resource: "agents"}).ByNamespace("agents")}
	defer queue.ShutDown()

	for _, name := range []string{"up", "starting", "asleep", "new"} {
		queue.addListed(name)
	}

	assert.Equal(t, []string{"starting", "new", "up", "asleep"}, drain(queue.shards[0]))
}

// TEST_SCENARIO: the agent a person wakes is often already waiting in the background lane, put there by the startup list. The wake must move it to the front rather than add a second copy, so the queue's dedupe still holds and the agent is reconciled once.
func TestAWakeMovesAnAgentAlreadyInTheBacklogToTheFront(t *testing.T) {
	queue := newAgentQueue("agent")
	defer queue.ShutDown()
	for _, name := range []string{"one", "two", "three"} {
		queue.add(true, name)
	}

	queue.AddUrgent("three")

	assert.Equal(t, []string{"three", "one", "two"}, drain(queue))
}

// TEST_SCENARIO: a wake can arrive while the worker is reconciling that same agent for a background reason. The queue holds the agent back until Done, and when it comes back it must come back in the urgent lane, ahead of background work added meanwhile, and be known as urgent so a failure retries there too.
func TestAWakeDuringTheAgentsOwnReconcileStaysUrgent(t *testing.T) {
	queue := newAgentQueue("agent")
	defer queue.ShutDown()
	queue.add(true, "busy")
	name, _ := queue.Get()
	require.Equal(t, "busy", name)
	assert.False(t, queue.lanes.poppedUrgent())

	queue.AddUrgent("busy")
	queue.add(true, "later")
	queue.Done(name)

	name, _ = queue.Get()
	assert.Equal(t, "busy", name)
	assert.True(t, queue.lanes.poppedUrgent(), "a failure of this reconcile would retry in the background lane")
	queue.Done(name)
	assert.Equal(t, []string{"later"}, drain(queue))
}

// TEST_SCENARIO: every reconcile writes the Agent's status, and that write comes back as an informer update. If the echo counted as urgent, a restart's backlog would put its own echoes ahead of a wake. Only a change to the spec or the annotations — what the api-server writes for a wake or an edit — is urgent.
func TestOnlyASpecOrAnnotationChangeIsUrgent(t *testing.T) {
	before := agentObj("a", "1")
	before.SetGeneration(1)
	before.SetAnnotations(map[string]string{"agent-platform.ai/last-activity": "1"})

	statusOnly := before.DeepCopy()
	statusOnly.SetResourceVersion("2")
	statusOnly.Object["status"] = map[string]any{"phase": "Running"}
	assert.False(t, specOrAnnotationsChanged(before, statusOnly))

	woken := before.DeepCopy()
	woken.SetAnnotations(map[string]string{"agent-platform.ai/last-activity": "2"})
	assert.True(t, specOrAnnotationsChanged(before, woken))

	edited := before.DeepCopy()
	edited.SetGeneration(2)
	assert.True(t, specOrAnnotationsChanged(before, edited))
}

func gatewayStatefulSet(replicas int32, generation, observedGeneration int64, updateRevision, resourceVersion string) *appsv1.StatefulSet {
	return &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: "agent-one-gateway", Namespace: "agents", ResourceVersion: resourceVersion, Generation: generation, Labels: map[string]string{reconciler.LabelAgent: "agent-one"}},
		Spec:       appsv1.StatefulSetSpec{Replicas: &replicas},
		Status:     appsv1.StatefulSetStatus{ObservedGeneration: observedGeneration, UpdateRevision: updateRevision, CurrentRevision: updateRevision, Replicas: replicas, ReadyReplicas: replicas, UpdatedReplicas: replicas},
	}
}

// TEST_SCENARIO: a gateway's pod can turn ready before the StatefulSet controller has published the revision and observed generation that describe it, and readiness reads those fields. The status that lands afterwards must wake the Agent on its own, so a caller waits for the start it asked for rather than for the next drift pass. Only those fields count: a gateway going to sleep changes its replica counts and its own observed generation, and a resync or a replica count on a waking pod must not put sleeping agents in the lane a wake waits in.
func TestAGatewayStatefulSetStatusThatCatchesUpWakesItsAgent(t *testing.T) {
	queue := shardedAgentQueue{shards: []agentQueue{newAgentQueue("agent")}, agents: ownedAgents(t, map[string]string{"agent-one": "owner"})}
	defer queue.ShutDown()
	watch := gatewayStatefulSetWatch(queue.add)

	settled := gatewayStatefulSet(1, 2, 1, "rev-1", "1")
	caughtUp := gatewayStatefulSet(1, 2, 2, "rev-1", "2")
	watch.UpdateFunc(settled, caughtUp)
	require.Equal(t, 1, queue.shards[0].Len(), "the status that describes the ready pod woke nobody")
	name, _ := queue.shards[0].Get()
	assert.Equal(t, "agent-one", name)
	assert.True(t, queue.shards[0].lanes.poppedUrgent(), "a gateway catching up is the readiness a caller is waiting on")
	queue.shards[0].Done(name)

	podGone := gatewayStatefulSet(1, 2, 2, "rev-1", "3")
	podGone.Status.ReadyReplicas = 0
	watch.UpdateFunc(caughtUp, podGone)
	assert.Zero(t, queue.shards[0].Len(), "a replica count alone woke the agent")

	goingToSleep := gatewayStatefulSet(0, 3, 2, "rev-1", "4")
	asleep := gatewayStatefulSet(0, 3, 3, "rev-1", "5")
	watch.UpdateFunc(goingToSleep, asleep)
	assert.Zero(t, queue.shards[0].Len(), "a gateway being scaled to zero woke the agent")

	watch.UpdateFunc(asleep, asleep.DeepCopy())
	assert.Zero(t, queue.shards[0].Len(), "a resync of an unchanged status woke the agent")
}

// TEST_SCENARIO: a gateway StatefulSet created or replaced while its watch was disconnected is missing from the cache when its pod turns ready, and the relist that finds the newcomer already current delivers an Add or, for a same-name replacement, an Update whose UID differs. Each must wake the Agent, while the startup list, a create whose status is still empty, and a replacement that has not caught up must not.
func TestAGatewayStatefulSetSeenFirstInARelistWakesItsAgent(t *testing.T) {
	queue := shardedAgentQueue{shards: []agentQueue{newAgentQueue("agent")}, agents: ownedAgents(t, map[string]string{"agent-one": "owner"})}
	defer queue.ShutDown()
	watch := gatewayStatefulSetWatch(queue.add)

	watch.AddFunc(gatewayStatefulSet(1, 2, 2, "rev-2", "1"), true)
	assert.Zero(t, queue.shards[0].Len(), "the startup list woke the agent")

	watch.AddFunc(gatewayStatefulSet(1, 2, 0, "", "2"), false)
	assert.Zero(t, queue.shards[0].Len(), "a gateway that has not started woke the agent")

	watch.AddFunc(gatewayStatefulSet(1, 2, 2, "rev-2", "3"), false)
	require.Equal(t, 1, queue.shards[0].Len(), "a gateway already current when the relist found it woke nobody")
	name, _ := queue.shards[0].Get()
	assert.Equal(t, "agent-one", name)
	assert.True(t, queue.shards[0].lanes.poppedUrgent(), "a gateway catching up is the readiness a caller is waiting on")
	queue.shards[0].Done(name)

	cached := gatewayStatefulSet(1, 2, 1, "rev-1", "4")
	cached.UID = "cached"
	replacement := gatewayStatefulSet(1, 1, 1, "rev-1", "5")
	replacement.UID = "replacement"
	watch.UpdateFunc(cached, replacement)
	require.Equal(t, 1, queue.shards[0].Len(), "a replacement the relist delivered as an update woke nobody")
	name, _ = queue.shards[0].Get()
	assert.Equal(t, "agent-one", name)
	queue.shards[0].Done(name)

	behind := gatewayStatefulSet(1, 2, 1, "rev-1", "6")
	behind.UID = "behind"
	watch.UpdateFunc(replacement, behind)
	assert.Zero(t, queue.shards[0].Len(), "a replacement that has not caught up woke the agent")
}

type hungRunnerReconcile struct {
	hungOwner string
	started   chan string
	release   chan struct{}
}

func (h hungRunnerReconcile) Reconcile(_ context.Context, agent *apiv1.Agent) error {
	h.started <- agent.Name
	if reconciler.AgentOwner(agent.Labels) == h.hungOwner {
		<-h.release
	}
	return nil
}

func (hungRunnerReconcile) SetBackoffExceeded(context.Context, string, error) {}

func ownedAgents(t *testing.T, owners map[string]string) cache.GenericNamespaceLister {
	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{})
	for name, owner := range owners {
		u := agentObj(name, "1")
		u.SetNamespace("agents")
		u.SetLabels(map[string]string{"agent-platform.ai/owner": owner})
		require.NoError(t, indexer.Add(u))
	}
	return cache.NewGenericLister(indexer, schema.GroupResource{Group: "agent-platform.ai", Resource: "agents"}).ByNamespace("agents")
}

func nextStarted(t *testing.T, started chan string, within time.Duration) string {
	select {
	case name := <-started:
		return name
	case <-time.After(within):
		t.Fatalf("no reconcile started within %s", within)
		return ""
	}
}

// TEST_SCENARIO: a VM runner that hangs but keeps its listener holds its owner's reconcile for the runner client's whole timeout, and the drift sweep brings every agent of that owner back, so the owner is delayed rather than stranded. A wake for another owner on another worker must start at once, not after the hung reconcile ends; a second agent of the hung owner must still wait for the first, because one owner's agents are reconciled one at a time.
func TestAHungRunnerDelaysOnlyItsOwnersWorker(t *testing.T) {
	probe := newShardedAgentQueue(ownedAgents(t, nil))
	other := ""
	for i := 0; other == "" && i < 100; i++ {
		candidate := fmt.Sprintf("other-owner-%d", i)
		lister := ownedAgents(t, map[string]string{"hung": "hung-owner", "woken": candidate})
		q := shardedAgentQueue{shards: probe.shards, agents: lister}
		hung, _ := q.shard("hung")
		woken, _ := q.shard("woken")
		if hung.lanes != woken.lanes {
			other = candidate
		}
	}
	probe.ShutDown()
	require.NotEmpty(t, other, "every owner shares the hung owner's worker")

	agents := ownedAgents(t, map[string]string{"hung": "hung-owner", "hung-sibling": "hung-owner", "woken": other})
	queue := newShardedAgentQueue(agents)
	r := hungRunnerReconcile{hungOwner: "hung-owner", started: make(chan string, 3), release: make(chan struct{})}
	release := sync.OnceFunc(func() { close(r.release) })
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		queue.run(ctx, r, agents)
		close(done)
	}()
	t.Cleanup(func() {
		release()
		cancel()
		queue.ShutDown()
		<-done
	})

	queue.AddUrgent("hung")
	require.Equal(t, "hung", nextStarted(t, r.started, time.Second))
	queue.AddUrgent("hung-sibling")
	queue.AddUrgent("woken")

	assert.Equal(t, "woken", nextStarted(t, r.started, time.Second), "a wake for another owner waited behind the hung runner")
	select {
	case name := <-r.started:
		t.Fatalf("%s was reconciled while its owner's other reconcile was still running", name)
	case <-time.After(100 * time.Millisecond):
	}

	release()
	assert.Equal(t, "hung-sibling", nextStarted(t, r.started, time.Second))
}

// TEST_SCENARIO: a name the agent cache does not hold has no owner to pick a worker by. It must be dropped, not sent to some worker, because the same agent sent to two workers would be reconciled twice at once.
func TestANameTheCacheDoesNotHoldIsDropped(t *testing.T) {
	queue := newShardedAgentQueue(ownedAgents(t, map[string]string{"known": "someone"}))
	defer queue.ShutDown()

	queue.AddUrgent("unknown")
	queue.add(true, "unknown")
	queue.Add("known")

	total := 0
	for _, s := range queue.shards {
		total += s.Len()
	}
	assert.Equal(t, 1, total)
}

// TEST_SCENARIO: Readiness follows the store's last ping answer, with a thirty-second window, for a leader and a
// TEST_SCENARIO: standby alike, so a replica that has not listed yet stays out of the ready set. Liveness follows a
// TEST_SCENARIO: two-minute window, and only for a leader: a store outage both replicas share must not restart the
// TEST_SCENARIO: standby too. A leader that cannot reconcile is held to a longer bound of its own, in
// TEST_SCENARIO: TestOnlyALeaderBlockedForLongFailsLiveness.
func TestHealthEndpoints(t *testing.T) {
	h := &healthState{hasStore: true, storeServedAt: func() time.Time { return time.Now() }}
	h.lead()
	h.markContact()
	request := func(path string) int {
		recorder := httptest.NewRecorder()
		h.mux().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		return recorder.Code
	}
	if got := request("/readyz"); got != http.StatusOK {
		t.Fatalf("a fresh store answer is not ready: %d", got)
	}
	if got := request("/healthz"); got != http.StatusOK {
		t.Fatalf("a fresh store answer is unhealthy: %d", got)
	}
	h.lastOK.Store(time.Now().Add(-time.Minute).Unix())
	if got := request("/readyz"); got != http.StatusServiceUnavailable {
		t.Fatalf("a store silent for a minute still reads ready, which stalls a one-replica rollout: %d", got)
	}
	if got := request("/healthz"); got != http.StatusOK {
		t.Fatalf("a store silent for a minute is not yet a wedged leader: %d", got)
	}
	h.lastOK.Store(time.Now().Add(-3 * time.Minute).Unix())
	if got := request("/healthz"); got != http.StatusServiceUnavailable {
		t.Fatalf("a store silent for three minutes is healthy: %d", got)
	}
	standby := &healthState{hasStore: true}
	standby.lastOK.Store(time.Now().Add(-5 * time.Minute).Unix())
	recorder := httptest.NewRecorder()
	standby.mux().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("a standby whose store stopped answering reads ready: %d", recorder.Code)
	}
	recorder = httptest.NewRecorder()
	standby.mux().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("an outage both replicas share restarts the standby before it leads: %d", recorder.Code)
	}
	noStore := &healthState{}
	recorder = httptest.NewRecorder()
	noStore.mux().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("the custom-resource mode has no store and is unhealthy: %d", recorder.Code)
	}
}

// TEST_SCENARIO: A leader that has made no progress for longer than its bound fails liveness, so the kubelet restarts it and the standby takes the Lease in place of a leader that only renews it. A shorter stall does not, nor does a startup sweep that keeps finishing anchors however long it runs, nor a store that served between two probes, nor a standby, which is idle by design.
func TestOnlyALeaderBlockedForLongFailsLiveness(t *testing.T) {
	probe := func(h *healthState) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		h.mux().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/healthz", nil))
		return recorder
	}
	leader := func() *healthState {
		h := &healthState{hasStore: true, storeServedAt: func() time.Time { return time.Now() }}
		h.markContact()
		h.lead()
		h.blockedOn("the informer caches")
		return h
	}
	h := leader()
	h.stageSince.Store(time.Now().Add(-time.Minute).Unix())
	if got := probe(h); got.Code != http.StatusOK {
		t.Fatalf("a leader stalled for a minute is already restarting: %d %s", got.Code, got.Body)
	}
	h.stageSince.Store(time.Now().Add(-leaderBlockedTimeout - time.Minute).Unix())
	blocked := probe(h)
	if blocked.Code != http.StatusServiceUnavailable {
		t.Fatalf("a leader stalled for longer than the bound still reads live, so the standby never takes the lease: %d", blocked.Code)
	}
	if !strings.Contains(blocked.Body.String(), "informer caches") {
		t.Fatalf("the answer does not name the stage the leader is stuck on: %s", blocked.Body)
	}

	sweep := leader()
	sweep.blockedOn("the startup anchor sweep to finish")
	sweep.stageSince.Store(time.Now().Add(-10 * time.Minute).Unix())
	sweep.progress()
	if got := probe(sweep); got.Code != http.StatusOK {
		t.Fatalf("a startup sweep that keeps finishing anchors is restarting: %d %s", got.Code, got.Body)
	}
	served := time.Now().Add(-time.Hour)
	sweep.storeServedAt = func() time.Time { return served }
	sweep.progress()
	if got := probe(sweep); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("sweep progress hides a store that stopped serving: %d", got.Code)
	}

	storeServed := leader()
	storeServed.blockedOn("")
	served = time.Now().Add(-time.Minute)
	storeServed.storeServedAt = func() time.Time { return served }
	if got := probe(storeServed); got.Code != http.StatusOK {
		t.Fatalf("a store that served a minute ago is an outage: %d %s", got.Code, got.Body)
	}
	served = time.Now().Add(-2 * leaderBlockedTimeout)
	if got := probe(storeServed); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("a store that has served nothing for longer than the bound reads live: %d", got.Code)
	}
	served = time.Now()
	if got := probe(storeServed); got.Code != http.StatusOK {
		t.Fatalf("a store that served between two probes reads as one continuous outage: %d %s", got.Code, got.Body)
	}

	notYetServed := leader()
	notYetServed.blockedOn("the Agent store's first list")
	notYetServed.leadingSince.Store(time.Now().Add(-4 * time.Minute).Unix())
	notYetServed.stageSince.Store(time.Now().Add(-2 * time.Minute).Unix())
	notYetServed.storeServedAt = func() time.Time { return time.Time{} }
	if got := probe(notYetServed); got.Code != http.StatusOK {
		t.Fatalf("a leader that has led for four minutes and waited on its first list for two is an outage, though its store has never answered and no stage stalled: %d %s", got.Code, got.Body)
	}

	reached := leader()
	reached.blockedOn("")
	if got := probe(reached); got.Code != http.StatusOK {
		t.Fatalf("a leader that reached its workers is restarting: %d", got.Code)
	}

	standby := &healthState{hasStore: true, storeServedAt: func() time.Time { return time.Time{} }}
	standby.markContact()
	standby.stageSince.Store(time.Now().Add(-time.Hour).Unix())
	standby.stage.Store("the informer caches")
	if got := probe(standby); got.Code != http.StatusOK {
		t.Fatalf("a standby whose store is failing is restarted before it leads: %d", got.Code)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the lease timings an install gets unless it sets its own, as the config package's own test holds them.
const leaseDuration, leaseRenewDeadline = 30 * time.Second, 20 * time.Second

// TEST_SCENARIO: a control-plane stall fails every lease call for 15 s, longer than the 10 s the controller once gave up after, as the etcd disk stall of 2026-12-02 held every API call. With the default timings the controller keeps leading through it, and the reconciles in flight are not cancelled by a restart.
func TestTheLeaseOutlastsAControlPlaneStall(t *testing.T) {
	cfg := &config.Config{LeaseName: "platform-controller", Namespace: "agents", PodName: "controller-0", LeaseDuration: leaseDuration, LeaseRenewDeadline: leaseRenewDeadline}
	client := fake.NewClientset()
	var stallEnds atomic.Int64
	client.PrependReactor("*", "leases", func(k8stesting.Action) (bool, runtime.Object, error) {
		if time.Now().UnixNano() < stallEnds.Load() {
			return true, nil, context.DeadlineExceeded
		}
		return false, nil, nil
	})
	leading := make(chan struct{})
	le, err := leaderelection.NewLeaderElector(leaderElection(cfg, client.CoordinationV1(), func(context.Context) { close(leading) }))
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	lost := make(chan struct{})
	go func() {
		le.Run(ctx)
		close(lost)
	}()
	select {
	case <-leading:
	case <-time.After(5 * time.Second):
		t.Fatal("the controller never started leading")
	}

	stallEnds.Store(time.Now().Add(15 * time.Second).UnixNano())
	select {
	case <-lost:
		t.Fatal("the controller lost its lease to the stall")
	case <-time.After(18 * time.Second):
	}
	assert.True(t, le.IsLeader())
}
