// TEST_OVERVIEW: a start that waits for the node gets room within one grace, counted from the first pass that found it waiting. Neither a changing ask nor a controller count below the runner's own may hold it past that grace.
package reconciler

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_SCENARIO: the owner's demand moves while the start waits, as it did when the runner's request went from 3584Mi to 3Gi to 6Gi during one wake. Each changed ask begins a grace of its own, so the grace of the ask never runs out. The start's own wait does: once it has waited a grace in all, the idle machine is reclaimed, although the current ask is still fresh.
func TestAChangingAskStillReclaimsWithinOneGrace(t *testing.T) {
	ctx, r, agent := deferredResizeWithWaits(t, true)

	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Empty(t, reclaimedAt(t, r, "idle-peer"), "the first pass of a wait frees nothing")
	firstAsk := theRecordedAsk(t, r)

	// TEST_SCENARIO: the idle machine's use moves, so the next pass sizes a different ask, which starts its own grace.
	r.noteMachineUse("idle-peer", measured(2816))
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NotEqual(t, firstAsk, theRecordedAsk(t, r), "precondition: the ask changed")
	require.True(t, r.reclaimWaitsForTheReducedAsk(testOwner), "precondition: the changed ask's own grace is fresh")
	assert.Empty(t, reclaimedAt(t, r, "idle-peer"), "a start inside its first grace still frees nothing")

	// TEST_SCENARIO: the start has now waited a whole grace, and the ask changes once more.
	backdateTheAllocationWait(t, r, agent.Name)
	r.noteMachineUse("idle-peer", measured(3328))
	require.NoError(t, r.Reconcile(ctx, agent))
	require.True(t, r.reclaimWaitsForTheReducedAsk(testOwner), "precondition: the newest ask's grace is fresh")
	assert.NotEmpty(t, reclaimedAt(t, r, "idle-peer"),
		"the start has waited a grace in all, so the idle machine frees its room whatever the ask did")
	cond := readyCondition(t, r, "my-agent")
	require.NotNil(t, cond)
	assert.Equal(t, apiv1.ReasonAwaitingAllocation, cond.Reason, "the start still reads as waiting, so a wake keeps waiting for it")
}

// TEST_SCENARIO: the runner refuses the start against its own count of what its machines commit, and that count can be above the controller's: a machine that warms counts at the warm-up floor there. The controller's count says the grant holds one more machine, so the ask is taken from the runner's count and stepped for the start; a node that does not grant it still ends the wait within one grace, the room taken from the runner's own count, so the idle machine is reclaimed.
func TestAWaitTheControllerUndercountsStillReclaimsAfterOneGrace(t *testing.T) {
	ctx, r, node, agent := deferredResizeOnNode(t, true)
	r.noteMachineUse("idle-peer", measured(500))
	clearDeferredCondition(t, r)
	node.usage.Memory.CommittedMiB = 1700

	require.NoError(t, r.Reconcile(ctx, agent))
	_, stepped := r.steppedSince.Load(testOwner)
	assert.True(t, stepped, "the ask is sized from the runner's own count, so it is stepped for the start the grant holds back")
	assert.Empty(t, reclaimedAt(t, r, "idle-peer"), "the first pass of a wait frees nothing")

	backdateTheAllocationWait(t, r, agent.Name)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.NotEmpty(t, reclaimedAt(t, r, "idle-peer"),
		"the runner's own count is what refused the start, so the room is freed against it")
}

// TEST_SCENARIO: the runner holds memory the controller does not count: a machine whose Agent was deleted while its start was in flight, booted after the delete, as it happened in CI, or a sibling the runner holds at its warm-up floor while the controller counts its use. The start waits for the node, and the ask is sized from the larger of the two counts, so the node is asked for room the runner will admit the start against rather than for a grant it refuses for ever.
func TestAStartWaitingForTheNodeAsksForWhatTheRunnerItselfHolds(t *testing.T) {
	ctx, r, node, agent := aStartBesideMemoryTheControllerDoesNotCount(t)
	node.usage.Memory.CommittedMiB = 900
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateStopped, Reason: vmrunner.ReasonAwaitingAllocation})

	require.NoError(t, r.Reconcile(ctx, agent))
	require.Equal(t, apiv1.ReasonAwaitingAllocation, readyCondition(t, r, "my-agent").Reason)
	assert.Equal(t, askFor(r, 900+r.accountedMemoryMiB(ctx, testOwner, "my-agent")), runnerPodRequest(t, r),
		"the ask covers what the runner holds beside the start")
}

