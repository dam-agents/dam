// TEST_OVERVIEW: an owner's runner is stopped while nobody uses it — its machines stopped and its agents asleep for `idleScaleDown` — and woken again by the first machine that should run. A scaled-down runner is left alone by everything that is not a start: a hibernated agent's reconcile, the orphan sweep while the owner has agents, the rollout sweep. Its wake writes the pod the controller renders now, sized for the demand and preferring the node it last ran on, because a pod created later boots the install's request and reschedules blindly.
package reconciler

import (
	"context"
	"errors"
	"net"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	dynfake "k8s.io/client-go/dynamic/fake"
	corelisters "k8s.io/client-go/listers/core/v1"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

func scaleRunnerToZero(t *testing.T, r *AgentReconciler) {
	t.Helper()
	editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		if dep.Annotations == nil {
			dep.Annotations = map[string]string{}
		}
		dep.Spec.Replicas = new(int32(0))
		dep.Annotations[annRunnerScaledDownAt] = time.Now().UTC().Format(time.RFC3339)
	})
}

// UNIT_BOUNDARY_DESCRIPTION: a cluster with no csi-addons answers a ReclaimSpaceJob with NotFound, since it serves no such resource.
func withoutCSIAddons(r *AgentReconciler) {
	r.dynamic.(*dynfake.FakeDynamicClient).PrependReactor("*", "reclaimspacejobs", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, k8serrors.NewNotFound(reclaimSpaceJobGVR.GroupResource(), "")
	})
}

func runnerTrimJob(t *testing.T, r *AgentReconciler) (*unstructured.Unstructured, error) {
	t.Helper()
	return r.dynamic.Resource(reclaimSpaceJobGVR).Namespace("test-agents").Get(context.Background(), r.runnerName(testOwner)+"-trim", metav1.GetOptions{})
}

// UNIT_BOUNDARY_DESCRIPTION: what csi-addons writes on a job: its creation time, which the fake client does not set, and the result once it ended.
func settleRunnerTrimJob(t *testing.T, r *AgentReconciler, created time.Time, result string) {
	t.Helper()
	job, err := runnerTrimJob(t, r)
	require.NoError(t, err)
	job.SetCreationTimestamp(metav1.NewTime(created))
	if result != "" {
		require.NoError(t, unstructured.SetNestedField(job.Object, result, "status", "result"))
	}
	_, err = r.dynamic.Resource(reclaimSpaceJobGVR).Namespace("test-agents").Update(context.Background(), job, metav1.UpdateOptions{})
	require.NoError(t, err)
}

func runnerReplicas(t *testing.T, r *AgentReconciler) int32 {
	t.Helper()
	dep := runnerDep(t, r, testOwner)
	if dep.Spec.Replicas == nil {
		return 1
	}
	return *dep.Spec.Replicas
}

// TEST_SCENARIO: every agent of the owner is asleep, its newest activity is older than `idleScaleDown`, and the runner reports every machine stopped. The runner's pod is then the only thing the owner still costs, so it is scaled to zero, the node it ran on is recorded for the wake, and what holds the machines — the claim, the credentials, the Service — stays.
func TestAnIdleOwnersRunnerIsScaledToZero(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)
	withoutCSIAddons(r)
	runnerPod(t, r, "1Gi", "8Gi")
	client, err := r.runnerFor(ctx, testOwner)
	require.NoError(t, err)

	left := r.scaleDownIdleRunner(ctx, testOwner, client)

	assert.Zero(t, left, "an owner that just went idle is not due to come back")
	dep := runnerDep(t, r, testOwner)
	require.NotNil(t, dep.Spec.Replicas)
	assert.Equal(t, int32(0), *dep.Spec.Replicas)
	assert.Equal(t, "kvm-1", dep.Annotations[annRunnerLastNode], "the node the runner ran on is kept for the wake")
	assert.NotEmpty(t, dep.Annotations[annRunnerScaledDownAt])
}

