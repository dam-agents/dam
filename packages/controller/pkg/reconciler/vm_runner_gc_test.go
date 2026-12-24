// TEST_OVERVIEW: the orphan sweep removes an owner's runner — its Deployment and its one claim, which holds every machine disk of that owner — once the owner has no vm agent and the runner holds no machine, and collects what a removal that failed after the Deployment left behind. An agent's reconcile builds the same runner from the same objects at the same time, so the two must never interleave: the sweep decides and deletes under the owner's lock, a reconcile that meets a runner still being removed waits instead of adopting a claim that is going away, a Deployment that changed since the sweep looked is kept, and neither the rollout sweep nor an unreachable runner can bring one back or keep one forever. The sweep works on a few owners at once, so a runner that does not answer holds up its own owner and no other.
package reconciler

import (
	"context"
	stderrors "errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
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
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	metadatafake "k8s.io/client-go/metadata/fake"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

func runnerClaimExists(t *testing.T, r *AgentReconciler, owner string) bool {
	t.Helper()
	_, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Get(context.Background(), r.runnerName(owner), metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return false
	}
	require.NoError(t, err)
	return true
}

func runnerDeploymentExists(t *testing.T, r *AgentReconciler, owner string) bool {
	t.Helper()
	_, err := r.client.AppsV1().Deployments("test-agents").Get(context.Background(), r.runnerName(owner), metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return false
	}
	require.NoError(t, err)
	return true
}

// UNIT_BOUNDARY_DESCRIPTION: turns the owner's only Agent into a container agent, so its runner serves no vm agent and holds no machine: exactly what the sweep collects.
// UNIT_BOUNDARY_DESCRIPTION: a runner is unused when its owner has no Agent left and the runner holds no machine, since every Agent of that owner lives on it.
func leaveRunnerUnused(t *testing.T, r *AgentReconciler, node *fakeNode) {
	t.Helper()
	deleteAgent(t, r, "my-agent")
	node.mu.Lock()
	node.specs = map[string]vmrunner.MachineSpec{}
	node.mu.Unlock()
}

// TEST_SCENARIO: the sweep is about to collect an unused runner while an agent's reconcile is mid-way through building it, holding the owner's lock. The sweep waits for the lock; by then the reconcile has made the owner a vm agent with a machine, and the sweep's reads — all taken under the lock — keep the runner and its claim.
func TestTheSweepWaitsForAReconcileHoldingTheOwnersLock(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)

	lock := r.ownerLock(testOwner)
	lock.Lock()
	done := make(chan struct{})
	go func() {
		r.ReconcileOrphanMachines(ctx)
		close(done)
	}()
	select {
	case <-done:
		t.Fatal("the sweep went ahead while a reconcile held the owner's lock")
	case <-time.After(50 * time.Millisecond):
	}
	createAgents(t, r, agent)
	node.mu.Lock()
	node.specs["my-agent"] = vmrunner.MachineSpec{Running: true}
	node.mu.Unlock()
	lock.Unlock()
	<-done

	assert.True(t, runnerDeploymentExists(t, r, testOwner))
	assert.True(t, runnerClaimExists(t, r, testOwner), "the claim holding the new machine's disk is kept")
}

// TEST_SCENARIO: the sweep's fresh List of the owner's Agents is one opinion; the informer cache is a second, and an Agent either one knows of keeps the runner. Here the Agent appears again after the List and before the cache is read.
func TestTheSweepRechecksTheCacheAfterItsList(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)

	dyn := r.dynamic.(interface {
		PrependReactor(verb, resource string, reaction k8stesting.ReactionFunc)
		Tracker() k8stesting.ObjectTracker
	})
	lists := 0
	dyn.PrependReactor("list", "agents", func(k8stesting.Action) (bool, runtime.Object, error) {
		lists++
		if lists == 2 {
			u, uerr := agentToUnstructured(agent)
			require.NoError(t, uerr)
			require.NoError(t, dyn.Tracker().Create(AgentsGVR, u, "test-agents"))
		}
		return false, nil, nil
	})

	r.ReconcileOrphanMachines(ctx)

	assert.GreaterOrEqual(t, lists, 2, "the cache was consulted after the List")
	assert.True(t, runnerClaimExists(t, r, testOwner))
}

// TEST_SCENARIO: the sweep found the runner unused, but its Deployment changed before the delete landed — a roll, or a reconcile that just grew it. The delete names the UID and resourceVersion it checked, the API server refuses it, and the sweep stops there: the claim and the credentials stay for the next sweep to look at again.
func TestTheSweepKeepsARunnerWhoseDeploymentChangedUnderIt(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)

	cs := r.client.(*fake.Clientset)
	var guarded *metav1.Preconditions
	cs.PrependReactor("delete", "deployments", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.(k8stesting.DeleteAction).GetName() != r.runnerName(testOwner) {
			return false, nil, nil
		}
		guarded = action.(k8stesting.DeleteAction).GetDeleteOptions().Preconditions
		return true, nil, k8serrors.NewConflict(schema.GroupResource{Group: "apps", Resource: "deployments"}, r.runnerName(testOwner), nil)
	})

	r.ReconcileOrphanMachines(ctx)

	require.NotNil(t, guarded, "the delete is conditional on what the sweep checked")
	assert.NotNil(t, guarded.UID)
	assert.NotNil(t, guarded.ResourceVersion)
	assert.True(t, runnerClaimExists(t, r, testOwner), "a refused Deployment delete leaves the claim alone")
	_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.NoError(t, err, "and the runner's token")
}

// TEST_SCENARIO: the runner brings the sweep back to an owner whose last Agent is gone, so it stays until every owner gateway object, the files Secret included, is confirmed gone.
func TestTheSweepKeepsTheRunnerWhileTheOwnersGatewayIsNotGone(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)

	files := ownerGatewayFilesName(r.config.ReleaseName, testOwner)
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: files, Namespace: ns, Labels: ownerGatewayLabels(r.config.ReleaseName, testOwner)}}, metav1.CreateOptions{})
	require.NoError(t, err)
	r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.(k8stesting.DeleteAction).GetName() == files {
			return true, nil, k8serrors.NewForbidden(schema.GroupResource{Resource: "secrets"}, files, stderrors.New("the delete is refused"))
		}
		return false, nil, nil
	})

	r.ReconcileOrphanMachines(ctx)

	assert.True(t, runnerDeploymentExists(t, r, testOwner), "the runner stays while an owner gateway object could not be deleted")
}

