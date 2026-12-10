// TEST_OVERVIEW: a machine stops when the Agent should not run, and is deleted with the Agent, but only from the runner that owns it and only when no Agent of that owner claims it.
package reconciler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_SCENARIO: a hard stop must reach the machine: the node is told the machine should not run, and the gateway pair scales down as for any agent.
func TestVMBackendStopsTheMachineOnHardStop(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	ctx := context.Background()
	require.NoError(t, r.Reconcile(ctx, agent))
	require.True(t, node.spec("my-agent").Running)

	agent.Annotations[annStopRequested] = time.Now().UTC().Format(time.RFC3339)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.False(t, node.spec("my-agent").Running)
	assert.Equal(t, int32(0), agentSSReplicas(t, r, GatewayName("my-agent")))
}

// TEST_SCENARIO: a Sleep stops the machine without the credentials a start needs: the leaf Secret is not issuing, and the machine still comes down and the pass settles as hibernated.
func TestASleepStopsTheMachineWithoutTheLeafSecret(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	ctx := context.Background()
	require.NoError(t, r.Reconcile(ctx, agent))
	require.True(t, node.spec("my-agent").Running)

	require.NoError(t, r.client.CoreV1().Secrets("test-agents").Delete(ctx, EnvoyLeafSecretName("my-agent"), metav1.DeleteOptions{}))
	agent.Annotations[annStopRequested] = time.Now().UTC().Format(time.RFC3339)
	reconcileErr := r.Reconcile(ctx, agent)
	assert.False(t, node.spec("my-agent").Running, "the machine stops although the leaf Secret a start reads is missing")
	require.NoError(t, reconcileErr)
}

// TEST_SCENARIO: a Sleep that arrives before the machine's first boot, while the Agent's pull Secret cannot be read, asks the runner for the stop alone: a spec that names an image makes the runner's own plan create the machine, pulling a private image without the auth that could not be read.
func TestASleepBeforeTheFirstBootSendsABareStop(t *testing.T) {
	agent := vmAgentCR()
	agent.Annotations[annStopRequested] = time.Now().UTC().Format(time.RFC3339)
	agent.Spec.ImagePullSecretRef = "unreadable-pull-secret"
	r, node, _ := setupVMReconciler(t, agent)
	r.client.(*fake.Clientset).PrependReactor("get", "secrets", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if a.(k8stesting.GetAction).GetName() == "unreadable-pull-secret" {
			return true, nil, errors.New("the pull Secret cannot be read")
		}
		return false, nil, nil
	})

	require.NoError(t, r.Reconcile(context.Background(), agent))
	ensures := node.ensures()
	require.NotEmpty(t, ensures)
	assert.False(t, ensures[0].Running)
	assert.Empty(t, ensures[0].Image, "a stop sends no image, so the runner's plan cannot create the machine")
}

// TEST_SCENARIO: the delete queue retries a cleanup for three quarters of an hour, so it can run long after the delete, and an Agent created again under that name owns the machine, the home and the objects by then. The UID the delete carried tells the two apart: the cleanup waits while the same Agent still holds the name, and removes nothing once another one does.
func TestADeleteNeverRemovesWhatAnAgentCreatedSinceOwns(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.Contains(t, node.specs, "my-agent")

	require.Error(t, r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), "agent-uid"),
		"the Agent the cleanup is for is still there, so the cleanup waits")
	assert.Empty(t, node.deleted)

	deleteAgent(t, r, "my-agent")
	recreated := vmAgentCR()
	recreated.UID = "agent-uid-2"
	createAgents(t, r, recreated)

	require.NoError(t, r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), "agent-uid"))
	assert.Empty(t, node.deleted, "the machine of the Agent created since is left alone")
}