// TEST_SCENARIO: the claim is trimmed while the idle runner's pod still mounts it, and only then is the pod scaled away: a claim nothing mounts cannot be trimmed, so the blocks the guests freed would stay on the storage under it for as long as the owner stays away. The scale-down waits for the job's result, scales down on a failed trim as on a good one, and removes the job it read.
func TestAnIdleOwnersClaimIsTrimmedBeforeTheRunnerScalesToZero(t *testing.T) {
	for _, result := range []string{"Succeeded", "Failed"} {
		t.Run(result, func(t *testing.T) {
			ctx := context.Background()
			agent := vmAgentCR()
			agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
			r, _, _ := setupVMReconciler(t, agent)
			r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)
			client, err := r.runnerFor(ctx, testOwner)
			require.NoError(t, err)

			assert.Equal(t, runnerTrimPoll, r.scaleDownIdleRunner(ctx, testOwner, client))

			assert.Equal(t, int32(1), runnerReplicas(t, r), "the pod went before its claim was trimmed")
			job, err := runnerTrimJob(t, r)
			require.NoError(t, err)
			target, _, _ := unstructured.NestedString(job.Object, "spec", "target", "persistentVolumeClaim")
			assert.Equal(t, r.runnerName(testOwner), target, "the job trims another claim than the runner's")
			require.Len(t, job.GetOwnerReferences(), 1)
			assert.Equal(t, runnerDep(t, r, testOwner).Name, job.GetOwnerReferences()[0].Name, "a deleted runner would leave its trim job behind")

			settleRunnerTrimJob(t, r, time.Now(), "")
			assert.Equal(t, runnerTrimPoll, r.scaleDownIdleRunner(ctx, testOwner, client), "a trim still running was not waited for")
			assert.Equal(t, int32(1), runnerReplicas(t, r))

			settleRunnerTrimJob(t, r, time.Now(), result)
			assert.Zero(t, r.scaleDownIdleRunner(ctx, testOwner, client))
			assert.Equal(t, int32(0), runnerReplicas(t, r))
			_, err = runnerTrimJob(t, r)
			assert.True(t, k8serrors.IsNotFound(err), "the finished job was kept: %v", err)
		})
	}
}

// TEST_SCENARIO: a trim that does not end keeps no pod up past runnerTrimWait, and a trim job left from before the owner's last activity is not taken as this scale-down's trim, since the owner freed blocks after it ran.
func TestARunnerTrimIsBoundedAndFresh(t *testing.T) {
	setup := func(t *testing.T) (*AgentReconciler, *vmrunner.Client) {
		agent := vmAgentCR()
		agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
		r, _, _ := setupVMReconciler(t, agent)
		r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)
		client, err := r.runnerFor(context.Background(), testOwner)
		require.NoError(t, err)
		require.Equal(t, runnerTrimPoll, r.scaleDownIdleRunner(context.Background(), testOwner, client))
		return r, client
	}
	t.Run("a trim past the wait", func(t *testing.T) {
		r, client := setup(t)
		settleRunnerTrimJob(t, r, time.Now().Add(-runnerTrimWait-time.Second), "")
		assert.Zero(t, r.scaleDownIdleRunner(context.Background(), testOwner, client))
		assert.Equal(t, int32(0), runnerReplicas(t, r))
	})
	t.Run("a trim from before the last activity", func(t *testing.T) {
		r, client := setup(t)
		settleRunnerTrimJob(t, r, time.Now().Add(-50*time.Hour), "Succeeded")
		assert.Equal(t, runnerTrimPoll, r.scaleDownIdleRunner(context.Background(), testOwner, client))
		assert.Equal(t, int32(1), runnerReplicas(t, r), "an old trim let the runner scale down")
		_, err := runnerTrimJob(t, r)
		assert.True(t, k8serrors.IsNotFound(err), "the old job was kept: %v", err)
		assert.Equal(t, runnerTrimPoll, r.scaleDownIdleRunner(context.Background(), testOwner, client), "no new trim was started")
		_, err = runnerTrimJob(t, r)
		assert.NoError(t, err)
	})
}

// TEST_SCENARIO: the sweep is often what finds an owner idle, and it runs every ten minutes. When it starts the trim, it asks one of the owner's agents to be reconciled when the trim is due, since that reconcile is what scales the runner down once the trim has ended, seconds later rather than at the next sweep.
func TestTheSweepLooksAgainWhenItsTrimIsDue(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
	r, _, requeues := setupVMReconciler(t, agent)
	r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)

	r.ReconcileOrphanMachines(ctx)

	_, err := runnerTrimJob(t, r)
	require.NoError(t, err, "the sweep started no trim")
	assert.Contains(t, requeues.all(), runnerTrimPoll, "nothing looks at the trim again before the next sweep")
	assert.Equal(t, int32(1), runnerReplicas(t, r))
}

