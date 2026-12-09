package reconciler

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

func TestReclaimedPeerStaysDownUnderTheActivityItWasReclaimedUnder(t *testing.T) {
	stamp := time.Now().UTC()
	ann := map[string]string{
		annLastActivity: stamp.Add(-10 * time.Minute).Format(time.RFC3339),
		annReclaimedAt:  stamp.Format(time.RFC3339),
	}
	assert.False(t, shouldRun(ann, time.Hour, stamp), "reclaimed peer must not restart on its spent activity stamp")

	ann[annLastActivity] = stamp.Add(time.Second).Format(time.RFC3339)
	assert.True(t, shouldRun(ann, time.Hour, stamp.Add(time.Second)), "a newer bump must revive a reclaimed peer")
}

func TestReclaimEligibility(t *testing.T) {
	now := time.Now().UTC()
	idle := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }

	cases := []struct {
		name        string
		annotations map[string]string
		timeout     time.Duration
		eligible    bool
	}{
		{"unattended and past the floor", map[string]string{annLastActivity: idle(10 * time.Minute)}, time.Hour, true},
		{"inside the idle floor", map[string]string{annLastActivity: idle(time.Minute)}, time.Hour, false},
		{"never-hibernate declares always run", map[string]string{annLastActivity: idle(time.Hour)}, 0, false},
		{"attached session", map[string]string{annLastActivity: idle(10 * time.Minute), annActiveSession: "true"}, time.Hour, false},
		{"waiting on its sub-agents", map[string]string{annLastActivity: idle(10 * time.Minute), annInvocationsActive: "true"}, time.Hour, false},
		{"invocation target with a blocked driver", map[string]string{annLastActivity: idle(10 * time.Minute), annSweepable: "true"}, time.Hour, false},
		{"already hard-stopped", map[string]string{annLastActivity: idle(10 * time.Minute), annStopRequested: "now"}, time.Hour, false},
		{"no activity stamp fails open", map[string]string{}, time.Hour, false},
		{"unparseable stamp fails open", map[string]string{annLastActivity: "not-a-time"}, time.Hour, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, ok := reclaimEligible(&apiv1.Agent{ObjectMeta: metav1.ObjectMeta{Annotations: tc.annotations}}, tc.timeout, now, reclaimIdleFloor)
			assert.Equal(t, tc.eligible, ok)
		})
	}
}