// TEST_SCENARIO: a reconcile reads the Agent when it is dequeued, so one that read it before the delete can reach the runner after the delete queue removed the machine. Its start must not create the machine again: nothing would delete it before the orphan sweep, half an hour later. Nor may it start one under the name once another Agent holds it, while that Agent's own start still goes through.
func TestAStartThatReadTheAgentBeforeItsDeleteCreatesNoMachine(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), deleteAgentCR(t, r, "my-agent")))
	require.Equal(t, []string{"my-agent"}, node.deleted)

	require.NoError(t, r.Reconcile(ctx, agent), "a pass for a deleted Agent ends quietly")
	assert.NotContains(t, node.specs, "my-agent", "the start recreated the deleted Agent's machine")

	recreated := vmAgentCR()
	recreated.UID, recreated.Labels = "agent-uid-2", agent.Labels
	createAgents(t, r, recreated)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.NotContains(t, node.specs, "my-agent", "a start for the deleted Agent ran under the name of the one created since")
	require.NoError(t, r.Reconcile(ctx, recreated))
	assert.Contains(t, node.specs, "my-agent", "the Agent created since under the name starts")
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent store that runs a hook once, after the first read that follows `armed`, so a test can act right after a reconcile has read the Agent live. Reads made while the hook runs, the delete's own among them, pass straight through.
type hookedBackend struct {
	AgentBackend
	armed func() bool
	fired atomic.Bool
	after func()
	// UNIT_BOUNDARY_DESCRIPTION: closed at the first read made while the hook runs, which is the delete's own read of the Agent.
	read     chan struct{}
	readOnce atomic.Bool
}

func (b *hookedBackend) Get(ctx context.Context, name string) (*unstructured.Unstructured, error) {
	u, err := b.AgentBackend.Get(ctx, name)
	if b.fired.Load() && b.read != nil && b.readOnce.CompareAndSwap(false, true) {
		close(b.read)
	}
	if b.armed() && b.fired.CompareAndSwap(false, true) {
		b.after()
	}
	return u, err
}

// TEST_SCENARIO: the Agent is replaced under its name while its start prepares the machine, after the start read it live to count it. The start reads it again right before the runner call, so the old Agent's spec never reaches the runner under the new one's name.
func TestAReplacementDuringAStartGetsNoOldMachine(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	var leafRead atomic.Bool
	r.client.(*fake.Clientset).PrependReactor("get", "secrets", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if a.(k8stesting.GetAction).GetName() == EnvoyLeafSecretName("my-agent") {
			leafRead.Store(true)
		}
		return false, nil, nil
	})
	var liveReads atomic.Int32
	r.backend = &hookedBackend{AgentBackend: r.backend, armed: func() bool { return leafRead.Load() && liveReads.Add(1) == 1 }, after: func() {
		require.NoError(t, r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Delete(ctx, "my-agent", metav1.DeleteOptions{}))
		recreated := vmAgentCR()
		recreated.UID, recreated.Labels = "agent-uid-2", agent.Labels
		createAgents(t, r, recreated)
	}}

	require.NoError(t, r.Reconcile(ctx, agent))
	require.Equal(t, int32(2), liveReads.Load(), "the start read the Agent live again after the replacement")
	assert.NotContains(t, node.specs, "my-agent", "the old Agent's start reached the runner under the new one's name")
}

// TEST_SCENARIO: the Agent is deleted after the reconcile building its start read it live, and the delete queue's cleanup runs before that start reaches the runner. The cleanup waits for the start, then removes the machine it made, so nothing is left running.
func TestADeleteDuringAStartLeavesNoMachine(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	var leafRead atomic.Bool
	r.client.(*fake.Clientset).PrependReactor("get", "secrets", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if a.(k8stesting.GetAction).GetName() == EnvoyLeafSecretName("my-agent") {
			leafRead.Store(true)
		}
		return false, nil, nil
	})
	deleted, read := make(chan error, 1), make(chan struct{})
	// TEST_SCENARIO: the start reads the Agent live twice under the owner's lock, before it counts the machine and before the runner call; the delete lands after the second.
	var liveReads atomic.Int32
	armed := func() bool { return leafRead.Load() && liveReads.Add(1) == 2 }
	hooked := &hookedBackend{AgentBackend: r.backend, armed: armed, read: read, after: func() {
		go func() {
			cli := r.dynamic.Resource(AgentsGVR).Namespace("test-agents")
			if err := cli.Delete(ctx, "my-agent", metav1.DeleteOptions{}); err != nil {
				deleted <- err
				return
			}
			deleted <- r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), agent.UID)
		}()
		select {
		case <-read:
		case <-time.After(5 * time.Second):
		}
		time.Sleep(100 * time.Millisecond)
	}}
	r.backend = hooked

	_ = r.Reconcile(ctx, agent)
	select {
	case err := <-deleted:
		require.NoError(t, err)
	case <-time.After(10 * time.Second):
		t.Fatal("the delete never ran or never returned")
	}
	require.NotEmpty(t, node.ensures(), "the start reached the runner before the delete")
	assert.NotContains(t, node.specs, "my-agent", "the start that crossed the delete left the machine up")
}