// TEST_SCENARIO: an unused runner with nothing changing under it is still collected, whole.
func TestTheSweepRemovesAnUnusedRunner(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)

	r.ReconcileOrphanMachines(ctx)

	assert.False(t, runnerDeploymentExists(t, r, testOwner))
	assert.False(t, runnerClaimExists(t, r, testOwner))
}

// TEST_SCENARIO: owners come and go while the controller runs for weeks, so what it keeps in memory for an owner has to go with the owner's runner: an owner whose last Agent is gone leaves nothing behind. Another owner keeps all of its own, even one whose name starts with this owner's.
func TestRemovingARunnerForgetsWhatTheControllerKeptForTheOwner(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)
	byOwner := map[string]*sync.Map{
		"vmPools": &r.vmPools, "waitRaises": &r.waitRaises, "grantProbes": &r.grantProbes, "noNodeResize": &r.noNodeResize,
		"resizeRefused": &r.resizeRefused, "steppedSince": &r.steppedSince, "claimNotices": &r.claimNotices,
		"runnerCapacity": &r.runnerCapacity, "runnerUnavailable": &r.runnerUnavailable, "nodeLostNotices": &r.nodeLostNotices,
		"ownerGatewayRefused": &r.ownerGatewayRefused, "ownerGatewayOffers": &r.ownerGatewayOffers, "ownerGatewayGone": &r.ownerGatewayGone,
	}
	byOwnerPrefix := map[string]*sync.Map{"poolLevels": &r.poolLevels, "resizeNotices": &r.resizeNotices}
	others := []string{"owner-2", testOwner + "-b"}
	for _, kept := range byOwner {
		for _, owner := range append(others, testOwner) {
			kept.Store(owner, "kept")
		}
	}
	for _, kept := range byOwnerPrefix {
		for _, owner := range append(others, testOwner) {
			kept.Store(owner+"/memory", "kept")
		}
	}

	r.ReconcileOrphanMachines(ctx)

	require.False(t, runnerDeploymentExists(t, r, testOwner))
	for name, kept := range byOwner {
		_, left := kept.Load(testOwner)
		assert.False(t, left, "%s still holds the removed runner's owner", name)
		for _, owner := range others {
			_, held := kept.Load(owner)
			assert.True(t, held, "%s lost %s", name, owner)
		}
	}
	for name, kept := range byOwnerPrefix {
		_, left := kept.Load(testOwner + "/memory")
		assert.False(t, left, "%s still holds the removed runner's owner", name)
		for _, owner := range others {
			_, held := kept.Load(owner + "/memory")
			assert.True(t, held, "%s lost %s", name, owner)
		}
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's Secrets carrying the labels a reconcile writes, where the setup's carry none, so the leftover pass finds them as it finds the ones a runner wrote.
func labelRunnerSecrets(t *testing.T, r *AgentReconciler, owner string) {
	t.Helper()
	ctx := context.Background()
	for _, name := range []string{r.runnerName(owner), r.runnerTLSName(owner)} {
		sec, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, name, metav1.GetOptions{})
		require.NoError(t, err)
		sec.Labels = vmRunnerLabels(owner, r.config.ReleaseName)
		_, err = r.client.CoreV1().Secrets("test-agents").Update(ctx, sec, metav1.UpdateOptions{})
		require.NoError(t, err)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the pod and the ReplicaSet a deleted Deployment leaves behind for a moment, taken away where the cluster would have taken them, since the leftover pass removes nothing while either is there.
func removeRunnerPodObjects(t *testing.T, r *AgentReconciler, owner string) {
	t.Helper()
	ctx := context.Background()
	pods, err := r.runnerPods(ctx, owner, false)
	require.NoError(t, err)
	for i := range pods {
		require.NoError(t, r.client.CoreV1().Pods("test-agents").Delete(ctx, pods[i].Name, metav1.DeleteOptions{}))
	}
	sets, err := r.client.AppsV1().ReplicaSets("test-agents").List(ctx, metav1.ListOptions{LabelSelector: labels.SelectorFromSet(vmRunnerSelector(owner)).String()})
	require.NoError(t, err)
	for i := range sets.Items {
		require.NoError(t, r.client.AppsV1().ReplicaSets("test-agents").Delete(ctx, sets.Items[i].Name, metav1.DeleteOptions{}))
	}
}

// UNIT_BOUNDARY_DESCRIPTION: a runner whose Deployment, pods and ReplicaSet are gone and whose own objects are still there: what a removal that failed after the Deployment leaves, made by taking only the runner where the removal would have taken the lot.
func leaveRunnerObjectsWithoutTheirDeployment(t *testing.T, r *AgentReconciler, owner string) {
	t.Helper()
	labelRunnerSecrets(t, r, owner)
	require.NoError(t, r.client.AppsV1().Deployments("test-agents").Delete(context.Background(), r.runnerName(owner), metav1.DeleteOptions{}))
	removeRunnerPodObjects(t, r, owner)
}

// TEST_SCENARIO: a removal took the runner's Deployment and then failed, so the owner's credentials, Service, NetworkPolicy and Certificate are left with nothing to be found by, and its claim with them. The owner has no Agent: the sweep's leftover pass removes the objects it made and reports the claim, which it never deletes.
func TestWhatADeletedRunnerLeftBehindIsCollected(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")
	leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)

	r.ReconcileOrphanMachines(ctx)

	_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "the runner's token")
	_, err = r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerTLSName(testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "and its serving certificate's Secret")
	_, err = r.client.CoreV1().Services("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
	_, err = r.client.NetworkingV1().NetworkPolicies("test-agents").Get(ctx, r.runnerName(testOwner)+"-ingress", metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
	_, err = r.dynamic.Resource(CertificateGVR).Namespace("test-agents").Get(ctx, r.runnerTLSName(testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
	assert.True(t, runnerClaimExists(t, r, testOwner), "the claim holds every disk of the owner, and this controller never deletes one")
}

// TEST_SCENARIO: a claim with no Deployment and an owner with no Agent is what a restore leaves when the claims are written before the Agents, and what a switch from a pod runner to the host runner leaves on purpose. Nothing may remove it, so it is reported instead: one Event, its name fixed so a sweep every ten minutes leaves one, naming the claim and its UID for the operator who decides.
func TestAClaimLeftBehindIsReportedAndStays(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")
	require.NoError(t, r.client.AppsV1().Deployments("test-agents").Delete(ctx, r.runnerName(testOwner), metav1.DeleteOptions{}))
	removeRunnerPodObjects(t, r, testOwner)
	claim, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	claim.UID = "the-owners-claim"
	_, err = r.client.CoreV1().PersistentVolumeClaims("test-agents").Update(ctx, claim, metav1.UpdateOptions{})
	require.NoError(t, err)

	r.ReconcileOrphanMachines(ctx)
	r.ReconcileOrphanMachines(ctx)

	assert.True(t, runnerClaimExists(t, r, testOwner), "the claim is nobody's to delete but an operator's")
	events := eventsOn(t, r, claim.Name)
	require.Len(t, events, 1, "one Event, however many sweeps report it")
	assert.Equal(t, claim.Name+".the-owners-claim.claim-left-behind", events[0].Name, "the Event is keyed by the claim's name and UID")
	assert.Equal(t, reasonRunnerClaimLeftBehind, events[0].Reason)
	assert.Equal(t, corev1.EventTypeWarning, events[0].Type)
	assert.Equal(t, "PersistentVolumeClaim", events[0].InvolvedObject.Kind)
	assert.Equal(t, "the-owners-claim", string(events[0].InvolvedObject.UID), "the Event names the claim by its UID")
}

// TEST_SCENARIO: a Deployment carrying the runner's labels under another name is not this owner's runner. The sweep must not take it for one — a runner it thinks it found would have it delete the claim a failed removal left, which holds every disk of that owner — and the Deployment itself is left alone.
func TestADifferentlyNamedRunnerDeploymentIsNotTheRunner(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)
	require.NoError(t, r.client.AppsV1().Deployments("test-agents").Delete(ctx, r.runnerName(testOwner), metav1.DeleteOptions{}))
	removeRunnerPodObjects(t, r, testOwner)
	copied := readyRunnerDeployment()
	copied.Name = r.runnerName(testOwner) + "-copied"
	_, err := r.client.AppsV1().Deployments("test-agents").Create(ctx, copied, metav1.CreateOptions{})
	require.NoError(t, err)

	r.ReconcileOrphanMachines(ctx)

	_, err = r.client.AppsV1().Deployments("test-agents").Get(ctx, copied.Name, metav1.GetOptions{})
	assert.NoError(t, err, "a Deployment that is not the runner is never swept or deleted")
	assert.True(t, runnerClaimExists(t, r, testOwner), "and the sweep takes nothing of the owner's for a runner it is not")
	assert.Len(t, eventsOn(t, r, r.runnerName(testOwner)), 1, "what is left is reported instead")
}

// TEST_SCENARIO: the sweep listed no runner before the inventory, because a reconcile was about to create one, or because the list was behind. The inventory reads the Deployment again by name under the owner's lock, finds it, and removes nothing of the owner's.
func TestLeftoversOfARunnerTheSweepCouldNotListAreKept(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)
	labelRunnerSecrets(t, r, testOwner)

	r.client.(*fake.Clientset).PrependReactor("list", "deployments", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, &appsv1.DeploymentList{}, nil
	})

	r.ReconcileOrphanMachines(ctx)

	assert.True(t, runnerDeploymentExists(t, r, testOwner), "the runner was never deleted from")
	assert.True(t, runnerClaimExists(t, r, testOwner), "and nothing it owns goes with it")
	_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.NoError(t, err)
}

// TEST_SCENARIO: one kind cannot be listed at all — a timeout, a denial, or a cluster without that CRD. That kind is skipped, and the kinds that could be read are still collected: the list must never be read as an empty one, nor be used after it failed.
func TestAListThatFailsSkipsOnlyItsKind(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")
	leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)

	r.meta.(*metadatafake.FakeMetadataClient).PrependReactor("list", "certificates", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, k8serrors.NewTimeoutError("the certificates cannot be listed", 0)
	})

	r.ReconcileOrphanMachines(ctx)

	_, err := r.dynamic.Resource(CertificateGVR).Namespace("test-agents").Get(ctx, r.runnerTLSName(testOwner), metav1.GetOptions{})
	assert.NoError(t, err, "the kind whose list failed is skipped")
	_, err = r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "the kinds that could be read are still collected")
	assert.True(t, runnerClaimExists(t, r, testOwner))
}