// TEST_SCENARIO: an owner whose idle time runs out between two sweeps has its runner looked at again when it does, through one of its vm agents, rather than up to a whole sweep later: the drift pass visits a hibernated agent too seldom to stand in for the timer. An Agent still on the container backend sorts first here, and its reconcile is refused before it reaches the runner, so the timer is never set on it.
func TestTheSweepLooksAgainWhenTheIdleTimeRunsOut(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	agent.Annotations[annLastActivity] = time.Now().Add(-48*time.Hour + 3*time.Minute).UTC().Format(time.RFC3339)
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)
	legacy := agentCR()
	legacy.Name, legacy.UID, legacy.Spec.Backend = "a-container-agent", "legacy-uid", nil
	legacy.Labels = map[string]string{envoyOwnerLabel: testOwner}
	createAgents(t, r, legacy)
	type requeue struct {
		name  string
		after time.Duration
	}
	var requeues []requeue
	r.WithRequeue(t.Context(), func(name string, after time.Duration) { requeues = append(requeues, requeue{name, after}) })

	r.ReconcileOrphanMachines(ctx)

	require.Len(t, requeues, 1, "the sweep set no timer for the scale-down due before the next sweep")
	assert.Equal(t, "my-agent", requeues[0].name)
	assert.InDelta(t, 3*time.Minute, requeues[0].after, float64(5*time.Second))
	assert.Equal(t, int32(1), runnerReplicas(t, r))
}

// TEST_SCENARIO: a trim job left from an earlier idle spell must be removed before a new trim starts. A removal the controller is refused, or one that has not ended within runnerTrimWait, would otherwise keep the pod up forever, so the runner scales down untrimmed.
func TestAnOldTrimThatCannotBeRemovedDoesNotHoldTheRunner(t *testing.T) {
	for _, tc := range []struct {
		name    string
		arrange func(t *testing.T, r *AgentReconciler)
	}{{
		name: "the removal is refused",
		arrange: func(t *testing.T, r *AgentReconciler) {
			r.dynamic.(*dynfake.FakeDynamicClient).PrependReactor("delete", "reclaimspacejobs", func(k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, k8serrors.NewForbidden(reclaimSpaceJobGVR.GroupResource(), "", errors.New("no RBAC"))
			})
		},
	}, {
		name: "the removal has not ended",
		arrange: func(t *testing.T, r *AgentReconciler) {
			job, err := runnerTrimJob(t, r)
			require.NoError(t, err)
			deleting := metav1.NewTime(time.Now().Add(-runnerTrimWait - time.Second))
			job.SetDeletionTimestamp(&deleting)
			_, err = r.dynamic.Resource(reclaimSpaceJobGVR).Namespace("test-agents").Update(context.Background(), job, metav1.UpdateOptions{})
			require.NoError(t, err)
		},
	}} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			agent := vmAgentCR()
			agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
			r, _, _ := setupVMReconciler(t, agent)
			r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)
			client, err := r.runnerFor(ctx, testOwner)
			require.NoError(t, err)
			require.Equal(t, runnerTrimPoll, r.scaleDownIdleRunner(ctx, testOwner, client))
			settleRunnerTrimJob(t, r, time.Now().Add(-50*time.Hour), "Succeeded")
			tc.arrange(t, r)

			assert.Zero(t, r.scaleDownIdleRunner(ctx, testOwner, client))
			assert.Equal(t, int32(0), runnerReplicas(t, r))
		})
	}
}