// TEST_SCENARIO: the cleanup read the Agent gone and then waited for the owner's lock, while an Agent was created again under the name. When the same owner took it, the machine of that name on this runner is the new Agent's by the time the cleanup gets the lock, so it is left alone. When another owner took it, the new Agent's machine is on that owner's runner, and the old one here is still deleted.
func TestADeleteThatWaitedForTheLockLeavesOnlyANewAgentsMachine(t *testing.T) {
	for _, tc := range []struct {
		owner   string
		deleted []string
	}{{testOwner, nil}, {"owner-b", []string{"my-agent"}}} {
		t.Run(tc.owner, func(t *testing.T) {
			ctx := context.Background()
			agent := vmAgentCR()
			r, node, _ := setupVMReconciler(t, agent)
			require.NoError(t, r.Reconcile(ctx, agent))
			uid := deleteAgentCR(t, r, "my-agent")
			lock := r.ownerLock(testOwner)
			lock.Lock()
			deleted := make(chan error, 1)
			go func() { deleted <- r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), uid) }()
			time.Sleep(100 * time.Millisecond)
			recreated := vmAgentCR()
			recreated.UID, recreated.Labels = "agent-uid-2", map[string]string{envoyOwnerLabel: tc.owner}
			createAgents(t, r, recreated)
			lock.Unlock()

			require.NoError(t, <-deleted)
			assert.Equal(t, tc.deleted, node.deleted)
		})
	}
}

// UNIT_BOUNDARY_DESCRIPTION: what the controller keeps in memory for one Agent incarnation: its running machine, a start held on an unreadable grant, and a start's memory grace.
func keepAgentState(r *AgentReconciler, name string, uid types.UID) {
	r.noteMachineUse(name, uid, vmrunner.MachineStatus{State: vmrunner.StateRunning, CPUs: 1, MemoryMiB: 1024})
	r.grantHolds.Store(name, grantHold{uid: uid, since: time.Now()})
	r.markMemoryGraced(name, uid, "the start's activity")
}

func keptAgentState(r *AgentReconciler, name string) []string {
	var kept []string
	if _, ok := r.vmLive.Load(name); ok {
		kept = append(kept, "running machine")
	}
	if _, ok := r.grantHolds.Load(name); ok {
		kept = append(kept, "grant hold")
	}
	r.budgetMu.Lock()
	defer r.budgetMu.Unlock()
	if _, ok := r.memoryGraces[name]; ok {
		kept = append(kept, "memory grace")
	}
	return kept
}

// TEST_SCENARIO: an ephemeral Agent is created and deleted again and again under new names, and the controller runs for weeks, so whatever it keeps in memory for an Agent has to go with the Agent's cleanup, whether the delete is driven by the custom resources or by the anchor.
func TestADeleteForgetsWhatTheControllerKeptForTheAgent(t *testing.T) {
	for _, anchors := range []bool{false, true} {
		t.Run(map[bool]string{false: "custom resources", true: "anchor"}[anchors], func(t *testing.T) {
			ctx := context.Background()
			agent := vmAgentCR()
			r, _, _ := setupVMReconciler(t, agent)
			require.NoError(t, r.Reconcile(ctx, agent))
			keepAgentState(r, "my-agent", agent.UID)
			if anchors {
				r.anchors = true
				_, err := r.client.CoreV1().ConfigMaps(r.config.Namespace).Create(ctx, &corev1.ConfigMap{
					ObjectMeta: metav1.ObjectMeta{
						Name: anchorName("my-agent"), Namespace: r.config.Namespace,
						Labels: map[string]string{envoyOwnerLabel: testOwner, LabelAgent: "my-agent"},
					},
					Data: map[string]string{anchorIncarnation: string(agent.UID)},
				}, metav1.CreateOptions{})
				require.NoError(t, err)
			}

			require.NoError(t, r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), deleteAgentCR(t, r, "my-agent")))
			assert.Empty(t, keptAgentState(r, "my-agent"))
		})
	}
}