// TEST_SCENARIO: a Deployment that is gone does not prove its pod is gone: a background delete leaves the ReplicaSet, and a pod that is running or terminating behind it, and those Secrets and that NetworkPolicy are what the pod runs on. Either one, or a list that cannot be read, keeps everything.
func TestLeftoversWaitForTheRunnersPodAndReplicaSetToGo(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name    string
		arrange func(t *testing.T, r *AgentReconciler)
	}{
		{"a ReplicaSet", func(t *testing.T, r *AgentReconciler) {
			_, err := r.client.AppsV1().ReplicaSets("test-agents").Create(ctx, &appsv1.ReplicaSet{
				ObjectMeta: metav1.ObjectMeta{Name: r.runnerName(testOwner) + "-abc", Namespace: "test-agents", Labels: vmRunnerLabels(testOwner, r.config.ReleaseName)},
			}, metav1.CreateOptions{})
			require.NoError(t, err)
		}},
		{"a pod on its way out", func(t *testing.T, r *AgentReconciler) {
			now := metav1.Now()
			pod := readyRunnerPod()
			pod.Name = r.runnerName(testOwner) + "-going"
			pod.DeletionTimestamp, pod.Finalizers = &now, []string{"kubernetes.io/pvc-protection"}
			_, err := r.client.CoreV1().Pods("test-agents").Create(ctx, pod, metav1.CreateOptions{})
			require.NoError(t, err)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			agent := vmAgentCR()
			r, _, _ := setupVMReconciler(t, agent)
			require.NoError(t, r.Reconcile(ctx, agent))
			deleteAgent(t, r, "my-agent")
			leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)
			tc.arrange(t, r)

			r.ReconcileOrphanMachines(ctx)

			_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
			assert.NoError(t, err, "nothing a pod still runs on is removed")
			_, err = r.client.NetworkingV1().NetworkPolicies("test-agents").Get(ctx, r.runnerName(testOwner)+"-ingress", metav1.GetOptions{})
			assert.NoError(t, err)
			assert.Empty(t, eventsOn(t, r, r.runnerName(testOwner)), "and nothing is reported while the runner may still be there")
		})
	}
}

