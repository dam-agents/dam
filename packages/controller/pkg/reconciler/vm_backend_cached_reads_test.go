// TEST_OVERVIEW: a steady reconcile reads its objects from the informer caches, and a read that disagrees with the live object is redone live rather than acted on.
package reconciler

import (
	"context"
	"maps"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/kubernetes/fake"
	corelisters "k8s.io/client-go/listers/core/v1"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"

	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_SCENARIO: a vm agent that is up is reconciled again and again while it runs — a machine poll, a pod event, a drift sweep. Each of those reconciles read its gateway StatefulSet three to four times, its runner Deployment twice and its runner's pods once, all live, and the runner's token and certificate twice each. The StatefulSet, the Deployment and the runner's pods are served from the informers the controller runs, and each runner Secret is read once, so a steady reconcile reads none of the cached kinds from the API server.
func TestASteadyVMReconcileReadsItsObjectsFromTheCaches(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	_, err := client.CoreV1().ServiceAccounts("test-agents").Create(ctx, &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{Name: "platform-vm-runner", Namespace: "test-agents", UID: "runner-sa"},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	r.config.VM.Runner.Resources = &corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("1Gi")},
		Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")},
	}
	clusterResizesPods(r, true)
	runnerPod(t, r, "1Gi", "16Gi")
	require.NoError(t, r.Reconcile(ctx, agent))
	markGatewayReady(t, r)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true})
	startCaches(t, r)

	reads := map[string]int{}
	require.Eventually(t, func() bool {
		client.ClearActions()
		require.NoError(t, r.Reconcile(ctx, agent))
		clear(reads)
		writes := 0
		for _, a := range client.Actions() {
			switch a.GetVerb() {
			case "get":
				reads["get "+a.GetResource().Resource+" "+a.(k8stesting.GetAction).GetName()]++
			case "list":
				reads["list "+a.GetResource().Resource]++
			default:
				writes++
			}
		}
		return writes == 0
	}, 5*time.Second, 20*time.Millisecond, "the reconciles settle into one that writes nothing")

	assert.Equal(t, metav1.ConditionTrue, readyCondition(t, r, "my-agent").Status)
	assert.Zero(t, reads["get statefulsets "+GatewayName("my-agent")], "the gateway StatefulSet comes from the cache")
	assert.Zero(t, reads["get deployments "+r.runnerName(testOwner)], "the runner Deployment comes from the cache")
	assert.Zero(t, reads["list pods"], "the runner's pods come from the cache")
	assert.Equal(t, 1, reads["get secrets "+r.runnerName(testOwner)], "the runner's token is read once")
	assert.Equal(t, 1, reads["get secrets "+r.runnerTLSName(testOwner)], "the runner's certificate is read once")
}

// UNIT_BOUNDARY_DESCRIPTION: the credential Secret watch main.go runs, with its selector and its transform, so the reconciler reads what production reads: every key, and one byte for each value that is set.
func startCredentialCache(t *testing.T, r *AgentReconciler) {
	t.Helper()
	factory := informers.NewSharedInformerFactoryWithOptions(r.client.(*fake.Clientset), 0, informers.WithNamespace("test-agents"),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) { opts.LabelSelector = CredentialSecretSelector }),
		informers.WithTransform(StripCredentialSecret))
	secrets := factory.Core().V1().Secrets()
	r.WithCredentialCache(secrets.Lister())
	factory.Start(t.Context().Done())
	require.True(t, cache.WaitForCacheSync(t.Context().Done(), secrets.Informer().HasSynced))
}

// TEST_SCENARIO: every reconcile listed its owner's credential Secrets live, payloads and all, to render the gateway. The watch the controller already runs on those Secrets answers instead, holding each key with one byte for a value that is set and no credential at all, and the gateway it renders is the one the live list rendered, so moving the read moves no gateway.
func TestTheCredentialCacheRendersTheGatewayTheLiveListDid(t *testing.T) {
	ctx := context.Background()
	render := func(cached bool) (*corev1.ConfigMap, *appsv1.StatefulSet, int) {
		agent := vmAgentCR()
		agent.Spec.GrantedConnectionIDs = []string{"conn-a"}
		r, _, _ := setupVMReconciler(t, agent)
		client := r.client.(*fake.Clientset)
		cred := credSecret("conn-a", "api.example.com")
		cred.Namespace = "test-agents"
		cred.Data["empty"] = nil
		_, err := client.CoreV1().Secrets("test-agents").Create(ctx, &cred, metav1.CreateOptions{})
		require.NoError(t, err)
		if cached {
			startCredentialCache(t, r)
		}
		client.ClearActions()
		require.NoError(t, r.Reconcile(ctx, agent))
		cm, err := client.CoreV1().ConfigMaps("test-agents").Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
		require.NoError(t, err)
		return cm, getStatefulSet(t, r, GatewayName("my-agent")), clientActions(r, "list", "secrets")
	}
	liveCM, liveSS, liveLists := render(false)
	cachedCM, cachedSS, cachedLists := render(true)

	require.Contains(t, liveCM.Data["envoy.yaml"], "api.example.com", "the granted connection reached the gateway")
	assert.Equal(t, liveCM.Data, cachedCM.Data)
	assert.Equal(t, liveSS.Spec.Template, cachedSS.Spec.Template)
	assert.Equal(t, 1, liveLists)
	assert.Zero(t, cachedLists, "the reconcile listed the owner's credential Secrets live")
}