// TEST_SCENARIO: scaling a runner down is only ever the idle case, and every one of these is not it: an install that turned the threshold off, an agent that should run, an agent active inside the threshold, a machine still running, a roll or a hand-off in flight, and the host runner, which is one process for the whole install.
func TestNothingButAnIdleOwnerScalesTheRunnerDown(t *testing.T) {
	type fixture struct {
		name    string
		agent   func(*apiv1.Agent)
		arrange func(t *testing.T, r *AgentReconciler, node *fakeNode)
		waiting bool
	}
	cases := []fixture{{
		name: "threshold off",
		arrange: func(t *testing.T, r *AgentReconciler, _ *fakeNode) {
			r.config.VM.Runner.IdleScaleDown = 0
		},
	}, {
		name: "an agent that should run",
		arrange: func(t *testing.T, r *AgentReconciler, _ *fakeNode) {
			r.vmRunning.Store("my-agent", true)
		},
	}, {
		name: "activity inside the threshold",
		agent: func(agent *apiv1.Agent) {
			agent.Annotations[annLastActivity] = time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
		},
		waiting: true,
	}, {
		name: "a machine still running",
		arrange: func(t *testing.T, _ *AgentReconciler, node *fakeNode) {
			node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning})
		},
	}, {
		name: "a roll in flight",
		arrange: func(t *testing.T, r *AgentReconciler, _ *fakeNode) {
			editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
				if dep.Annotations == nil {
					dep.Annotations = map[string]string{}
				}
				dep.Annotations[annRunnerRolledAt] = time.Now().UTC().Format(time.RFC3339)
			})
		},
	}, {
		name: "a hand-off in flight",
		arrange: func(t *testing.T, r *AgentReconciler, _ *fakeNode) {
			editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
				if dep.Annotations == nil {
					dep.Annotations = map[string]string{}
				}
				dep.Annotations[annRunnerHandoffAt] = time.Now().UTC().Format(time.RFC3339)
			})
		},
	}, {
		name: "an old agent the owner just put to sleep, whose activity stamp the sleep reset to the epoch",
		agent: func(agent *apiv1.Agent) {
			agent.CreationTimestamp = metav1.NewTime(time.Now().Add(-30 * 24 * time.Hour))
			agent.Annotations[annLastActivity] = "1970-01-01T00:00:00Z"
			agent.Annotations[annMachineDown] = time.Now().Add(-time.Minute).UTC().Format(time.RFC3339Nano)
		},
		waiting: true,
	}, {
		name: "a stalled hand-off, whose release a fresh pod would boot",
		arrange: func(t *testing.T, r *AgentReconciler, _ *fakeNode) {
			editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
				if dep.Annotations == nil {
					dep.Annotations = map[string]string{}
				}
				dep.Annotations[annRunnerHandoffStalled] = "the release exited right after it took over"
			})
		},
	}, {
		name: "a machine no agent names, a deleted agent's disk still to remove",
		arrange: func(t *testing.T, _ *AgentReconciler, node *fakeNode) {
			node.set("deleted-agent", vmrunner.MachineStatus{State: vmrunner.StateStopped})
		},
	}}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			agent := vmAgentCR()
			agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
			if tc.agent != nil {
				tc.agent(agent)
			}
			r, node, _ := setupVMReconciler(t, agent)
			r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)
			if tc.arrange != nil {
				tc.arrange(t, r, node)
			}
			client, err := r.runnerFor(ctx, testOwner)
			require.NoError(t, err)

			left := r.scaleDownIdleRunner(ctx, testOwner, client)

			if tc.waiting {
				assert.Positive(t, left, "the time left until the owner is idle was not answered")
				assert.LessOrEqual(t, left, 48*time.Hour)
			} else {
				assert.Zero(t, left)
			}
			assert.Equal(t, int32(1), runnerReplicas(t, r), "the runner was scaled down")
		})
	}
	t.Run("the host runner", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
		r, _, _ := setupVMReconciler(t, agent)
		r.config.VM.Runner.IdleScaleDown = config.Duration(48 * time.Hour)
		owned := runnerDep(t, r, testOwner)
		client, err := r.runnerFor(ctx, testOwner)
		require.NoError(t, err)
		r.config.VM.Runner.HostAddress = "192.168.5.2"

		assert.Zero(t, r.scaleDownIdleRunner(ctx, "owner-1", client))
		after, err := r.client.AppsV1().Deployments("test-agents").Get(ctx, owned.Name, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Nil(t, after.Spec.Replicas, "a host runner serves every owner and has no pod to scale")
	})
}