// TEST_SCENARIO: the usage Secret is one of the objects the leftover pass collects, so what the controller remembers of its contents has to go with it: a memory left behind would keep a returning Agent from writing its usage Secret again.
func TestCollectingTheUsageSecretForgetsWhatItHeld(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")
	leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)
	r.usageSecrets.Store(testOwner, "what the usage Secret held")

	r.ReconcileOrphanMachines(ctx)

	_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerUsageName(testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
	_, remembered := r.usageSecrets.Load(testOwner)
	assert.False(t, remembered)
}

// TEST_SCENARIO: a Secret someone else created under the runner usage Secret's name is refused by the writer and must survive both runner teardown and the leftover sweep, even if it carries the runner's component labels, while a marked runner usage Secret is deleted with UID and resourceVersion preconditions in both paths.
func TestRunnerTeardownLeavesAForeignSecretAtTheUsageNameAlone(t *testing.T) {
	t.Run("foreign Secret survives teardown and leftover sweep", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, node, _ := setupVMReconciler(t, agent)
		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		_, err := secrets.Create(ctx, &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:      usageName,
				Namespace: "test-agents",
				Labels:    vmRunnerLabels(testOwner, r.config.ReleaseName),
			},
			Data: map[string][]byte{"mine": []byte("keep")},
		}, metav1.CreateOptions{})
		require.NoError(t, err)

		require.NoError(t, r.Reconcile(ctx, agent))
		leaveRunnerUnused(t, r, node)
		r.ReconcileOrphanMachines(ctx)
		removeRunnerPodObjects(t, r, testOwner)
		r.ReconcileOrphanRunnerLeftovers(ctx)

		assert.False(t, runnerDeploymentExists(t, r, testOwner))
		kept, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err, "a foreign Secret at the usage name must survive teardown and leftover sweep")
		assert.Equal(t, "keep", string(kept.Data["mine"]))
		assert.Empty(t, kept.Labels[vmRunnerUsageLabel])
	})

	t.Run("marked usage Secret is deleted with preconditions", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, node, _ := setupVMReconciler(t, agent)
		require.NoError(t, r.Reconcile(ctx, agent))

		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		usage, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		usage.UID = "usage-secret-uid"
		usage.ResourceVersion = "42"
		_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
		require.NoError(t, err)

		var deletePreconditions *metav1.Preconditions
		r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			del := action.(k8stesting.DeleteAction)
			if del.GetName() == usageName {
				deletePreconditions = del.GetDeleteOptions().Preconditions
			}
			return false, nil, nil
		})

		leaveRunnerUnused(t, r, node)
		r.ReconcileOrphanMachines(ctx)

		_, err = secrets.Get(ctx, usageName, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err))
		require.NotNil(t, deletePreconditions)
		require.NotNil(t, deletePreconditions.UID)
		require.NotNil(t, deletePreconditions.ResourceVersion)
		assert.Equal(t, "usage-secret-uid", string(*deletePreconditions.UID))
		assert.Equal(t, "42", *deletePreconditions.ResourceVersion)
	})

	t.Run("leftover sweep deletes marked usage Secret with preconditions", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, _, _ := setupVMReconciler(t, agent)
		require.NoError(t, r.Reconcile(ctx, agent))

		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		usage, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		usage.UID = "leftover-usage-uid"
		usage.ResourceVersion = "77"
		_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
		require.NoError(t, err)

		var deletePreconditions *metav1.Preconditions
		r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			del := action.(k8stesting.DeleteAction)
			if del.GetName() == usageName {
				deletePreconditions = del.GetDeleteOptions().Preconditions
			}
			return false, nil, nil
		})

		deleteAgent(t, r, "my-agent")
		leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)
		cs := r.client.(*fake.Clientset)
		mc := r.meta.(*metadatafake.FakeMetadataClient)
		cs.ClearActions()
		mc.ClearActions()
		r.ReconcileOrphanRunnerLeftovers(ctx)

		for _, resource := range []string{"secrets", "services", "networkpolicies", "persistentvolumeclaims"} {
			assert.Zero(t, countActions(cs.Actions(), "list", resource), "leftover sweep must not fetch full %s", resource)
			assert.Equal(t, 1, countActions(mc.Actions(), "list", resource), "leftover sweep must list %s via metadata", resource)
		}
		assert.Equal(t, 1, countActions(mc.Actions(), "list", "certificates"), "leftover sweep must list certificates via metadata")

		_, err = secrets.Get(ctx, usageName, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err))
		require.NotNil(t, deletePreconditions)
		require.NotNil(t, deletePreconditions.UID)
		require.NotNil(t, deletePreconditions.ResourceVersion)
		assert.Equal(t, "leftover-usage-uid", string(*deletePreconditions.UID))
		assert.Equal(t, "77", *deletePreconditions.ResourceVersion)
	})

	t.Run("leftover sweep skips manual-removal Event on precondition conflict", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, _, _ := setupVMReconciler(t, agent)
		require.NoError(t, r.Reconcile(ctx, agent))

		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		usage, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		usage.UID = "leftover-conflict-uid"
		usage.ResourceVersion = "1"
		_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
		require.NoError(t, err)

		conflicted := false
		cs := r.client.(*fake.Clientset)
		cs.PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			del := action.(k8stesting.DeleteAction)
			if del.GetName() != usageName || conflicted {
				return false, nil, nil
			}
			conflicted = true
			cur := usage.DeepCopy()
			delete(cur.Labels, vmRunnerUsageLabel)
			cur.ResourceVersion = "2"
			require.NoError(t, cs.Tracker().Update(corev1.SchemeGroupVersion.WithResource("secrets"), cur, "test-agents"))
			return true, nil, k8serrors.NewConflict(corev1.Resource("secrets"), usageName, stderrors.New("precondition failed"))
		})

		deleteAgent(t, r, "my-agent")
		leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)
		r.ReconcileOrphanRunnerLeftovers(ctx)

		assert.True(t, conflicted)
		kept, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Empty(t, kept.Labels[vmRunnerUsageLabel])
		assert.Empty(t, eventsOn(t, r, usageName), "a precondition conflict must not post manual-removal guidance")

		r.ReconcileOrphanRunnerLeftovers(ctx)
		_, err = secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Empty(t, eventsOn(t, r, usageName))
	})

	t.Run("teardown skips manual-removal Event on precondition conflict", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, node, _ := setupVMReconciler(t, agent)
		require.NoError(t, r.Reconcile(ctx, agent))

		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		usage, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		usage.UID = "teardown-conflict-uid"
		usage.ResourceVersion = "1"
		_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
		require.NoError(t, err)

		conflicted := false
		cs := r.client.(*fake.Clientset)
		cs.PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			del := action.(k8stesting.DeleteAction)
			if del.GetName() != usageName || conflicted {
				return false, nil, nil
			}
			conflicted = true
			cur := usage.DeepCopy()
			delete(cur.Labels, vmRunnerUsageLabel)
			cur.ResourceVersion = "2"
			require.NoError(t, cs.Tracker().Update(corev1.SchemeGroupVersion.WithResource("secrets"), cur, "test-agents"))
			return true, nil, k8serrors.NewConflict(corev1.Resource("secrets"), usageName, stderrors.New("precondition failed"))
		})

		leaveRunnerUnused(t, r, node)
		r.ReconcileOrphanMachines(ctx)

		assert.True(t, conflicted)
		kept, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Empty(t, kept.Labels[vmRunnerUsageLabel])
		assert.Empty(t, eventsOn(t, r, usageName), "a precondition conflict during teardown must not post manual-removal guidance")
	})

	t.Run("genuine delete failure on marked usage Secret still emits Event", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, _, _ := setupVMReconciler(t, agent)
		require.NoError(t, r.Reconcile(ctx, agent))

		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		usage, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		usage.UID = "genuine-failure-uid"
		usage.ResourceVersion = "1"
		_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
		require.NoError(t, err)

		r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			if action.(k8stesting.DeleteAction).GetName() == usageName {
				return true, nil, k8serrors.NewInternalError(stderrors.New("cannot delete secret"))
			}
			return false, nil, nil
		})

		deleteAgent(t, r, "my-agent")
		leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)
		r.ReconcileOrphanRunnerLeftovers(ctx)

		events := eventsOn(t, r, usageName)
		require.Len(t, events, 1)
		assert.Equal(t, reasonRunnerObjectLeftBehind, events[0].Reason)
	})

	t.Run("leftover sweep skips Event when delete times out and unmarked replacement takes the name", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, _, _ := setupVMReconciler(t, agent)
		require.NoError(t, r.Reconcile(ctx, agent))

		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		usage, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		usage.UID = "old-usage-uid"
		usage.ResourceVersion = "1"
		_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
		require.NoError(t, err)

		timedOut := false
		cs := r.client.(*fake.Clientset)
		cs.PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			if action.(k8stesting.DeleteAction).GetName() != usageName || timedOut {
				return false, nil, nil
			}
			timedOut = true
			replacement := &corev1.Secret{
				ObjectMeta: metav1.ObjectMeta{
					Name:            usageName,
					Namespace:       "test-agents",
					UID:             "replacement-uid",
					ResourceVersion: "2",
					Labels:          map[string]string{envoyOwnerLabel: testOwner},
				},
				Data: map[string][]byte{"mine": []byte("keep")},
			}
			require.NoError(t, cs.Tracker().Update(corev1.SchemeGroupVersion.WithResource("secrets"), replacement, "test-agents"))
			return true, nil, k8serrors.NewTimeoutError("delete timed out", 0)
		})

		deleteAgent(t, r, "my-agent")
		leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)
		r.ReconcileOrphanRunnerLeftovers(ctx)

		assert.True(t, timedOut)
		kept, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Equal(t, "replacement-uid", string(kept.UID))
		assert.Empty(t, eventsOn(t, r, usageName), "an unmarked replacement after a delete timeout must not get a removal Event")
	})

	t.Run("teardown skips Event when ownership GET times out", func(t *testing.T) {
		ctx := context.Background()
		agent := vmAgentCR()
		r, node, _ := setupVMReconciler(t, agent)
		require.NoError(t, r.Reconcile(ctx, agent))

		secrets := r.client.CoreV1().Secrets("test-agents")
		usageName := r.runnerUsageName(testOwner)
		usage, err := secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		usage.UID = "usage-get-timeout-uid"
		usage.ResourceVersion = "1"
		_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
		require.NoError(t, err)

		getTimedOut := false
		r.client.(*fake.Clientset).PrependReactor("get", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			if action.(k8stesting.GetAction).GetName() != usageName || getTimedOut {
				return false, nil, nil
			}
			getTimedOut = true
			return true, nil, k8serrors.NewTimeoutError("get timed out", 0)
		})

		leaveRunnerUnused(t, r, node)
		r.ReconcileOrphanMachines(ctx)

		assert.True(t, getTimedOut)
		_, err = secrets.Get(ctx, usageName, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Empty(t, eventsOn(t, r, usageName), "a timed-out ownership GET with no delete attempted must not post a leftover Event")
	})
}