// TEST_SCENARIO: the runner admitted the start and boots it, but keeps the reason of the refusal before it until the boot completes, while a second start of the owner still waits for the node. The boot is in the runner's count, and the controller holds it too rather than read it as waiting, so the ask raised for the waiting start counts the boot once. The node has granted more than the ask, so the plain request is what the demand sizes, where a second count of the boot would show.
func TestAStartTheRunnerIsBootingIsNotCountedTwice(t *testing.T) {
	ctx, r, node, agent := aStartBesideMemoryTheControllerDoesNotCount(t)
	require.NoError(t, r.client.CoreV1().Pods("test-agents").Delete(ctx, r.runnerName(testOwner)+"-abc", metav1.DeleteOptions{}))
	createRunnerPod(t, r,
		corev1.ResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("8Gi")}, Limits: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")}},
		corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{Name: vmRunnerComponent, AllocatedResources: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("8Gi")}}}},
		"pod-1")
	peerVMAgent(t, r, "waiter", "4Gi", "20Gi", true)
	r.vmAnswers.Store("waiter", vmrunner.ReasonAwaitingAllocation)
	start := r.accountedMemoryMiB(ctx, testOwner, "my-agent")
	node.usage.Memory.CommittedMiB = int64(900 + start)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateStarting, Reason: vmrunner.ReasonAwaitingAllocation, Port: 31000})

	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, askFor(r, 900+start+r.accountedMemoryMiB(ctx, testOwner, "waiter")), runnerPodRequest(t, r))
}

// TEST_SCENARIO: the runner's count moves by a few MiB between the retries of a waiting start, across a step of the request. The ask the wait raised does not fall back for it: the stepped ask has no hysteresis of its own, so it would resize the pod on every retry.
func TestAWaitingStartsAskDoesNotFallWithTheRunnersCount(t *testing.T) {
	ctx, r, node, agent := aStartBesideMemoryTheControllerDoesNotCount(t)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateStopped, Reason: vmrunner.ReasonAwaitingAllocation})
	node.usage.Memory.CommittedMiB = 1030
	require.NoError(t, r.Reconcile(ctx, agent))
	raised := runnerPodRequest(t, r)
	require.Equal(t, askFor(r, 1030+r.accountedMemoryMiB(ctx, testOwner, "my-agent")), raised, "precondition: the wait raised the ask")

	node.usage.Memory.CommittedMiB = 1000
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, raised, runnerPodRequest(t, r))

	node.mu.Lock()
	node.usageFails = true
	node.mu.Unlock()
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, raised, runnerPodRequest(t, r), "nor for a read of the runner's count that failed")
	node.mu.Lock()
	node.usageFails = false
	node.mu.Unlock()

	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true})
	require.NoError(t, r.Reconcile(ctx, agent))
	_, kept := r.waitRaises.Load(testOwner)
	assert.False(t, kept, "a pass with no start waiting forgets the raise")
}

// TEST_SCENARIO: the runner pod the raise was read on is replaced while a start still waits, as a roll or an eviction replaces it. The new pod holds nothing of what the old one counted, so the raise kept for the old pod does not size the new one.
func TestARaiseIsNotCarriedToAReplacedRunnerPod(t *testing.T) {
	ctx, r, node, agent := aStartBesideMemoryTheControllerDoesNotCount(t)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateStopped, Reason: vmrunner.ReasonAwaitingAllocation})
	node.usage.Memory.CommittedMiB = 2000
	require.NoError(t, r.Reconcile(ctx, agent))
	start := r.accountedMemoryMiB(ctx, testOwner, "my-agent")
	require.Equal(t, askFor(r, 2000+start), runnerPodRequest(t, r), "precondition: the wait raised the ask")

	require.NoError(t, r.client.CoreV1().Pods("test-agents").Delete(ctx, r.runnerName(testOwner)+"-abc", metav1.DeleteOptions{}))
	createRunnerPod(t, r,
		corev1.ResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("1536Mi")}, Limits: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")}},
		corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{Name: vmRunnerComponent, AllocatedResources: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("1536Mi")}}}},
		"pod-2")
	node.usage.Memory.CommittedMiB = 0
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, askFor(r, start), runnerPodRequest(t, r))
}