// TEST_SCENARIO: the cleanup of a deleted Agent can run long after the delete, and an Agent created again under the same name meanwhile has a machine running, a start held on the node's grant or a memory grace of its own. The cleanup forgets what it kept for the incarnation it is for, and none of what the Agent created since holds.
func TestADeleteForgetsNothingAnAgentCreatedSinceKept(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	uid := deleteAgentCR(t, r, "my-agent")
	keepAgentState(r, "my-agent", "agent-uid-2")

	require.NoError(t, r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), uid))
	assert.ElementsMatch(t, []string{"running machine", "grant hold", "memory grace"}, keptAgentState(r, "my-agent"))
}

// TEST_SCENARIO: the cleanup of a deleted Agent finds the name already taken by an Agent created since, so it removes nothing outside the controller. What the controller kept for the deleted incarnation goes all the same: nothing else would ever forget it.
func TestACleanupThatFindsTheNameTakenForgetsItsOwnIncarnation(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	keepAgentState(r, "my-agent", agent.UID)
	uid := deleteAgentCR(t, r, "my-agent")
	recreated := vmAgentCR()
	recreated.UID = "agent-uid-2"
	createAgents(t, r, recreated)

	require.NoError(t, r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), uid))
	assert.Empty(t, node.deleted, "the machine of the Agent created since is left alone")
	assert.Empty(t, keptAgentState(r, "my-agent"))
}

// TEST_SCENARIO: after a relist the informer can report an Agent deleted and created again under the same name as one update, with no delete event for the old incarnation. What the controller kept for the old incarnation goes then, and an ordinary update of the same incarnation forgets nothing.
func TestAnUpdateThatReplacesTheIncarnationForgetsTheOldOne(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	keepAgentState(r, "my-agent", agent.UID)
	edited := vmAgentCR()

	r.ForgetReplacedIncarnation(agent, edited)
	assert.Len(t, keptAgentState(r, "my-agent"), 3, "an update of the same Agent forgot its state")

	recreated := vmAgentCR()
	recreated.UID = "agent-uid-2"
	r.ForgetReplacedIncarnation(agent, recreated)
	assert.Empty(t, keptAgentState(r, "my-agent"))
}

// TEST_SCENARIO: the deleted Agent's owner label names the runner its machine is on, so only that runner is asked. Another owner's runner is not called at all, and an owner with no runner gets no Secret minted for a runner that does not exist.
func TestADeleteReachesOnlyTheOwnersRunner(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	other := addRunner(t, r, "owner-b")

	r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), deleteAgentCR(t, r, "my-agent"))
	assert.Equal(t, []string{"my-agent"}, node.deleted)
	assert.Empty(t, other.deleted, "another owner's runner is not asked about this Agent's machine")

	r.Delete(ctx, "no-runner-agent", "owner-without-runner", types.UID("never-existed"))
	_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName("owner-without-runner"), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "a delete does not mint credentials for a runner that does not exist")
}

// TEST_SCENARIO: an Agent whose labels were never seen, the informer having lost its last state, still has a machine somewhere, so a delete without an owner is offered to every runner.
func TestADeleteWithNoOwnerReachesEveryRunner(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	other := addRunner(t, r, "owner-b")

	r.Delete(context.Background(), "my-agent", "", deleteAgentCR(t, r, "my-agent"))
	assert.Equal(t, []string{"my-agent"}, node.deleted)
	assert.Equal(t, []string{"my-agent"}, other.deleted)
}