// TEST_SCENARIO: a claim already on its way out is being removed by someone else, and a second report of it would only confuse the operator who started that removal. It is not announced.
func TestAClaimOnItsWayOutIsNotAnnounced(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")
	leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)
	now := metav1.Now()
	claim, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	claim.DeletionTimestamp, claim.Finalizers = &now, []string{"kubernetes.io/pvc-protection"}
	_, err = r.client.CoreV1().PersistentVolumeClaims("test-agents").Update(ctx, claim, metav1.UpdateOptions{})
	require.NoError(t, err)

	r.ReconcileOrphanMachines(ctx)

	assert.Empty(t, eventsOn(t, r, r.runnerName(testOwner)), "a claim that is going needs no warning")
}

// TEST_SCENARIO: the Event of a failed step names the object by its UID, and a Service that cannot be read cannot be named. Nothing is written that pass, and when the object can be read again — and still refuses its delete — the Event is written once: keyed by the object's identity, the sweeps after it leave that one Event as it is.
func TestAFailedStepWhoseObjectCannotBeReadWritesNoEvent(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)
	removeRunnerPodObjects(t, r, testOwner)
	service, err := r.client.CoreV1().Services("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	service.UID = "the-runners-service"
	_, err = r.client.CoreV1().Services("test-agents").Update(ctx, service, metav1.UpdateOptions{})
	require.NoError(t, err)

	cs := r.client.(*fake.Clientset)
	readable := false
	cs.PrependReactor("delete", "services", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, k8serrors.NewInternalError(stderrors.New("the Service cannot be removed"))
	})
	r.meta.(*metadatafake.FakeMetadataClient).PrependReactor("get", "services", func(k8stesting.Action) (bool, runtime.Object, error) {
		if readable {
			return false, nil, nil
		}
		return true, nil, k8serrors.NewInternalError(stderrors.New("the Service cannot be read"))
	})

	r.ReconcileOrphanMachines(ctx)

	assert.Empty(t, eventsOn(t, r, r.runnerName(testOwner)), "an Event with no identity is not written")

	readable = true
	r.ReconcileOrphanMachines(ctx)
	r.ReconcileOrphanMachines(ctx)

	events := eventsOn(t, r, r.runnerName(testOwner))
	require.Len(t, events, 1, "one Event, however many sweeps find the object still there")
	assert.Equal(t, "service-the-runners-service.left-behind", events[0].Name)
	assert.Equal(t, reasonRunnerObjectLeftBehind, events[0].Reason)
	assert.Equal(t, "Service", events[0].InvolvedObject.Kind)
	assert.Equal(t, "the-runners-service", string(events[0].InvolvedObject.UID))
}