// TEST_SCENARIO: the owner's agents are asleep and the runner is scaled down, and one of them reconciles anyway — the health poll, a status write of its own. Its machine is stopped because the runner is down, so reading the runner would cost a dial to a Service with no endpoint behind it; the reconcile reports the machine stopped and leaves the pod down.
func TestAHibernatedAgentLeavesAScaledDownRunnerAlone(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	agent.Annotations[annLastActivity] = time.Now().Add(-49 * time.Hour).UTC().Format(time.RFC3339)
	r, node, _ := setupVMReconciler(t, agent)
	scaleRunnerToZero(t, r)

	runs := false
	st, reached, _, err := r.reconcileVMAgent(ctx, agent, metav1.OwnerReference{}, "10.96.42.42", &runs, false, nil)

	require.NoError(t, err)
	assert.True(t, reached, "nothing was asked of the runner, so nothing failed")
	assert.Equal(t, vmrunner.StateStopped, st.State)
	assert.Empty(t, node.ensures(), "the runner was asked to ensure a machine while it is scaled down")
	node.mu.Lock()
	reads := node.statusReads + node.usageReads
	node.mu.Unlock()
	assert.Zero(t, reads, "the runner was dialled with no pod behind it")
	assert.Equal(t, int32(0), runnerReplicas(t, r), "a hibernated agent scaled its owner's runner up")
}

// TEST_SCENARIO: an agent wakes while its owner's runner is scaled down. The pod is written at once with what the controller renders now — nothing is running that a roll could reboot — sized for the demand rather than the install's request, and preferring the node the runner last ran on, so the wake does not wait for a resize or for a cold node's image cache. The roll and hand-off marks a scaled-down runner may still carry are cleared, since the pod that starts is the pod the controller wants.
func TestAWakingAgentScalesTheScaledDownRunnerUp(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	r.config.VM.Runner.Resources = &corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("32Mi")},
		Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")},
	}
	editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		dep.Spec.Replicas = new(int32(0))
		dep.Annotations[annRunnerScaledDownAt] = time.Now().UTC().Format(time.RFC3339)
		dep.Annotations[annRunnerRolledAt] = time.Now().UTC().Format(time.RFC3339)
		dep.Annotations[annRunnerHandoffAt] = time.Now().UTC().Format(time.RFC3339)
		dep.Annotations[annRunnerLastNode] = "kvm-1"
	})
	agent.Annotations[annLastActivity] = time.Now().UTC().Format(time.RFC3339)

	require.NoError(t, r.Reconcile(ctx, agent))

	dep := runnerDep(t, r, testOwner)
	require.NotNil(t, dep.Spec.Replicas)
	assert.Equal(t, int32(1), *dep.Spec.Replicas)
	assert.NotContains(t, dep.Annotations, annRunnerScaledDownAt)
	assert.NotContains(t, dep.Annotations, annRunnerRolledAt, "a pod that has not started carries no roll mark")
	assert.NotContains(t, dep.Annotations, annRunnerHandoffAt, "the pod boots the configured release, so nothing is handed off to it")
	assert.NotEmpty(t, dep.Annotations[annRunnerTemplate])
	assert.NotEmpty(t, dep.Spec.Template.Annotations[annRunnerStartedAt], "a scale-up that kept the template would keep a pod the scale-down had not yet removed")
	require.NotEmpty(t, dep.Spec.Template.Spec.Containers)
	runner := dep.Spec.Template.Spec.Containers[0]
	assert.Equal(t, "8704Mi", runner.Resources.Requests.Memory().String(), "the pod starts sized for the machines it will host, not at the install's request")
	affinity := dep.Spec.Template.Spec.Affinity
	require.NotNil(t, affinity)
	require.NotNil(t, affinity.NodeAffinity)
	require.Len(t, affinity.NodeAffinity.PreferredDuringSchedulingIgnoredDuringExecution, 1)
	term := affinity.NodeAffinity.PreferredDuringSchedulingIgnoredDuringExecution[0]
	assert.Equal(t, int32(100), term.Weight)
	assert.Equal(t, []corev1.NodeSelectorRequirement{{
		Key: "metadata.name", Operator: corev1.NodeSelectorOpIn, Values: []string{"kvm-1"},
	}}, term.Preference.MatchFields)
	assert.NotEmpty(t, node.ensures(), "the waking machine was never ensured")
}

// TEST_SCENARIO: a scaled-down runner holds every disk of its owner, so the sweep must not read it as a runner nobody uses: while the owner has an agent, it is neither collected as unreachable nor asked about its machines, since the dial would find no pod.
func TestTheSweepLeavesAScaledDownRunnerAlone(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	scaleRunnerToZero(t, r)
	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/my-agent", time.Now().Add(-orphanGrace-time.Minute))

	r.ReconcileOrphanMachines(ctx)

	assert.Equal(t, int32(0), runnerReplicas(t, r))
	assert.True(t, runnerDeploymentExists(t, r, testOwner), "a scaled-down runner its owner still has agents for is kept")
	assert.Empty(t, node.deleted, "a scaled-down runner's machines are not garbage collected")
	assert.True(t, runnerClaimExists(t, r, testOwner))
}