// TEST_SCENARIO: the controller reconciles different owners' agents on different workers at once. A runner that hangs but keeps its listener holds its owner's reconcile for the runner client's timeout, and nothing the reconciler shares across owners may be held across that call, or another owner's wake waits on it anyway.
func TestAHungRunnerHoldsUpNoOtherOwnersReconcile(t *testing.T) {
	ctx := context.Background()
	stuck := vmAgentCR()
	r, _, _ := setupVMReconciler(t, stuck)
	addRunner(t, r, "owner-b")
	woken := vmAgentCR()
	woken.Name = "woken-agent"
	woken.Labels = map[string]string{envoyOwnerLabel: "owner-b"}
	createAgents(t, r, woken)
	leaf := leafSecret()
	leaf.Name = EnvoyLeafSecretName(woken.Name)
	_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, leaf, metav1.CreateOptions{})
	require.NoError(t, err)
	pod := readyRunnerPod()
	pod.Name, pod.Labels = r.runnerName("owner-b")+"-pinned", vmRunnerSelector("owner-b")
	_, err = r.client.CoreV1().Pods("test-agents").Create(ctx, pod, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.Reconcile(ctx, woken))

	entered, release := make(chan struct{}, 1), make(chan struct{})
	hung := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		select {
		case entered <- struct{}{}:
		default:
		}
		<-release
	}))
	t.Cleanup(hung.Close)
	reachable := r.runnerEndpoint
	r.runnerEndpoint = func(owner string) string {
		if owner == testOwner {
			return hung.URL
		}
		return reachable(owner)
	}
	done := make(chan struct{})
	go func() {
		_ = r.Reconcile(ctx, stuck)
		close(done)
	}()
	t.Cleanup(func() {
		close(release)
		<-done
	})
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the stuck owner's reconcile never called its runner")
	}

	start := time.Now()
	require.NoError(t, r.Reconcile(ctx, woken))
	assert.Less(t, time.Since(start), 2*time.Second, "another owner's reconcile waited on the hung runner")
}

// TEST_SCENARIO: hibernating a vm agent has to stop its machine, which is how the platform reclaims a runner's memory — scaling the gateway alone would leave the guest running while the owner's budget counts that memory as free.
func TestHibernatingAVMAgentStopsItsMachine(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.True(t, node.spec("my-agent").Running, "the machine is up before we put it to sleep")

	down, err := hibernateAgentPair(ctx, r.client, r.backend, r.HaltMachine, testOwner, "test-agents", "my-agent")
	require.NoError(t, err)
	assert.True(t, down)

	assert.False(t, node.spec("my-agent").Running, "the machine is stopped, not just the gateway scaled")
	require.NotEmpty(t, node.puts)
	assert.False(t, node.puts[len(node.puts)-1].Running, "the last thing the controller asked for is a stopped machine")
}

// TEST_SCENARIO: a vm agent whose idle timeout lapsed may still be busy, say a Browser Terminal running a long job. Only the idle checker asks agent-runtime, so the reconcile must leave the machine running until the checker has hibernated the pair. Once the gateway is at zero, a machine the checker could not stop is stopped by the next reconcile.
func TestALapsedIdleTimeoutLeavesTheMachineToTheIdleChecker(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))

	agent.Annotations[annLastActivity] = time.Now().Add(-2 * time.Hour).UTC().Format(time.RFC3339)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.True(t, node.spec("my-agent").Running, "the busy probe has not been asked yet")

	unreachable := func(context.Context, string, string) error { return errors.New("the VM runner could not be reached") }
	down, err := hibernateAgentPair(ctx, r.client, r.backend, unreachable, testOwner, "test-agents", "my-agent")
	require.Error(t, err)
	assert.False(t, down, "a machine the runner could not be asked to stop is not down")
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.False(t, node.spec("my-agent").Running)
}