// TEST_SCENARIO: a reclaim puts an awake idle agent to sleep after the agent's own reconcile read it, so that pass still reads the agent as one that should run. The pass must not record the agent up again over the reclaim, on its own gateway or on its owner gateway alike, or its next pass reads the record and starts the machine the reclaim stopped.
func TestAReclaimDuringAPassKeepsTheAgentAsleep(t *testing.T) {
	for name, setup := range map[string]func(t *testing.T) (*AgentReconciler, *fakeNode, *apiv1.Agent){
		"own gateway": func(t *testing.T) (*AgentReconciler, *fakeNode, *apiv1.Agent) {
			agent := vmAgentCR()
			r, node, _ := setupVMReconciler(t, agent)
			require.NoError(t, r.Reconcile(context.Background(), agent))
			return r, node, agent
		},
		"owner gateway": servedVMReconciler,
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			r, node, _ := setup(t)
			setAgentActivity(t, r, "my-agent", 4*time.Minute)
			stale := getAgent(t, r, "my-agent")
			require.True(t, node.spec("my-agent").Running)

			freed, err := r.hibernateReclaimed(ctx, []reclaimCandidate{{name: "my-agent", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
			require.NoError(t, err)
			require.Equal(t, 1, freed)

			require.NoError(t, r.Reconcile(ctx, stale))
			up, err := r.gatewayDesiredUp(ctx, "my-agent")
			require.NoError(t, err)
			assert.False(t, up, "the pass that read the agent before the reclaim recorded it up again")

			require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
			assert.False(t, node.spec("my-agent").Running, "the next pass started the machine the reclaim stopped")
		})
	}
}

// TEST_SCENARIO: the pass read an Agent that never sleeps, and its Environment gave it a finite timeout before a reclaim put it to sleep. The timeout the pass weighs the reclaim against is the live one, or the read's "never" would record the agent up again.
func TestAReclaimDuringAPassWeighsTheLiveTimeout(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	stale := getAgent(t, r, "my-agent")
	stale.Spec.HibernationTimeout = &metav1.Duration{}
	_, err := r.hibernateReclaimed(ctx, []reclaimCandidate{{name: "my-agent", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
	require.NoError(t, err)

	require.NoError(t, r.Reconcile(ctx, stale))
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	assert.False(t, node.spec("my-agent").Running)
}

// TEST_SCENARIO: a reclaim put an agent to sleep, and its owner then kept it awake, so its machine runs and its record is up under the reclaim's stamp. The owner switches back to sleeping when idle without new activity: the stamp is old, and the up record is what says something woke the agent since, so a pass keeps the machine up and leaves its next sleep to the idle checker.
func TestAKeepAwakeToggledBackAfterAReclaimKeepsTheMachineUp(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	reclaimForTest(t, r)

	editAgent(t, r.dynamic, "my-agent", func(live *unstructured.Unstructured) {
		require.NoError(t, unstructured.SetNestedField(live.Object, "0s", "spec", "hibernationTimeout"))
	})
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	up, err := r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	require.True(t, up, "keeping the agent awake recorded it up")
	require.True(t, node.spec("my-agent").Running, "keeping the agent awake restarted its machine")

	editAgent(t, r.dynamic, "my-agent", func(live *unstructured.Unstructured) {
		require.NoError(t, unstructured.SetNestedField(live.Object, "300s", "spec", "hibernationTimeout"))
	})
	before := len(node.ensures())
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	for _, spec := range node.ensures()[before:] {
		assert.True(t, spec.Running, "the pass stopped the machine keeping the agent awake had restarted")
	}
	up, err = r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	assert.True(t, up, "the pass recorded the agent down under the reclaim's old stamp")
	assert.True(t, node.spec("my-agent").Running)
}

// TEST_SCENARIO: a reclaimed agent kept awake through a parked storage-full retry has its start admitted by the runner, and the owner switches back to sleeping when idle before the pass writes its gateway. The pass decided to run on its own read under the stamp it read, so the record still down does not hold it: the admitted start's gateway is recorded up, and the next pass leaves the boot alone.
func TestAnAdmittedRetryOfAReclaimedAgentKeepsItsGatewayWhenKeepAwakeTurnsOff(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	reclaimForTest(t, r)

	editAgent(t, r.dynamic, "my-agent", func(live *unstructured.Unstructured) {
		require.NoError(t, unstructured.SetNestedField(live.Object, "0s", "spec", "hibernationTimeout"))
	})
	stale := getAgent(t, r, "my-agent")
	stale.Status.Conditions = []metav1.Condition{{Type: apiv1.ConditionReady, Status: metav1.ConditionFalse, Reason: vmrunner.ReasonStorageFull}}
	editAgent(t, r.dynamic, "my-agent", func(live *unstructured.Unstructured) {
		require.NoError(t, unstructured.SetNestedField(live.Object, "300s", "spec", "hibernationTimeout"))
	})

	require.NoError(t, r.Reconcile(ctx, stale))
	require.True(t, node.spec("my-agent").Running, "the runner admitted the parked retry")
	up, err := r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	assert.True(t, up, "the pass suppressed the gateway of the start the runner admitted")

	before := len(node.ensures())
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	for _, spec := range node.ensures()[before:] {
		assert.True(t, spec.Running, "the next pass stopped the admitted boot")
	}
}

// TEST_SCENARIO: a Schedule fire rotates the activity token, so a running agent's projected reclaim stamp disappears, and a declined precheck restores it. A pass that read during the fire read fresh activity and no stamp, and the stamp it finds is older than that activity: no reclaim landed during it, so the pass sends no stop over the up record.
func TestARestoredOldReclaimStampIsNoReclaimDuringThePass(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	reclaimForTest(t, r)

	editAgent(t, r.dynamic, "my-agent", func(live *unstructured.Unstructured) {
		require.NoError(t, unstructured.SetNestedField(live.Object, "0s", "spec", "hibernationTimeout"))
	})
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	up, err := r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	require.True(t, up, "keeping the agent awake recorded it up")
	require.True(t, node.spec("my-agent").Running, "keeping the agent awake restarted its machine")
	editAgent(t, r.dynamic, "my-agent", func(live *unstructured.Unstructured) {
		require.NoError(t, unstructured.SetNestedField(live.Object, "300s", "spec", "hibernationTimeout"))
	})

	stale := getAgent(t, r, "my-agent")
	stamped, err := time.Parse(time.RFC3339, stale.Annotations[annReclaimedAt])
	require.NoError(t, err)
	delete(stale.Annotations, annReclaimedAt)
	stale.Annotations[annLastActivity] = stamped.Add(2 * time.Second).UTC().Format(time.RFC3339)
	before := len(node.ensures())

	require.NoError(t, r.Reconcile(ctx, stale))
	for _, spec := range node.ensures()[before:] {
		assert.True(t, spec.Running, "the pass stopped the machine over a stamp older than the activity it read")
	}
	up, err = r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	assert.True(t, up, "the pass recorded the agent down over a stamp older than the activity it read")
}

// TEST_SCENARIO: activity newer than the reclaim wakes the agent, so a pass that read it before both still records it up.
func TestAWakeAfterAReclaimRecordsTheAgentUp(t *testing.T) {
	ctx := context.Background()
	r, node, _ := servedVMReconciler(t)
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	stale := getAgent(t, r, "my-agent")
	_, err := r.hibernateReclaimed(ctx, []reclaimCandidate{{name: "my-agent", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
	require.NoError(t, err)
	patchAgentAnn(t, r, "my-agent", map[string]any{annLastActivity: time.Now().Add(time.Second).UTC().Format(time.RFC3339)})

	require.NoError(t, r.Reconcile(ctx, stale))
	up, err := r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	assert.True(t, up)
	assert.True(t, node.spec("my-agent").Running)
}

// TEST_SCENARIO: a parked start asks the runner before it records anything, so a reclaim that landed since the pass read the agent is found at the runner call: the pass asks for the machine stopped rather than start one that could be refused and reclaim another agent for it, counts no machine for it, and publishes the agent hibernated rather than the readiness of a start it no longer makes.
func TestAReclaimBeforeTheRunnerCallAsksForTheMachineStopped(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	stale := getAgent(t, r, "my-agent")
	stale.Status.Conditions = []metav1.Condition{{Type: apiv1.ConditionReady, Status: metav1.ConditionFalse, Reason: apiv1.ReasonAwaitingMemory}}
	_, err := r.hibernateReclaimed(ctx, []reclaimCandidate{{name: "my-agent", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
	require.NoError(t, err)

	before := len(node.ensures())
	require.NoError(t, r.Reconcile(ctx, stale))
	for _, spec := range node.ensures()[before:] {
		assert.False(t, spec.Running, "the pass asked the runner to start the machine the reclaim stopped")
	}
	counted, _ := r.vmRunning.Load("my-agent")
	assert.NotEqual(t, true, counted, "the pass counted the machine the reclaim stopped as running")
	assert.Equal(t, apiv1.ReasonHibernated, readyCondition(t, r, "my-agent").Reason)
}

// TEST_SCENARIO: a reclaim can land after the pass asked the runner and before it moves the agent onto its owner gateway. The move carries over the agent's own gateway, which the reclaim took down, rather than record up the pass's stale decision.
func TestAMoveAfterAReclaimRecordsTheAgentDown(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	stale := getAgent(t, r, "my-agent")
	_, err := r.hibernateReclaimed(ctx, []reclaimCandidate{{name: "my-agent", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
	require.NoError(t, err)
	serveOwnerGateway(t, r)
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	_, moved, err := r.servedDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	require.False(t, moved, "the asleep agent's own pass did not move it onto a gateway at zero")
	// TEST_SCENARIO: an awake sibling keeps the owner gateway up.
	peerVMAgent(t, r, "sibling", "2Gi", "20Gi", true)
	_, err = r.client.CoreV1().Services("test-agents").Create(ctx, &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName("sibling"), Namespace: "test-agents", Labels: map[string]string{LabelRole: RoleGateway, LabelAgent: "sibling"}},
		Spec:       corev1.ServiceSpec{ClusterIP: "10.43.0.99"},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.scaleOwnerGateway(ctx, testOwner, 1))

	movedOn, err := r.moveOntoOwnerGateway(ctx, testOwner, stale, true)
	require.NoError(t, err)
	require.True(t, movedOn, "the agent moved onto its owner gateway")
	up, ok, err := r.servedDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	require.True(t, ok)
	assert.False(t, up)
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	assert.False(t, node.spec("my-agent").Running)
}

func reclaimForTest(t *testing.T, r *AgentReconciler) {
	t.Helper()
	freed, err := r.hibernateReclaimed(context.Background(), []reclaimCandidate{{name: "my-agent", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
	require.NoError(t, err)
	require.Equal(t, 1, freed)
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent store that runs a hook once, after the first status write that follows `armed`, so a test can land a reclaim between a pass's gateway write and its runner call.
type statusHookedBackend struct {
	AgentBackend
	armed func() bool
	fired atomic.Bool
	after func()
}

func (b *statusHookedBackend) UpdateStatus(ctx context.Context, name string, mutate func(*apiv1.AgentStatus)) error {
	err := b.AgentBackend.UpdateStatus(ctx, name, mutate)
	if b.armed() && b.fired.CompareAndSwap(false, true) {
		b.after()
	}
	return err
}

// TEST_SCENARIO: a reclaim lands after the pass scaled the agent's own gateway up and before its runner call, here right after the pass published the gateway pod ready. The runner call, under the lock the reclaim took, asks for the machine stopped, and the pass publishes the agent hibernated rather than the readiness of the start it no longer makes.
func TestAReclaimAfterTheGatewayWakeLeavesTheAgentHibernated(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	_, err := r.client.CoreV1().Pods("test-agents").Create(ctx, &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName("my-agent") + "-0", Namespace: "test-agents"},
		Status:     corev1.PodStatus{Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	stale := getAgent(t, r, "my-agent")
	gen := stale.Generation
	stale.Status.ObservedGeneration = gen
	stale.Status.Conditions = []metav1.Condition{
		{Type: apiv1.ConditionAgentPodReady, Status: metav1.ConditionTrue, Reason: "PodReady", ObservedGeneration: gen},
		{Type: apiv1.ConditionReconciled, Status: metav1.ConditionTrue, Reason: "Reconciled", ObservedGeneration: gen},
		{Type: apiv1.ConditionGatewayPodReady, Status: metav1.ConditionFalse, Reason: "PodNotReady", ObservedGeneration: gen},
		{Type: apiv1.ConditionReady, Status: metav1.ConditionFalse, Reason: "PodsNotReady", ObservedGeneration: gen},
	}
	var inPass atomic.Bool
	r.backend = &statusHookedBackend{AgentBackend: r.backend, armed: inPass.Load, after: func() { reclaimForTest(t, r) }}
	before := len(node.ensures())

	inPass.Store(true)
	require.NoError(t, r.Reconcile(ctx, stale))
	require.True(t, reclaimedAgent(t, r, "my-agent"), "the reclaim landed during the pass")
	for _, spec := range node.ensures()[before:] {
		assert.False(t, spec.Running, "the pass asked the runner to start the machine the reclaim stopped")
	}
	assert.Equal(t, apiv1.ReasonHibernated, readyCondition(t, r, "my-agent").Reason)
}

// TEST_SCENARIO: the pass that the reclaim's stamp queued reads the stamp, but reads the agent's gateway record before the reclaim took it down, so it would keep the machine up for a record that is no longer there. The runner call reads the record again under the lock and asks for the machine stopped.
func TestAPassThatReadTheRecordBeforeTheReclaimStopsTheMachine(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	reclaimForTest(t, r)
	var stale atomic.Bool
	stale.Store(true)
	r.client.(*fake.Clientset).PrependReactor("get", "statefulsets", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if a.(k8stesting.GetAction).GetName() != GatewayName("my-agent") || !stale.CompareAndSwap(true, false) {
			return false, nil, nil
		}
		one := int32(1)
		return true, &appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{Name: GatewayName("my-agent"), Namespace: "test-agents"}, Spec: appsv1.StatefulSetSpec{Replicas: &one}}, nil
	})
	before := len(node.ensures())

	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	require.False(t, stale.Load(), "the pass read the record from before the reclaim")
	for _, spec := range node.ensures()[before:] {
		assert.False(t, spec.Running, "the pass asked the runner to start the machine the reclaim stopped")
	}
}

// TEST_SCENARIO: an Agent deleted after the pass read it ends the pass quietly at the gateway's live read, as it does at the runner call.
func TestAPassForAnAgentDeletedSinceItsReadEndsQuietly(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	stale := getAgent(t, r, "my-agent")
	require.NoError(t, r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Delete(ctx, "my-agent", metav1.DeleteOptions{}))

	assert.NoError(t, r.Reconcile(ctx, stale))
}

// TEST_SCENARIO: a reclaim stamped the agent and stopped its machine, but its write of the record down failed, so the record still reads up. A pass that read the agent before the stamp still keeps the machine stopped: the stamp it never saw is the reclaim, whatever the record says. A later pass that reads the stamp and the up record is a reclaim whose down-write failed on a pass of its own, which this test does not cover.
func TestAReclaimWhoseRecordWriteFailedStillKeepsTheMachineStopped(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	setAgentActivity(t, r, "my-agent", 4*time.Minute)
	stale := getAgent(t, r, "my-agent")
	live, err := r.backend.Get(ctx, "my-agent")
	require.NoError(t, err)
	require.NoError(t, r.stampAnnotation(ctx, "my-agent", annReclaimedAt, time.Now().UTC().Format(time.RFC3339Nano), live.GetResourceVersion()))
	require.NoError(t, r.HaltMachine(ctx, testOwner, "my-agent"))
	up, err := r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	require.True(t, up, "the record still reads up")
	before := len(node.ensures())

	require.NoError(t, r.Reconcile(ctx, stale))
	for _, spec := range node.ensures()[before:] {
		assert.False(t, spec.Running, "a pass started the machine the reclaim stopped")
	}
}

// TEST_SCENARIO: a reclaim left its stamp on an Agent that still asks to run — an attached session, or a timeout that never sleeps — so a pass that read it earlier must not read the stamp as a sleep: the runner check keeps the start and the agent is recorded up.
func TestAReclaimStampOnAnAgentThatStillAsksToRunKeepsItUp(t *testing.T) {
	for name, still := range map[string]func(*unstructured.Unstructured){
		"attached session": func(live *unstructured.Unstructured) {
			ann := live.GetAnnotations()
			ann[annActiveSession] = "true"
			live.SetAnnotations(ann)
		},
		"never sleeps": func(live *unstructured.Unstructured) {
			require.NoError(t, unstructured.SetNestedField(live.Object, "0s", "spec", "hibernationTimeout"))
		},
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			agent := vmAgentCR()
			r, node, _ := setupVMReconciler(t, agent)
			stale := getAgent(t, r, "my-agent")
			editAgent(t, r.dynamic, "my-agent", func(live *unstructured.Unstructured) {
				still(live)
				ann := live.GetAnnotations()
				ann[annLastActivity] = rfc3339Ago(4 * time.Minute)
				ann[annReclaimedAt] = time.Now().UTC().Format(time.RFC3339)
				live.SetAnnotations(ann)
			})

			require.NoError(t, r.Reconcile(ctx, stale))
			up, err := r.gatewayDesiredUp(ctx, "my-agent")
			require.NoError(t, err)
			assert.True(t, up, "the pass scaled the gateway down on a stamp the live Agent outlives")
			assert.True(t, node.spec("my-agent").Running, "the pass stopped a machine its live Agent still asks to keep")
		})
	}
}

// TEST_SCENARIO: nothing reclaimed the agent, but its idle deadline lapsed between the pass's read and its runner call. What an idle deadline asks is the idle checker's to record down, so the start this pass's read admitted still runs and its gateway is recorded up.
func TestAnIdleDeadlineThatLapsesDuringAPassStillRecordsTheGatewayUp(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	stale := getAgent(t, r, "my-agent")
	setAgentActivity(t, r, "my-agent", 2*time.Hour)

	require.NoError(t, r.Reconcile(ctx, stale))
	up, err := r.gatewayDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	assert.True(t, up, "the pass scaled the gateway down on an idle deadline the idle checker owns")
	assert.True(t, node.spec("my-agent").Running, "the pass stopped the machine its start was admitted for")
}

// TEST_SCENARIO: a reclaim of several agents stamps each victim at its own turn, so a pass that read activity after the batch began still finds that victim's stamp newer than what it read.
func TestABatchReclaimStampsEachVictimAtItsOwnTurn(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	start := time.Now().UTC()
	ticks := 0
	r.clock = func() time.Time {
		ticks++
		return start.Add(time.Duration(ticks-1) * time.Minute)
	}
	for _, name := range []string{"first", "second"} {
		peerVMAgent(t, r, name, "2Gi", "20Gi", true)
		setAgentActivity(t, r, name, 10*time.Minute)
	}

	freed, err := r.hibernateReclaimed(ctx, []reclaimCandidate{{name: "first", vmMiB: 1024}, {name: "second", vmMiB: 1024}}, testOwner, "other", "reclaimed for a test")
	require.NoError(t, err)
	require.Equal(t, 2, freed)

	first, err := time.Parse(time.RFC3339Nano, getAgent(t, r, "first").Annotations[annReclaimedAt])
	require.NoError(t, err)
	second, err := time.Parse(time.RFC3339Nano, getAgent(t, r, "second").Annotations[annReclaimedAt])
	require.NoError(t, err)
	assert.True(t, second.After(first), "the second victim kept the stamp the batch began with")
}