// TEST_SCENARIO: the credential Secret cache holds no credential: every key stays, so the render still knows which files exist, a value that is set becomes one byte and an empty one stays empty, and nothing of the value is kept.
func TestTheCredentialCacheHoldsNoCredentialBytes(t *testing.T) {
	cred := credSecret("conn-a", "api.example.com")
	cred.Data["token"] = []byte("s3cr3t-value")
	cred.Data["empty"] = nil
	cred.StringData = map[string]string{"also": "s3cr3t-value"}

	got, err := StripCredentialSecret(&cred)

	require.NoError(t, err)
	stripped := got.(*corev1.Secret)
	assert.Equal(t, map[string][]byte{sdsFileKeyForHost("api.example.com"): {1}, "token": {1}, "empty": {}}, stripped.Data)
	assert.Nil(t, stripped.StringData)
}

// TEST_SCENARIO: the runner pod cache can hold a pod from before its last change. A resize sent from it carries that old resourceVersion, so the API server refuses it rather than applying it over the change, and the resize is decided again from a live read of the pod.
func TestAResizeFromAStalePodIsRefusedAndRedoneLive(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	r.config.VM.Runner.Resources = &corev1.ResourceRequirements{
		Requests: corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("1Gi")},
		Limits:   corev1.ResourceList{corev1.ResourceMemory: resource.MustParse("16Gi")},
	}
	clusterResizesPods(r, true)
	runnerPod(t, r, "1Gi", "16Gi")
	pods := client.CoreV1().Pods("test-agents")
	stale, err := pods.Get(ctx, r.runnerName(testOwner)+"-abc", metav1.GetOptions{})
	require.NoError(t, err)
	changed := stale.DeepCopy()
	changed.Labels["changed"] = "after the cache read"
	_, err = pods.Update(ctx, changed, metav1.UpdateOptions{})
	require.NoError(t, err)
	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc})
	require.NoError(t, indexer.Add(stale))
	r.WithRunnerCaches(staleInformer(&appsv1.Deployment{}), corelisters.NewPodLister(indexer))
	client.ClearActions()

	r.resizeRunnerPod(ctx, testOwner, runnerDemand{memoryMiB: 4096, vCPUs: 4})

	assert.Equal(t, 2, resizeCalls(r), "the resize from the stale pod was refused and sent again")
	pod, err := pods.Get(ctx, r.runnerName(testOwner)+"-abc", metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "after the cache read", pod.Labels["changed"], "the change the cache had not seen is kept")
	assert.NotEqual(t, "1Gi", runnerPodRequest(t, r), "and the resize landed on the current pod")
}

// TEST_SCENARIO: right after the reconcile updates the gateway's template, the informer still holds the StatefulSet as it was, whose pod is ready on the current revision. A readiness check on that copy would call the gateway ready while it is about to roll, so the reconcile reads its own update, whose generation the StatefulSet controller has not observed yet.
func TestAReconcileReadsItsOwnStatefulSetUpdate(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	require.NoError(t, r.Reconcile(ctx, agent))
	markGatewayReady(t, r)
	ss, err := client.AppsV1().StatefulSets("test-agents").Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	pod, err := client.CoreV1().Pods("test-agents").Get(ctx, GatewayName("my-agent")+"-0", metav1.GetOptions{})
	require.NoError(t, err)
	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc})
	require.NoError(t, indexer.Add(pod))
	r.WithPodCache(corelisters.NewPodLister(indexer)).WithStatefulSetCache(staleInformer(&appsv1.StatefulSet{}, ss))
	require.True(t, r.podCurrentAndReady(ctx, GatewayName("my-agent")))

	desired := ss.DeepCopy()
	desired.Spec.Template.Annotations = map[string]string{"changed": "yes"}
	require.NoError(t, r.applyStatefulSet(ctx, desired, true))

	assert.False(t, r.podCurrentAndReady(ctx, GatewayName("my-agent")), "the gateway is rolling to the new template")
}

// TEST_SCENARIO: the StatefulSet and its pods come from two caches, so the pod can be the newer of the two: a pod the StatefulSet controller just created on a new revision, not ready yet, looks stuck on a superseded revision against a cached StatefulSet that has not seen the new one. It is deleted only when a live read still finds it stuck.
func TestAPodNewerThanTheCachedStatefulSetIsNotForceRolled(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	require.NoError(t, r.Reconcile(ctx, agent))
	sets := client.AppsV1().StatefulSets("test-agents")
	ss, err := sets.Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	ss.Status.ObservedGeneration, ss.Status.UpdateRevision = ss.Generation, "rev-1"
	cached := ss.DeepCopy()
	ss.Status.UpdateRevision = "rev-2"
	_, err = sets.UpdateStatus(ctx, ss, metav1.UpdateOptions{})
	require.NoError(t, err)
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName("my-agent") + "-0", Namespace: "test-agents",
			Labels: maps.Clone(ss.Spec.Selector.MatchLabels)},
	}
	pod.Labels["controller-revision-hash"] = "rev-2"
	_, err = client.CoreV1().Pods("test-agents").Create(ctx, pod, metav1.CreateOptions{})
	require.NoError(t, err)
	indexer := cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc})
	require.NoError(t, indexer.Add(pod))
	r.WithPodCache(corelisters.NewPodLister(indexer)).WithStatefulSetCache(staleInformer(&appsv1.StatefulSet{}, cached))

	require.NoError(t, r.forceRollStuckPod(ctx, "test-agents", GatewayName("my-agent")))

	_, err = client.CoreV1().Pods("test-agents").Get(ctx, pod.Name, metav1.GetOptions{})
	assert.NoError(t, err, "the pod on the current revision is left to start")
}