// TEST_SCENARIO: the owner has no agent left and its runner is scaled down, so nothing would ever ask it to start again and the sweep could never collect the machines it still holds. It is scaled up to be looked at, and the next sweep collects what it finds.
func TestTheSweepScalesAScaledDownRunnerUpWhenItsOwnerHasNoAgents(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	scaleRunnerToZero(t, r)
	deleteAgent(t, r, "my-agent")

	r.ReconcileOrphanMachines(ctx)
	assert.Equal(t, int32(1), runnerReplicas(t, r), "a runner nobody would ever start again is started so its machines can be collected")

	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/my-agent", time.Now().Add(-orphanGrace-time.Minute))
	r.ReconcileOrphanMachines(ctx)
	assert.Equal(t, []string{"my-agent"}, node.deleted)
}

// TEST_SCENARIO: an agent is deleted while its owner's runner is scaled down, and its disk is the one thing the cleanup must not lose. The delete wakes the runner under the owner's lock and fails, so the delete queue retries — from a second, its backoff's first step — and the retry reaches a runner that is up.
func TestDeletingAMachineWakesTheScaledDownRunnerAndAsksToRetry(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.Contains(t, node.specs, "my-agent")
	scaleRunnerToZero(t, r)

	err := r.deleteMachine(ctx, "my-agent", testOwner, nil)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "scaled to zero")
	assert.Empty(t, node.deleted, "the machine was deleted from a runner that is not there")
	assert.Equal(t, int32(1), runnerReplicas(t, r), "the runner a machine must be deleted from is starting")

	require.NoError(t, r.deleteMachine(ctx, "my-agent", testOwner, nil))
	assert.Equal(t, []string{"my-agent"}, node.deleted)
}

// TEST_SCENARIO: a controller release changes the runner's pod while one owner's runner is scaled down, and the stored runner keeps the API server's default history. The rollout sweep must not roll it: there is no pod to reboot, and a roll would start a runner nobody asked for. The changed template reaches it at its next start, which writes the rendered pod directly; only the revision history limit is written now, and it restarts nothing.
func TestTheRolloutSweepLeavesAScaledDownRunnerAlone(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	before := runnerDep(t, r, testOwner)
	r.config.VM.Runner.ReserveMiB = 1024
	scaleRunnerToZero(t, r)
	editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		ten := int32(10)
		dep.Spec.RevisionHistoryLimit = &ten
	})

	r.ReconcileRunnerRollout(ctx)

	dep := runnerDep(t, r, testOwner)
	require.NotNil(t, dep.Spec.RevisionHistoryLimit)
	assert.Zero(t, *dep.Spec.RevisionHistoryLimit, "the sweep left the runner on the API server's default history")
	assert.Equal(t, int32(0), *dep.Spec.Replicas, "the rollout sweep scaled a runner up")
	assert.Equal(t, before.Spec.Template, dep.Spec.Template, "the changed pod was applied to a runner that has none")
	assert.Equal(t, before.Annotations[annRunnerTemplate], dep.Annotations[annRunnerTemplate], "the runner took a new template hash")
	assert.NotContains(t, dep.Annotations, annRunnerRelease, "a release was named to a runner that is not running")
	assert.NotContains(t, dep.Annotations, annRunnerHandoffAt)
	assert.Empty(t, node.named)
}