// TEST_SCENARIO: a peer's start waited for the node and the runner then admitted it, so it boots and holds memory, while its published status still names the wait until its boot completes. A reclaim for another start does not take it: its wake is still on its way, and a boot is no idle machine.
func TestAReclaimLeavesAPeerTheRunnerBootsAfterItsWait(t *testing.T) {
	ctx, r, _, _ := aStartBesideMemoryTheControllerDoesNotCount(t)
	peerVMAgent(t, r, "booting", "4Gi", "20Gi", true)
	_, err := r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Patch(ctx, "booting", "application/merge-patch+json",
		[]byte(`{"metadata":{"annotations":{"`+annLastActivity+`":"`+time.Now().UTC().Add(-10*time.Minute).Format(time.RFC3339)+`"}}}`),
		metav1.PatchOptions{})
	require.NoError(t, err)
	require.NoError(t, r.backend.UpdateStatus(ctx, "booting", func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionAgentPodReady, false, "PodReady", vmrunner.ReasonAwaitingAllocation, "", 0)
	}))
	r.vmAnswers.Store("booting", answerReason(vmrunner.MachineStatus{State: vmrunner.StateStarting, Reason: vmrunner.ReasonAwaitingAllocation}))

	candidates, err := r.reclaimableAgents(ctx, "my-agent", testOwner, true)
	require.NoError(t, err)
	require.Len(t, candidates, 1)
	assert.True(t, candidates[0].booting || candidates[0].holdsNothing, "the admitted boot is not reclaimed")
}

// UNIT_BOUNDARY_DESCRIPTION: one agent of the owner, a pod granted 1536Mi of a 16Gi pool on a node that resizes in place, and a runner whose own count the test sets: the state a start waiting beside memory the controller does not count begins from.
func aStartBesideMemoryTheControllerDoesNotCount(t *testing.T) (context.Context, *AgentReconciler, *fakeNode, *apiv1.Agent) {
	t.Helper()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.BootMiB = 1024
	r.config.VM.Runner.Resources = &corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("1Gi")},
		Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")},
	}
	clusterResizesPods(r, true)
	r.podStatus = func(context.Context, string) (bool, bool) { return true, true }
	runnerPod(t, r, "1536Mi", "16Gi")
	return t.Context(), r, node, agent
}

func askFor(r *AgentReconciler, mib int) string {
	return resource.NewQuantity(int64(roundedMiB(mib+r.config.VM.Runner.ReserveMiB))<<20, resource.BinarySI).String()
}

// TEST_SCENARIO: a start that stops waiting ends its clock, so the next start of the same agent waits its own grace before anything is reclaimed for it.
func TestAStartThatStopsWaitingEndsItsClock(t *testing.T) {
	_, r, _ := deferredResizeWithWaits(t, true)
	assert.False(t, r.allocationWaitSpent("my-agent", true), "the first pass of a wait has not spent a grace")
	backdateTheAllocationWait(t, r, "my-agent")
	require.True(t, r.allocationWaitSpent("my-agent", true), "precondition: a grace has passed")
	assert.False(t, r.allocationWaitSpent("my-agent", false), "a pass that finds no wait ends it")
	assert.False(t, r.allocationWaitSpent("my-agent", true), "the next wait starts its own clock")
}

func backdateTheAllocationWait(t *testing.T, r *AgentReconciler, name string) {
	t.Helper()
	_, ok := r.allocationWaits.Load(name)
	require.True(t, ok, "no wait is recorded for %s", name)
	r.allocationWaits.Store(name, time.Now().Add(-2*steppedGrantGrace))
}

func reclaimedAt(t *testing.T, r *AgentReconciler, name string) string {
	t.Helper()
	u, err := r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Get(t.Context(), name, metav1.GetOptions{})
	require.NoError(t, err)
	return u.GetAnnotations()[annReclaimedAt]
}