// TEST_SCENARIO: the owner's Agents no longer look like vm agents, yet a machine is still running on their runner. Deleting the runner takes that owner's whole disk with it, so it is re-read first and kept while it still holds anything.
func TestOrphanSweepKeepsARunnerThatStillHoldsAMachine(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NotEmpty(t, node.specs, "the machine exists on the runner")

	editAgent(t, r.dynamic, "my-agent", func(u *unstructured.Unstructured) {
		unstructured.RemoveNestedField(u.Object, "spec", "backend")
	})

	r.ReconcileOrphanMachines(ctx)

	_, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").
		Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err, "the runner's disk survives a sweep that raced a machine")
}

// TEST_SCENARIO: a machine no Agent of this owner claims holds guest memory forever, so the sweep deletes it — and ownership is part of the match, because an Agent of the same name belonging to someone else says nothing about this runner's machine.
func TestOrphanSweepDeletesAMachineNoAgentOfThisOwnerClaims(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.Contains(t, node.specs, "my-agent")

	node.specs["someone-elses"] = vmrunner.MachineSpec{}
	foreign := vmAgentCR()
	foreign.Name = "someone-elses"
	foreign.Labels = map[string]string{envoyOwnerLabel: "another-owner"}
	createAgents(t, r, foreign)

	r.ReconcileOrphanMachines(ctx)
	assert.Empty(t, node.deleted, "a machine one sweep finds unclaimed waits the grace")

	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/someone-elses", time.Now().Add(-orphanGrace-time.Minute))
	r.ReconcileOrphanMachines(ctx)

	assert.Equal(t, []string{"someone-elses"}, node.deleted,
		"the machine whose Agent belongs to another owner is collected, and this owner's own machine is left alone")
}

// TEST_SCENARIO: the drift pass visits a settled agent only every sixth pass, so only an agent this controller's own reconcile put to sleep counts as settled asleep: one not reconciled since the controller started is visited every pass, as is one whose last reconcile failed.
func TestOnlyAnAgentItsOwnReconcilePutToSleepIsSettled(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	hibernateTheAgent(t, agent)
	r, node, _ := setupVMReconciler(t, agent)
	scaleGateway(t, r, 0)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateAbsent})
	startAgentCache(t, r)
	assert.False(t, r.Settled("my-agent"), "an agent not reconciled yet is not settled")

	require.NoError(t, r.Reconcile(ctx, agent))
	require.Equal(t, apiv1.ReasonHibernated, requireCondition(t, r, "my-agent", apiv1.ConditionAgentPodReady).Reason)
	assert.Eventually(t, func() bool { return r.Settled("my-agent") }, 5*time.Second, 10*time.Millisecond)
	require.Error(t, r.setError(ctx, "my-agent", "a wake failed before it decided anything"))
	assert.Eventually(t, func() bool { return !r.Settled("my-agent") }, 5*time.Second, 10*time.Millisecond, "an agent whose last reconcile failed is visited every pass")
}

// TEST_SCENARIO: a running agent is settled once its own reconcile wrote it ready, since every check that used to need the drift pass now has a timer of its own; while its machine boots or fails it reads not-ready and is visited every pass.
func TestARunningAgentIsSettledOnlyOnceItReadsReady(t *testing.T) {
	ready := vmAgentCR()
	ready.Name = "running-ready"
	ready.Status.Conditions = []metav1.Condition{
		{Type: apiv1.ConditionReconciled, Status: metav1.ConditionTrue, Reason: "Reconciled"},
		{Type: apiv1.ConditionReady, Status: metav1.ConditionTrue, Reason: "AllPodsReady"},
	}
	booting := ready.DeepCopy()
	booting.Name = "running-booting"
	booting.Status.Conditions[1] = metav1.Condition{Type: apiv1.ConditionReady, Status: metav1.ConditionFalse, Reason: "PodsNotReady"}
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	createAgents(t, r, ready, booting)
	startAgentCache(t, r)
	r.vmRunning.Store("running-ready", true)
	r.vmRunning.Store("running-booting", true)

	assert.True(t, r.Settled("running-ready"), "a running agent that reads ready has nothing left to converge")
	assert.False(t, r.Settled("running-booting"), "a running agent still booting or failing is visited every pass")
}