// TEST_SCENARIO: a Service resolves to whatever ztunnel last published for it, which after a pod replacement is the deleted pod for up to a minute, and every call to it hangs for the TLS handshake timeout. The runner is therefore dialled at the address of the ready pod the controller already watches, and at the Service's name only where the cache knows no such pod.
func TestTheRunnerDialerPrefersTheReadyPodsAddress(t *testing.T) {
	ctx := context.Background()
	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc})
	r := &AgentReconciler{config: &config.Config{Namespace: "test-agents"}, runnerPodCache: corelisters.NewPodLister(indexer)}
	dialed := ""
	fallback := func(_ context.Context, _, addr string) (net.Conn, error) {
		dialed = addr
		return nil, errors.New("a test dials nothing")
	}
	dial := r.runnerDialer(testOwner, fallback)
	service := "platform-vm-runner-x.test-agents.svc:4600"

	_, _ = dial(ctx, "tcp", service)
	assert.Equal(t, service, dialed, "with no pod the Service's name is dialled")

	require.NoError(t, indexer.Add(&corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "runner-pod", Namespace: "test-agents", Labels: vmRunnerSelector(testOwner)},
		Status: corev1.PodStatus{
			Phase:      corev1.PodRunning,
			PodIP:      testRunnerPodIP,
			Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}},
		},
	}))
	_, _ = dial(ctx, "tcp", service)
	assert.Equal(t, testRunnerPodIP+":4600", dialed)
}

// TEST_SCENARIO: a conflict on the scale-up retries it with the Deployment the controller rendered, which the retry hashes again. The size and the node preference the scale-up writes must stay off that object, or the stored hash names a pod the next render never produces and the runner rolls right after its cold start.
func TestAScaleUpLeavesTheRenderedRunnerAsRendered(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	existing := editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		dep.Spec.Replicas = new(int32(0))
		dep.Annotations[annRunnerLastNode] = "kvm-1"
	})
	rendered := existing.DeepCopy()
	rendered.Spec.Template.Spec.Affinity = nil
	before := rendered.DeepCopy()

	require.NoError(t, r.startRunnerFromZero(ctx, testOwner, rendered, existing, "hash", runnerDemand{memoryMiB: 8192, vCPUs: 2}))

	assert.Equal(t, before, rendered, "the scale-up wrote its size or node onto the rendered Deployment")
	assert.NotNil(t, runnerDep(t, r, testOwner).Spec.Template.Spec.Affinity, "the stored pod lost its node preference")
}

// TEST_SCENARIO: a pod sized for the waking machines that no node has room for is dropped back to the install's request, so it is placed and its start waits for memory as on any running pod, rather than the wake waiting for a node that may never free that much.
func TestAPreSizedRunnerNoNodeFitsFallsBackToTheInstallRequest(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.Resources = &corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("32Mi")},
		Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")},
	}
	require.NoError(t, r.Reconcile(ctx, agent))
	require.Equal(t, "32Mi", runnerDep(t, r, testOwner).Spec.Template.Spec.Containers[0].Resources.Requests.Memory().String())
	editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		r.presizeRunnerTemplate(dep, runnerDemand{memoryMiB: 8192, vCPUs: 2})
	})
	require.Equal(t, "8704Mi", runnerDep(t, r, testOwner).Spec.Template.Spec.Containers[0].Resources.Requests.Memory().String())

	r.dropRunnerPresize(ctx, testOwner)

	assert.Equal(t, "32Mi", runnerDep(t, r, testOwner).Spec.Template.Spec.Containers[0].Resources.Requests.Memory().String())
}

// TEST_SCENARIO: where the install sets no memory request the pod's request is its limit, the owner's pool, so a pod pre-sized at the pool no node has room for fits only once the pool is lowered. The fallback must render the pool as it reads now, or the pending pod keeps the request it was created with and the wake never ends.
func TestAPendingRunnerTakesTheLoweredPoolAsItsRequest(t *testing.T) {
	t.Run("an owner without a memory pool takes the install's limit", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, _, _ := setupVMReconciler(t, agent)
		r.config.VM.Runner.Resources = &corev1.ResourceRequirements{
			Limits: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("8Gi")},
		}
		require.NoError(t, r.Reconcile(ctx, agent))
		editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
			res := &dep.Spec.Template.Spec.Containers[0].Resources
			res.Limits[corev1.ResourceMemory] = resource.MustParse("16Gi")
			res.Requests[corev1.ResourceMemory] = resource.MustParse("16Gi")
		})
		r.vmPools.Store(testOwner, vmPool{})

		r.dropRunnerPresize(ctx, testOwner)

		res := runnerDep(t, r, testOwner).Spec.Template.Spec.Containers[0].Resources
		assert.Equal(t, "8Gi", res.Limits.Memory().String())
		assert.Equal(t, "8Gi", res.Requests.Memory().String())
	})
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.Resources = &corev1.ResourceRequirements{
		Limits: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")},
	}
	require.NoError(t, r.Reconcile(ctx, agent))
	editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		res := &dep.Spec.Template.Spec.Containers[0].Resources
		res.Limits[corev1.ResourceMemory] = resource.MustParse("16Gi")
		res.Requests[corev1.ResourceMemory] = resource.MustParse("16Gi")
	})
	lowered := resource.MustParse("8Gi")
	r.vmPools.Store(testOwner, vmPool{memory: &lowered})

	r.dropRunnerPresize(ctx, testOwner)

	res := runnerDep(t, r, testOwner).Spec.Template.Spec.Containers[0].Resources
	assert.Equal(t, "8Gi", res.Limits.Memory().String())
	assert.Equal(t, "8Gi", res.Requests.Memory().String())
}