// TEST_SCENARIO: the same leftovers, and the owner has an Agent. The next reconcile builds the runner around what is there, so nothing of it is removed: a claim taken away would take the owner's machine disks.
func TestARunnerLeftBehindIsKeptWhileItsOwnerHasAnAgent(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerObjectsWithoutTheirDeployment(t, r, testOwner)

	r.ReconcileOrphanMachines(ctx)

	assert.True(t, runnerClaimExists(t, r, testOwner), "the runner is built again around its claim")
	_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.NoError(t, err, "and around its token")
	_, err = r.client.CoreV1().Services("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.NoError(t, err)
}

// TEST_SCENARIO: a runner whose Deployment is there is a runner, not a leftover: the leftover pass leaves it and everything it owns alone.
func TestALeftoverPassLeavesARunnerThatIsThere(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")

	r.ReconcileOrphanRunnerLeftovers(ctx)

	assert.True(t, runnerDeploymentExists(t, r, testOwner))
	assert.True(t, runnerClaimExists(t, r, testOwner))
	_, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	assert.NoError(t, err)
}

// TEST_SCENARIO: the removal takes the runner's Deployment first, so a Secret the API server then refuses to delete is left with nothing to find it by. It is named in a Warning Event on itself — the runner the other runner Events go on is gone.
func TestAFailedStepAfterTheRunnerIsGoneLeavesAnEvent(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)
	secret, err := r.client.CoreV1().Secrets("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	secret.UID = "the-runners-token"
	_, err = r.client.CoreV1().Secrets("test-agents").Update(ctx, secret, metav1.UpdateOptions{})
	require.NoError(t, err)

	r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.(k8stesting.DeleteAction).GetName() != r.runnerName(testOwner) {
			return false, nil, nil
		}
		return true, nil, k8serrors.NewInternalError(stderrors.New("the Secret cannot be removed"))
	})

	r.ReconcileOrphanMachines(ctx)

	assert.False(t, runnerDeploymentExists(t, r, testOwner), "the runner goes first, as it always has")
	events := eventsOn(t, r, r.runnerName(testOwner))
	require.Len(t, events, 1)
	assert.Equal(t, corev1.EventTypeWarning, events[0].Type)
	assert.Equal(t, reasonRunnerObjectLeftBehind, events[0].Reason)
	assert.Equal(t, "Secret", events[0].InvolvedObject.Kind)
	assert.Equal(t, "the-runners-token", string(events[0].InvolvedObject.UID), "the Event names the object that survived by its UID")
}

// TEST_SCENARIO: the sweep has just removed the runner and its claim is still terminating — its pod holds it until it exits. A reconcile of a new vm agent of that owner must not build a runner on that claim, whose disks go with it; it reports that it is waiting, ensures no machine, and asks to be looked at again soon.
func TestAReconcileWaitsForARunnerStillBeingRemoved(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, requeued := setupVMReconciler(t, agent)
	now := metav1.Now()
	_, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Create(ctx, &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{
			Name: r.runnerName(testOwner), Namespace: "test-agents",
			DeletionTimestamp: &now, Finalizers: []string{"kubernetes.io/pvc-protection"},
		},
		Spec: corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("10Gi")}}},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.client.AppsV1().Deployments("test-agents").Delete(ctx, r.runnerName(testOwner), metav1.DeleteOptions{}))

	require.NoError(t, r.Reconcile(ctx, agent))

	assert.False(t, runnerDeploymentExists(t, r, testOwner), "no runner is built on a claim that is going away")
	assert.Empty(t, node.puts, "no machine is ensured")
	msg := requireCondition(t, r, "my-agent", apiv1.ConditionAgentPodReady).Message
	assert.Contains(t, msg, "still being removed")
	assert.Equal(t, vmReadinessPoll, requeued.last())
}

// TEST_SCENARIO: the rollout sweep listed a runner just before the orphan sweep removed it. Its turn must update a runner that exists and never create one, or a runner nobody uses comes back, claim and all.
func TestTheRolloutSweepDoesNotBringBackARemovedRunner(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	stale := readyRunnerDeployment()
	require.NoError(t, r.client.AppsV1().Deployments("test-agents").Delete(ctx, stale.Name, metav1.DeleteOptions{}))
	cs := r.client.(*fake.Clientset)
	cs.PrependReactor("list", "deployments", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, &appsv1.DeploymentList{Items: []appsv1.Deployment{*stale}}, nil
	})
	cs.ClearActions()

	r.ReconcileRunnerRollout(ctx)

	assert.Zero(t, countActions(cs.Actions(), "create", "deployments"), "the rollout sweep created a runner")
}

// TEST_SCENARIO: a runner nobody can reach — its TLS Secret is gone — whose owner has no Agent of any kind. It is kept through the grace, since only an agent's reconcile creates a runner and one may be on its way, and removed after it, but its claim is kept and marked: nobody could ask the runner what it holds.
func TestAnUnreachableRunnerOfNoAgentIsRemovedAfterTheGrace(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.client.CoreV1().Secrets("test-agents").Delete(ctx, r.runnerTLSName(testOwner), metav1.DeleteOptions{}))
	r.runnerEndpoint = nil

	r.ReconcileOrphanMachines(ctx)
	assert.True(t, runnerClaimExists(t, r, testOwner), "an owner with an Agent keeps an unreachable runner")

	deleteAgent(t, r, "my-agent")
	r.ReconcileOrphanMachines(ctx)
	assert.True(t, runnerClaimExists(t, r, testOwner), "the runner is kept through the grace")

	r.orphans.since.Store(orphanOwnerlessPrefix+testOwner, time.Now().Add(-orphanGrace-time.Minute))
	_, err := r.client.CoreV1().Pods("test-agents").Create(ctx, ownerGatewayPod("10.0.0.9"), metav1.CreateOptions{})
	require.NoError(t, err)
	r.ReconcileOrphanMachines(ctx)
	assert.True(t, runnerDeploymentExists(t, r, testOwner), "the runner waits for the owner gateway's removal")

	require.NoError(t, r.client.CoreV1().Pods("test-agents").Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	r.ReconcileOrphanMachines(ctx)
	assert.False(t, runnerDeploymentExists(t, r, testOwner))
	require.True(t, runnerClaimExists(t, r, testOwner), "a claim nobody could see into is never deleted")
	claim, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Contains(t, claim.Annotations, annRunnerClaimKept)
}

// TEST_SCENARIO: on a cluster that shares its CRDs, a CRD event or a stale informer can make the owner's Agents read as none for a while, both in the cache and in a live List. An unreachable runner removed in that window must lose no disk: its claim is kept, and the Agent that shows up again builds its runner on that same claim, which drops the mark.
func TestAnEmptyListNeverCostsAnUnreachableRunnerItsDisks(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.client.CoreV1().Secrets("test-agents").Delete(ctx, r.runnerTLSName(testOwner), metav1.DeleteOptions{}))
	endpoint := r.runnerEndpoint
	r.runnerEndpoint = nil
	before, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)

	r.WithAgentCache(cache.NewGenericLister(cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}), AgentsGVR.GroupResource()))
	r.orphans.since.Store(orphanOwnerlessPrefix+testOwner, time.Now().Add(-orphanGrace-time.Minute))
	r.ReconcileOrphanMachines(ctx)
	assert.True(t, runnerDeploymentExists(t, r, testOwner), "an empty cache beside a live List that has the Agent removes nothing")
	assert.True(t, runnerClaimExists(t, r, testOwner))

	dyn := r.dynamic.(interface {
		PrependReactor(verb, resource string, reaction k8stesting.ReactionFunc)
	})
	dyn.PrependReactor("list", "agents", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, &unstructured.UnstructuredList{}, nil
	})
	r.orphans.since.Store(orphanOwnerlessPrefix+testOwner, time.Now().Add(-orphanGrace-time.Minute))
	r.ReconcileOrphanMachines(ctx)
	assert.False(t, runnerDeploymentExists(t, r, testOwner), "the runner itself goes")
	require.True(t, runnerClaimExists(t, r, testOwner), "the claim does not")

	r.agentCache, r.runnerEndpoint = nil, endpoint
	_, err = r.client.CoreV1().Secrets("test-agents").Create(ctx, runnerTLSSecret(), metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.Reconcile(ctx, agent))
	after, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, before.UID, after.UID, "the runner is built again on the same claim")
	assert.NotContains(t, after.Annotations, annRunnerClaimKept)
	assert.True(t, runnerDeploymentExists(t, r, testOwner))
}

// TEST_SCENARIO: on a cluster that shares its CRDs a live List of the owner's Agents can read empty for a while, and an Agent's workspace has no backup. A machine the informer cache's Agent still names is kept, and one both the List and the cache miss goes only after the grace, not on the sweep after the first empty List.
func TestAnEmptyListNeverCostsAMachineItsDisk(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.Contains(t, node.specs, "my-agent")

	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc})
	stored, err := r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Get(ctx, "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	require.NoError(t, indexer.Add(stored))
	r.WithAgentCache(cache.NewGenericLister(indexer, AgentsGVR.GroupResource()))

	r.dynamic.(interface {
		PrependReactor(verb, resource string, reaction k8stesting.ReactionFunc)
	}).PrependReactor("list", "agents", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, &unstructured.UnstructuredList{}, nil
	})

	r.ReconcileOrphanMachines(ctx)
	assert.Empty(t, node.deleted, "the machine the cache's Agent names is kept")

	require.NoError(t, indexer.Delete(stored))
	r.ReconcileOrphanMachines(ctx)
	assert.Empty(t, node.deleted, "the first sweep to find the machine unclaimed only records it")

	r.ReconcileOrphanMachines(ctx)
	assert.Empty(t, node.deleted, "a later sweep within the grace does not delete it either")

	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/my-agent", time.Now().Add(-orphanGrace-time.Minute))
	r.ReconcileOrphanMachines(ctx)
	assert.Equal(t, []string{"my-agent"}, node.deleted, "past the grace it goes")
}

// TEST_SCENARIO: the host runner serves every owner and its sweep reads the same List of Agents, so the same empty List must not cost a machine its disk there either: the machine goes only after the grace.
func TestTheHostRunnerSweepKeepsTheMachineTheFirstSweepFindsUnclaimed(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.Contains(t, node.specs, "my-agent")

	r.config.VM.Runner.HostAddress = "192.168.5.2"
	for name, sec := range map[string]*corev1.Secret{r.runnerName(""): runnerSecret(), r.runnerTLSName(""): runnerTLSSecret()} {
		sec.Name = name
		_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, sec, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	r.dynamic.(interface {
		PrependReactor(verb, resource string, reaction k8stesting.ReactionFunc)
	}).PrependReactor("list", "agents", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, &unstructured.UnstructuredList{}, nil
	})

	r.ReconcileOrphanMachines(ctx)
	assert.Empty(t, node.deleted, "the first sweep to find the machine unclaimed only records it")

	r.orphans.since.Store(orphanMachinePrefix+"/my-agent", time.Now().Add(-orphanGrace-time.Minute))
	r.ReconcileOrphanMachines(ctx)
	assert.Equal(t, []string{"my-agent"}, node.deleted, "past the grace it goes")
}