// TEST_SCENARIO: right after a scale-up from zero the Deployment can still count the pod it had before as ready — the pod is deleted only after the scale-up is written, and a wake that renders the same template keeps it in the current ReplicaSet — and that pod takes work until its runner is signalled. A start sent then would boot a machine on a pod about to stop, so the runner counts as still starting until a pod it did not have before is ready.
func TestAScaledUpRunnerIsNotReadyOnThePodItHadBefore(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	readyPod := func(name, uid string) {
		_, err := r.client.CoreV1().Pods("test-agents").Create(ctx, &corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "test-agents", UID: types.UID(uid), Labels: vmRunnerSelector(testOwner)},
			Status: corev1.PodStatus{Phase: corev1.PodRunning, PodIP: "10.0.0.1", Conditions: []corev1.PodCondition{{
				Type: corev1.PodReady, Status: corev1.ConditionTrue,
			}}},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	readyPod("old", "old-uid")
	existing := editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		dep.Spec.Replicas = new(int32(0))
	})
	require.NoError(t, r.startRunnerFromZero(ctx, testOwner, existing.DeepCopy(), existing, "hash", runnerDemand{}))
	r.runnerDeploys = nil
	editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		dep.Status = appsv1.DeploymentStatus{ReadyReplicas: 1, UpdatedReplicas: 1}
	})

	_, ready, err := r.ensureRunner(ctx, testOwner, &runnerDemand{})
	require.NoError(t, err)
	assert.False(t, ready, "the pod from before the scale-up was taken for the runner")

	readyPod("new", "new-uid")
	_, ready, err = r.ensureRunner(ctx, testOwner, &runnerDemand{})
	require.NoError(t, err)
	assert.True(t, ready, "the new pod was not taken for the runner")
	_, fenced := r.runnerWakes.Load(testOwner)
	assert.False(t, fenced, "the fence outlived the scale-up it was for")
}

// TEST_SCENARIO: a fence belongs to the Deployment it was set for. A runner removed and built again for the same owner is another Deployment, and a fence left from the first must not hold its ready pod back forever.
func TestARecreatedRunnerIgnoresAnOldFence(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	editRunnerDep(t, r, testOwner, func(dep *appsv1.Deployment) {
		dep.UID = "second-runner"
		dep.Status = appsv1.DeploymentStatus{ReadyReplicas: 1, UpdatedReplicas: 1}
	})
	r.runnerDeploys = nil
	r.runnerWakes.Store(testOwner, runnerWake{deployment: "first-runner", retired: map[types.UID]bool{"old-uid": true}})

	_, ready, err := r.ensureRunner(ctx, testOwner, &runnerDemand{})

	require.NoError(t, err)
	assert.True(t, ready)
	_, fenced := r.runnerWakes.Load(testOwner)
	assert.False(t, fenced)
}

// TEST_SCENARIO: the idle checker or a hard stop halts an agent whose owner's runner is already at zero. Every machine stopped before the pod went, so the halt is done: it must neither dial a Service with no pod behind it nor fail, which would report a stopped agent as unreachable.
func TestHaltingAMachineOnAScaledDownRunnerIsAlreadyDone(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	scaleRunnerToZero(t, r)
	before := len(node.ensures())

	require.NoError(t, r.HaltMachine(ctx, testOwner, agent.Name))

	assert.Len(t, node.ensures(), before, "the halt dialled a runner with no pod")
	live, err := r.backend.Get(ctx, agent.Name)
	require.NoError(t, err)
	assert.NotEmpty(t, live.GetAnnotations()[annMachineDown], "the end of the machine's episode was not stamped")
}