// TEST_SCENARIO: the grace runs from the last sweep that found a machine unclaimed, not from the first one ever. A machine an Agent claims again — a delete and a create under one name, mid-grace — starts over, or the next empty List would delete a machine that is live.
func TestAMachineClaimedAgainWaitsTheGraceAgain(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")

	r.ReconcileOrphanMachines(ctx)
	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/my-agent", time.Now().Add(-orphanGrace-time.Minute))

	createAgents(t, r, agent)
	r.ReconcileOrphanMachines(ctx)
	assert.Empty(t, node.deleted, "a machine a sweep finds claimed is kept, however long it was unclaimed before")

	deleteAgent(t, r, "my-agent")
	r.ReconcileOrphanMachines(ctx)
	assert.Empty(t, node.deleted, "and the grace runs from the claim, so the next unclaimed sweep keeps it")

	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/my-agent", time.Now().Add(-orphanGrace-time.Minute))
	r.ReconcileOrphanMachines(ctx)
	assert.Equal(t, []string{"my-agent"}, node.deleted, "past the grace from the claim it goes")
}

// TEST_SCENARIO: the sweep remembers an unclaimed machine by name until the grace passes. A machine the runner no longer holds must not stay in that record for the life of the process, and one the runner still holds must keep its time.
func TestTheSweepForgetsTheMachinesTheRunnerNoLongerHolds(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	deleteAgent(t, r, "my-agent")
	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/gone", time.Now().Add(-orphanGrace-time.Minute))

	r.ReconcileOrphanMachines(ctx)

	_, held := r.orphans.since.Load(orphanMachinePrefix + testOwner + "/gone")
	assert.False(t, held, "a machine the runner does not hold is forgotten")
	first, kept := r.orphans.since.Load(orphanMachinePrefix + testOwner + "/my-agent")
	require.True(t, kept, "the machine the runner still holds keeps its time")
	assert.WithinDuration(t, time.Now(), first.(time.Time), time.Minute)
	assert.Empty(t, node.deleted)
}

type unreadableAgentCache struct{}

var errUnreadableCache = stderrors.New("the agent cache cannot be read")

func (unreadableAgentCache) List(labels.Selector) ([]runtime.Object, error) {
	return nil, errUnreadableCache
}
func (unreadableAgentCache) Get(string) (runtime.Object, error) { return nil, errUnreadableCache }
func (unreadableAgentCache) ByNamespace(string) cache.GenericNamespaceLister {
	return unreadableAgentCache{}
}

// TEST_SCENARIO: the informer cache is the second opinion beside the sweep's live List, and the only one that survives a List that reads empty. A cache that cannot be read must therefore keep every machine, as it keeps the runner, rather than leave the List alone to decide.
func TestASweepThatCannotReadTheCacheCollectsNoMachine(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	r.WithAgentCache(unreadableAgentCache{})
	deleteAgent(t, r, "my-agent")
	r.orphans.since.Store(orphanMachinePrefix+testOwner+"/my-agent", time.Now().Add(-orphanGrace-time.Minute))

	r.ReconcileOrphanMachines(ctx)

	assert.Empty(t, node.deleted, "no machine goes on a List the cache could not second")
}

// TEST_SCENARIO: the sweep works on several owners' runners at once, so one runner that does not answer holds up its own owner and nobody else's. Each owner's machine read is held until all of them have arrived: a sweep that walked its owners one at a time never reaches the second, and one that read them at once collects every unused runner it reached.
func TestTheSweepReadsItsOwnersRunnersAtOnce(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(context.Background(), agent))
	leaveRunnerUnused(t, r, node)
	owners := []string{testOwner}
	for i := 1; i < sweepWorkers; i++ {
		owner := fmt.Sprintf("other-owner-%d", i)
		addRunner(t, r, owner)
		owners = append(owners, owner)
	}

	arrived, release := make(chan struct{}, sweepWorkers), make(chan struct{})
	read := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/machines" {
			select {
			case <-release:
			default:
				arrived <- struct{}{}
				<-release
			}
		}
		_, _ = w.Write([]byte("[]"))
	}))
	t.Cleanup(read.Close)
	r.runnerEndpoint = func(string) string { return read.URL }
	r.runnerMu.Lock()
	r.runners = nil
	r.runnerMu.Unlock()

	done := make(chan struct{})
	go func() {
		defer close(done)
		r.ReconcileOrphanMachines(context.Background())
	}()
	held := 0
	timeout := time.After(5 * time.Second)
	for held < len(owners) {
		select {
		case <-arrived:
			held++
		case <-timeout:
			close(release)
			<-done
			t.Fatalf("the sweep held %d of %d owners' runners at once: it walks its owners one at a time", held, len(owners))
		}
	}
	close(release)
	<-done

	for _, owner := range owners {
		assert.False(t, runnerDeploymentExists(t, r, owner), "the sweep left an unused runner of an owner it reached")
	}
}

// TEST_SCENARIO: the sweep removes an unused owner's runner only after its owner gateway is fully removed: while an owner gateway pod is still terminating the runner stays, and the next sweep finishes both.
func TestTheSweepKeepsTheRunnerUntilTheOwnerGatewayIsGone(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	leaveRunnerUnused(t, r, node)
	terminating, deleted := ownerGatewayPod("10.0.0.9"), metav1.Now()
	terminating.DeletionTimestamp = &deleted
	_, err := r.client.CoreV1().Pods("test-agents").Create(ctx, terminating, metav1.CreateOptions{})
	require.NoError(t, err)

	r.ReconcileOrphanMachines(ctx)
	assert.True(t, runnerDeploymentExists(t, r, testOwner), "the owner gateway is not gone yet")

	require.NoError(t, r.client.CoreV1().Pods("test-agents").Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	r.ReconcileOrphanMachines(ctx)
	assert.False(t, runnerDeploymentExists(t, r, testOwner))
}
