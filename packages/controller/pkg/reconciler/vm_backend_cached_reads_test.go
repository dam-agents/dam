// TEST_OVERVIEW: a steady reconcile reads its objects from the informer caches, and a read that disagrees with the live object is redone live rather than acted on.
package reconciler

import (
	"context"
	stderrors "errors"
	"maps"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/kubernetes/fake"
	corelisters "k8s.io/client-go/listers/core/v1"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// UNIT_BOUNDARY_DESCRIPTION: what a reconcile asked the API server for: its typed calls, its dynamic ones — which the Certificates arrive through — and the typed writes, which are what says a reconcile still had work. A watch is neither, since only an informer makes one, and a dynamic write is not a child's: the Agent's own status is patched on every reconcile.
func reconcileCalls(typed *fake.Clientset, dyn *dynfake.FakeDynamicClient) (map[string]int, int) {
	reads, writes := map[string]int{}, 0
	for _, a := range typed.Actions() {
		switch a.GetVerb() {
		case "get":
			reads["get "+a.GetResource().Resource+" "+a.(k8stesting.GetAction).GetName()]++
		case "list":
			reads["list "+a.GetResource().Resource]++
		case "watch":
		default:
			writes++
		}
	}
	for _, a := range dyn.Actions() {
		switch a.GetVerb() {
		case "get":
			reads["dyn get "+a.GetResource().Resource+" "+a.(k8stesting.GetAction).GetName()]++
		case "list":
			reads["dyn list "+a.GetResource().Resource]++
		}
	}
	return reads, writes
}

// UNIT_BOUNDARY_DESCRIPTION: what one of the child caches holds for an object, as the reconcile reads it — the informer's copy, or a write the informer has not seen yet.
func cachedChildObject[T runtime.Object](t *testing.T, c *childObjects[T], name string) (T, bool) {
	t.Helper()
	return c.get("test-agents", name)
}

// UNIT_BOUNDARY_DESCRIPTION: a ConfigMap as the cache of it holds one.
func digestedConfigMap(cm *corev1.ConfigMap) *corev1.ConfigMap {
	digested := cm.DeepCopy()
	digestConfigMap(digested)
	return digested
}

// UNIT_BOUNDARY_DESCRIPTION: a vm agent whose machine is up, reconciled once and then handed the informers the controller runs, over the fake clients — the state every test of a cached read starts from.
func runningVMWithCaches(t *testing.T) (*AgentReconciler, *fakeNode, *apiv1.Agent) {
	t.Helper()
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	versionSecretWrites(client)
	labelConfiguredSecrets(t, r)
	_, err := client.CoreV1().ServiceAccounts("test-agents").Create(ctx, &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{Name: "platform-vm-runner", Namespace: "test-agents", UID: "runner-sa",
			Labels: map[string]string{"app.kubernetes.io/component": vmRunnerComponent}},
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
	return r, node, agent
}

// TEST_SCENARIO: a vm agent that is up is reconciled again and again while it runs — a machine poll, a pod event, a drift sweep. Each of those reconciles read its gateway StatefulSet three to four times, its runner Deployment twice and its runner's pods once, all live, ten child kinds of the agent and its owner's runner, each compared against a live GET, and the agent's leaf Secret along with the runner's token and certificate once each, a whole read for one key of a pass that changed nothing. The StatefulSet, the Deployment and the runner's pods are served from the informers the controller runs, the child kinds from theirs, and the three Secrets from the watches that hold their metadata alone, so a steady reconcile reads nothing live at all. The same holds for the Agent's two release-namespace AuthorizationPolicies, which the release namespace's watch answers.
func TestASteadyVMReconcileReadsItsObjectsFromTheCaches(t *testing.T) {
	ctx := context.Background()
	r, _, agent := runningVMWithCaches(t)
	client := r.client.(*fake.Clientset)
	dyn := r.dynamic.(*dynfake.FakeDynamicClient)

	var reads map[string]int
	require.Eventually(t, func() bool {
		client.ClearActions()
		dyn.ClearActions()
		require.NoError(t, r.Reconcile(ctx, agent))
		var writes int
		reads, writes = reconcileCalls(client, dyn)
		return writes == 0 && reads["get secrets "+EnvoyLeafSecretName("my-agent")] == 0 &&
			reads["get secrets "+r.runnerName(testOwner)] == 0 && reads["get secrets "+r.runnerTLSName(testOwner)] == 0
	}, 5*time.Second, 20*time.Millisecond, "the reconciles settle into one that reads no Secret and writes nothing")

	assert.Equal(t, metav1.ConditionTrue, readyCondition(t, r, "my-agent").Status)
	assert.Zero(t, reads["get statefulsets "+GatewayName("my-agent")], "the gateway StatefulSet comes from the cache")
	assert.Zero(t, reads["get deployments "+r.runnerName(testOwner)], "the runner Deployment comes from the cache")
	assert.Zero(t, reads["list pods"], "the runner's pods come from the cache")
	assert.Zero(t, reads["get configmaps "+EnvoyBootstrapName("my-agent")], "the envoy bootstrap ConfigMap comes from the cache")
	assert.Zero(t, reads["get serviceaccounts my-agent"], "the agent's ServiceAccount comes from the cache")
	assert.Equal(t, 1, reads["get serviceaccounts "+r.config.VM.Runner.ServiceAccountName], "the runner's ServiceAccount is read live, since its UID stamps every runner object")
	assert.Zero(t, reads["get services my-agent"], "the agent's Service comes from the cache")
	assert.Zero(t, reads["get services "+r.runnerName(testOwner)], "the runner's Service comes from the cache")
	assert.Zero(t, reads["get networkpolicies my-agent-gateway-ingress"], "the gateway's ingress NetworkPolicy comes from the cache")
	assert.Zero(t, reads["get networkpolicies my-agent-gateway-egress"], "the gateway's egress NetworkPolicy comes from the cache")
	assert.Zero(t, reads["get networkpolicies "+r.runnerName(testOwner)+"-ingress"], "the runner's NetworkPolicy comes from the cache")
	assert.Zero(t, reads["dyn get certificates "+EnvoyLeafSecretName("my-agent")], "the agent's leaf Certificate comes from the cache")
	assert.Zero(t, reads["dyn get certificates "+r.runnerTLSName(testOwner)], "the runner's Certificate comes from the cache")
	assert.Zero(t, reads["dyn get authorizationpolicies my-agent-harness-allow"], "the harness AuthorizationPolicy comes from the cache")
	assert.Zero(t, reads["dyn get authorizationpolicies my-agent-extauthz-allow"], "the ext-authz AuthorizationPolicy comes from the cache")
	assert.Zero(t, reads["get secrets "+EnvoyLeafSecretName("my-agent")], "the machine's MITM CA is served from the key the watch was read for")
	assert.Zero(t, reads["get secrets "+r.runnerName(testOwner)], "so is the runner's token")
	assert.Zero(t, reads["get secrets "+r.runnerTLSName(testOwner)], "and the CA the runner is dialled with")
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

// TEST_SCENARIO: an Agent's two AuthorizationPolicies live beside the api-server, in the release namespace, where a delete cannot be cascaded from the Agent and the release-namespace sweep is the only backstop. A policy deleted by hand is repaired by the next reconcile: the watch misses it, the miss is read live and the policy is written again.
func TestADeletedAuthorizationPolicyIsWrittenAgain(t *testing.T) {
	ctx := context.Background()
	r, _, agent := runningVMWithCaches(t)
	policies := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace)
	for _, name := range []string{"my-agent-harness-allow", "my-agent-extauthz-allow"} {
		require.NoError(t, policies.Delete(ctx, name, metav1.DeleteOptions{}))
	}
	require.Eventually(t, func() bool {
		_, harness := r.authzPolicyCache.get(r.config.ReleaseNamespace, "my-agent-harness-allow")
		_, extAuthz := r.authzPolicyCache.get(r.config.ReleaseNamespace, "my-agent-extauthz-allow")
		return !harness && !extAuthz
	}, 5*time.Second, 20*time.Millisecond, "the watch saw the deletes")

	require.NoError(t, r.Reconcile(ctx, agent))

	for _, name := range []string{"my-agent-harness-allow", "my-agent-extauthz-allow"} {
		_, err := policies.Get(ctx, name, metav1.GetOptions{})
		assert.NoError(t, err, "the deleted AuthorizationPolicy %s is written again", name)
	}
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

// TEST_SCENARIO: every child of a running vm agent was read live before it was compared, so a cache that answered "nothing to do" was the only thing standing between the agent and ten GETs a reconcile. That answer is only as good as the cache: a child someone deletes, or edits by hand, must be repaired by the next reconcile, which reads the live object once and writes it back.
func TestADeletedOrHandEditedChildIsRepaired(t *testing.T) {
	ctx := context.Background()
	r, _, agent := runningVMWithCaches(t)
	client := r.client.(*fake.Clientset)
	dyn := r.dynamic.(*dynfake.FakeDynamicClient)
	accounts, configMaps := client.CoreV1().ServiceAccounts("test-agents"), client.CoreV1().ConfigMaps("test-agents")
	bootstrap, err := configMaps.Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	rendered := bootstrap.Data["envoy.yaml"]
	require.NotEmpty(t, rendered)

	require.NoError(t, accounts.Delete(ctx, "my-agent", metav1.DeleteOptions{}))
	edited := bootstrap.DeepCopy()
	edited.Data["envoy.yaml"] = "edited by hand"
	_, err = configMaps.Update(ctx, edited, metav1.UpdateOptions{})
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		_, accountCached := cachedChildObject[*corev1.ServiceAccount](t, r.agentAccountCache, "my-agent")
		cached, cmCached := cachedChildObject[*corev1.ConfigMap](t, r.configMapCache, EnvoyBootstrapName("my-agent"))
		return !accountCached && cmCached && cached.Data["envoy.yaml"] == valueDigest("edited by hand")
	}, 5*time.Second, 20*time.Millisecond, "the informers saw the delete and the edit")

	client.ClearActions()
	dyn.ClearActions()
	require.NoError(t, r.Reconcile(ctx, agent))
	reads, _ := reconcileCalls(client, dyn)

	assert.Equal(t, 1, reads["get serviceaccounts my-agent"], "the deleted ServiceAccount is read live")
	assert.Equal(t, 1, reads["get configmaps "+EnvoyBootstrapName("my-agent")], "the edited ConfigMap is read live")
	assert.Zero(t, reads["get networkpolicies my-agent-gateway-ingress"], "a child nobody touched is still served from the cache")
	assert.Zero(t, reads["dyn get certificates "+EnvoyLeafSecretName("my-agent")], "and so is the agent's Certificate")
	_, err = accounts.Get(ctx, "my-agent", metav1.GetOptions{})
	assert.NoError(t, err, "and the ServiceAccount is created again")
	repaired, err := configMaps.Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, rendered, repaired.Data["envoy.yaml"], "and the hand edit is written over with what the reconcile rendered")
}

// TEST_SCENARIO: the envoy bootstrap ConfigMap carries the rendered Envoy YAML, tens of kilobytes per agent, and a controller that kept every agent's copy in memory to compare it would hold the whole fleet's proxies. The cache keeps a digest of each value instead, and a reconcile compares those and writes from the render.
func TestTheConfigMapCacheHoldsDigestsNotTheYAML(t *testing.T) {
	ctx := context.Background()
	r, _, _ := runningVMWithCaches(t)
	live, err := r.client.CoreV1().ConfigMaps("test-agents").Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	require.Contains(t, live.Data["envoy.yaml"], "static_resources", "the live ConfigMap holds the rendered YAML")
	cached, ok := cachedChildObject[*corev1.ConfigMap](t, r.configMapCache, EnvoyBootstrapName("my-agent"))
	require.True(t, ok)

	require.Len(t, cached.Data, len(live.Data), "the cache holds the same keys")
	for key, value := range live.Data {
		assert.Equal(t, valueDigest(value), cached.Data[key], "key %s is held as its digest", key)
		assert.Len(t, cached.Data[key], len(configMapDigestPrefix)+64, "key %s is a sha256 digest", key)
	}
	assert.NotContains(t, cached.Data["envoy.yaml"], "static_resources", "the rendered YAML is not in the cache")
}

// TEST_SCENARIO: a reconcile writes one value and decides another before the informer has seen the write — the agent's spec changed back, its credentials changed twice, a rollback. The informer's copy still holds the value from before the write and agrees with the new one, so a cache read on its own would skip the correction and leave the cluster on the value nobody asked for. The write's response answers in its place until the informer catches up.
func TestAValueThatRevertsBeforeTheInformerSawTheWriteIsWrittenAgain(t *testing.T) {
	ctx := context.Background()
	r, _, _ := runningVMWithCaches(t)
	client := r.client.(*fake.Clientset)
	configMaps := client.CoreV1().ConfigMaps("test-agents")
	rendered, err := configMaps.Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)

	// UNIT_BOUNDARY_DESCRIPTION: the API server stamps a resourceVersion on every write and the cache compares them to know which copy is newer, so this test's ConfigMap writes carry them.
	version := int64(200)
	client.PrependReactor("*", "configmaps", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if write, ok := action.(interface{ GetObject() runtime.Object }); ok && (action.GetVerb() == "create" || action.GetVerb() == "update") {
			m, err := apimeta.Accessor(write.GetObject())
			if err != nil {
				return true, nil, err
			}
			version++
			m.SetResourceVersion(strconv.FormatInt(version, 10))
		}
		return false, nil, nil
	})
	// UNIT_BOUNDARY_DESCRIPTION: the informers hold what the cluster held before the write below and never see it, which is the window this test is about.
	held := digestedConfigMap(rendered)
	held.ResourceVersion = "100"
	r.WithChildCaches(
		staleInformer(&corev1.ConfigMap{}, held),
		staleInformer(&corev1.Service{}), staleInformer(&corev1.Service{}),
		staleInformer(&corev1.ServiceAccount{}), staleInformer(&networkingv1.NetworkPolicy{}),
		staleInformer(&unstructured.Unstructured{}))

	next := rendered.DeepCopy()
	next.Data["envoy.yaml"] = "the render that came and went"
	require.NoError(t, r.applyConfigMap(ctx, next))
	written, err := configMaps.Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	require.Equal(t, "the render that came and went", written.Data["envoy.yaml"], "the write lands")

	client.ClearActions()
	require.NoError(t, r.applyConfigMap(ctx, rendered))
	liveReads := clientActions(r, "get", "configmaps")
	reverted, err := configMaps.Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, rendered.Data, reverted.Data, "the value that reverted is written over the one the informer never saw")
	assert.Equal(t, 1, liveReads, "the informer's older copy is not taken as the answer")
}

// TEST_SCENARIO: comparing a cached copy that differs runs the sync, and the sync of a NetworkPolicy stamps the cached copy's resourceVersion onto the desired object. If the object was deleted in between, the reconcile's live read finds nothing and creates it — and the API server refuses a create that carries a resourceVersion, so the policy would stay missing until the cache forgot it.
func TestADeletedObjectIsCreatedWithoutAStaleResourceVersion(t *testing.T) {
	ctx := context.Background()
	r, _, agent := runningVMWithCaches(t)
	client := r.client.(*fake.Clientset)
	cached := BuildGatewayIngressNetworkPolicy("my-agent", "another-owner", r.config, agentOwnerRef(agent))
	cached.ResourceVersion = "7"
	r.WithChildCaches(
		staleInformer(&corev1.ConfigMap{}),
		staleInformer(&corev1.Service{}), staleInformer(&corev1.Service{}),
		staleInformer(&corev1.ServiceAccount{}), staleInformer(&networkingv1.NetworkPolicy{}, cached),
		staleInformer(&unstructured.Unstructured{}))
	// UNIT_BOUNDARY_DESCRIPTION: the API server refuses a create that carries a resourceVersion, and so does the fake one here.
	client.PrependReactor("create", "networkpolicies", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if np := action.(k8stesting.CreateAction).GetObject().(*networkingv1.NetworkPolicy); np.ResourceVersion != "" {
			return true, nil, k8serrors.NewBadRequest("resourceVersion should not be set on objects to be created")
		}
		return false, nil, nil
	})
	require.NoError(t, client.NetworkingV1().NetworkPolicies("test-agents").Delete(ctx, cached.Name, metav1.DeleteOptions{}))

	desired := BuildGatewayIngressNetworkPolicy("my-agent", testOwner, r.config, agentOwnerRef(agent))
	require.NoError(t, r.applyNetworkPolicy(ctx, desired))
	live, err := client.NetworkingV1().NetworkPolicies("test-agents").Get(ctx, desired.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, desired.Spec, live.Spec, "the NetworkPolicy is created again")
}

// TEST_SCENARIO: a watch-list hands the informer the same object twice, so its transform runs twice on it; a transform that digests what it already digested would leave every value looking changed and every reconcile reading live. The transform also drops what could carry the render beside the data — a last-applied annotation holds the whole YAML.
func TestTheConfigMapDigestTransformIsIdempotent(t *testing.T) {
	cm := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: "cm", Namespace: "test-agents", Annotations: map[string]string{
			"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"envoy.yaml":"static_resources: []"}}`,
		}},
		Data: map[string]string{
			"envoy.yaml":            "static_resources: []",
			"a-render-of-ours":      "sha256:" + strings.Repeat("ab", 32),
			"prefixed-not-a-digest": "sha256:" + strings.Repeat("z", 64),
			"prefix-alone":          configMapDigestPrefix,
		},
		BinaryData: map[string][]byte{"blob": {1, 2, 3}},
	}
	once, err := DigestConfigMapData(cm.DeepCopy())
	require.NoError(t, err)
	twice, err := DigestConfigMapData(once.(*corev1.ConfigMap).DeepCopy())
	require.NoError(t, err)

	assert.Equal(t, once, twice, "the second pass changes nothing")
	digested := once.(*corev1.ConfigMap)
	assert.Regexp(t, `^sha256:[0-9a-f]{64}$`, digested.Data["envoy.yaml"])
	already := "sha256:" + strings.Repeat("ab", 32)
	assert.Equal(t, already, digested.Data["a-render-of-ours"], "a digest is left as it is")
	for key := range map[string]struct{}{"prefixed-not-a-digest": {}, "prefix-alone": {}} {
		assert.NotEqual(t, cm.Data[key], digested.Data[key], "a value that only starts like a digest is digested")
		assert.Regexp(t, `^sha256:[0-9a-f]{64}$`, digested.Data[key], "key %s", key)
	}
	assert.Empty(t, digested.Annotations, "a last-applied annotation could hold the whole render")
	assert.Empty(t, digested.BinaryData)
	assert.Empty(t, digested.ManagedFields)
}

// TEST_SCENARIO: a runner is removed and one is needed for its owner again a moment later — the owner's last agent stopped and a new one started, or the sweep removing a dead runner's objects while a live one is made. The controller's own delete leaves the informer holding the runner's NetworkPolicy, and a cache that answered with it would skip the create, so the new runner serves its machine API to anyone.
func TestANetworkPolicyTheControllerDeletedIsRecreated(t *testing.T) {
	ctx := context.Background()
	r, _, _ := runningVMWithCaches(t)
	client := r.client.(*fake.Clientset)
	policies := client.NetworkingV1().NetworkPolicies("test-agents")
	np, err := policies.Get(ctx, r.runnerName(testOwner)+"-ingress", metav1.GetOptions{})
	require.NoError(t, err)
	// UNIT_BOUNDARY_DESCRIPTION: the informer keeps the policy the controller is about to delete, which is the window this test is about.
	r.WithChildCaches(
		staleInformer(&corev1.ConfigMap{}),
		staleInformer(&corev1.Service{}), staleInformer(&corev1.Service{}),
		staleInformer(&corev1.ServiceAccount{}), staleInformer(&networkingv1.NetworkPolicy{}, np),
		staleInformer(&unstructured.Unstructured{}))

	require.True(t, r.deleteRunner(ctx, testOwner, false), "the owner's runner is removed")
	_, err = policies.Get(ctx, np.Name, metav1.GetOptions{})
	require.True(t, k8serrors.IsNotFound(err), "with the policy that gates its machine API")

	require.NoError(t, r.applyNetworkPolicy(ctx, np.DeepCopy()))
	live, err := policies.Get(ctx, np.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, np.Spec, live.Spec, "the copy the informer still holds does not stand in for the policy that was deleted")
}

// UNIT_BOUNDARY_DESCRIPTION: the labels the cluster's Secrets carry and the fixtures do not, so the watches a test starts find them as they find the leaves cert-manager issues and the runner's own Secrets.
func labelConfiguredSecrets(t *testing.T, r *AgentReconciler) {
	t.Helper()
	ctx := context.Background()
	secrets := r.client.CoreV1().Secrets("test-agents")
	for name, labels := range map[string]map[string]string{
		EnvoyLeafSecretName("my-agent"): {LabelAgent: "my-agent", labelEnvoyLeaf: "my-agent"},
		r.runnerName(testOwner):         vmRunnerLabels(testOwner, r.config.ReleaseName),
		r.runnerTLSName(testOwner):      vmRunnerLabels(testOwner, r.config.ReleaseName),
	} {
		sec, err := secrets.Get(ctx, name, metav1.GetOptions{})
		require.NoError(t, err)
		sec.Labels = labels
		_, err = secrets.Update(ctx, sec, metav1.UpdateOptions{})
		require.NoError(t, err)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the fake clientset neither sets a resourceVersion nor moves one, so a Secret written twice would look the same to the watch and the Scheme would always win. This stamps a new one on every Secret write, as the API server does.
func versionSecretWrites(client *fake.Clientset) {
	version := int64(500)
	client.PrependReactor("*", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		write, ok := action.(interface{ GetObject() runtime.Object })
		if !ok || action.GetVerb() != "create" && action.GetVerb() != "update" {
			return false, nil, nil
		}
		obj, err := apimeta.Accessor(write.GetObject())
		if err != nil {
			return true, nil, err
		}
		version++
		obj.SetResourceVersion(strconv.FormatInt(version, 10))
		return false, nil, nil
	})
}

// TEST_SCENARIO: the leaves and the runner Secrets hold the gateway's MITM CA, the runner's token and its serving key, and the controller's memory is no place for any of them: the watch keeps the metadata a reconcile decides with — the version, the labels, the owner references — and nothing of a payload. An annotation goes too, since the manifest `kubectl apply` records there holds every value the Secret carries.
func TestTheSecretCacheHoldsNoSecretPayload(t *testing.T) {
	sec := leafSecret()
	sec.Data = map[string][]byte{"ca.crt": []byte("-----BEGIN CERTIFICATE-----"), "tls.key": []byte("KEY")}
	sec.StringData = map[string]string{"also": "KEY"}
	sec.Labels = map[string]string{labelEnvoyLeaf: "my-agent"}
	sec.Annotations = map[string]string{"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"tls.key":"KEY"}}`}
	sec.OwnerReferences = []metav1.OwnerReference{{Kind: "Agent", Name: "my-agent", UID: "agent-uid"}}
	sec.ResourceVersion = "42"

	stripped, err := StripAgentSecret(sec)

	require.NoError(t, err)
	kept := stripped.(*corev1.Secret)
	assert.Empty(t, kept.Data, "no payload is held")
	assert.Nil(t, kept.StringData)
	assert.Nil(t, kept.Annotations, "nor the manifest an apply left behind, which carries the payload too")
	assert.Equal(t, "42", kept.ResourceVersion, "the version is what a remembered key is held against")
	assert.Equal(t, sec.Labels, kept.Labels)
	assert.Equal(t, sec.OwnerReferences, kept.OwnerReferences, "and the owner references are what an owner check reads")
}

// TEST_SCENARIO: cert-manager renews the gateway's leaf and the runner's certificate behind the controller's back, and a read served from the key remembered under the version before the renewal would run a machine under a CA that has expired. The watch reports the new version, the reconcile reads each Secret live once, and what the new version holds reaches the machine and the api-server.
func TestARotatedSecretIsReadLiveOnceAndUsed(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	versionSecretWrites(client)
	labelConfiguredSecrets(t, r)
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
	for i := 0; i < 3; i++ {
		require.NoError(t, r.Reconcile(ctx, agent))
	}

	rotate := func(name string, data map[string][]byte) {
		sec := getSecret(t, r, name)
		sec.Data = data
		updated, err := client.CoreV1().Secrets("test-agents").Update(ctx, sec, metav1.UpdateOptions{})
		require.NoError(t, err)
		require.Eventually(t, func() bool {
			cached, ok := r.cachedSecret(name)
			return ok && cached.ResourceVersion == updated.ResourceVersion
		}, 5*time.Second, 10*time.Millisecond, "the watch holds the version the renewal wrote")
	}
	rotate(EnvoyLeafSecretName("my-agent"), map[string][]byte{"ca.crt": []byte("RENEWED-MITM-CA")})
	rotate(r.runnerTLSName(testOwner), map[string][]byte{"ca.crt": []byte("RENEWED-RUNNER-CA"), "tls.crt": []byte("CERT"), "tls.key": []byte("KEY")})

	client.ClearActions()
	require.NoError(t, r.Reconcile(ctx, agent))

	assert.Equal(t, 1, clientActionsOf(r, client, "get", "secrets", EnvoyLeafSecretName("my-agent")), "the renewed leaf is read live once")
	assert.Equal(t, 1, clientActionsOf(r, client, "get", "secrets", r.runnerTLSName(testOwner)), "and so is the renewed certificate")
	assert.Equal(t, "RENEWED-MITM-CA", node.spec("my-agent").CACert, "the machine trusts the renewed gateway CA")
	assert.Equal(t, []byte("RENEWED-RUNNER-CA"), getSecret(t, r, r.runnerUsageName(testOwner)).Data["ca.crt"], "and the api-server is handed the renewed CA the runner is dialled with")
}

// TEST_SCENARIO: a leaf issued before its Certificate carried the leaf label is in no watch, and a machine must still trust its gateway's CA: a watch that does not hold a Secret is a read, never an answer that it is missing. The reconcile reads it live, the machine spec carries the CA, and nothing about the machine changes.
func TestALeafSecretWithoutTheLabelIsStillReadLive(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	versionSecretWrites(client)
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

	client.ClearActions()
	require.NoError(t, r.Reconcile(ctx, agent))

	assert.NotZero(t, clientActionsOf(r, client, "get", "secrets", EnvoyLeafSecretName("my-agent")), "no watch holds an unlabelled leaf, so it is read live")
	assert.Equal(t, "MITM-CA", node.spec("my-agent").CACert, "and the machine trusts the CA it carries")
	_, memoized := r.secretMemo.Load(EnvoyLeafSecretName("my-agent"))
	assert.False(t, memoized, "and nothing of it is remembered: no watch would ever report it deleted, so nothing could take the entry back")
}

// UNIT_BOUNDARY_DESCRIPTION: how often one reconcile asked the API server for one named object, as the fake clientset recorded it.
func clientActionsOf(r *AgentReconciler, client *fake.Clientset, verb, resource, name string) int {
	n := 0
	for _, a := range client.Actions() {
		if a.GetVerb() == verb && a.GetResource().Resource == resource && a.(k8stesting.GetAction).GetName() == name {
			n++
		}
	}
	return n
}

// TEST_SCENARIO: the controller deletes an agent's leaf Secret when the agent moves to its owner's gateway, and the watch keeps that Secret until it delivers the delete. A leaf served from there is the MITM CA of a gateway the agent has left, so the machine would trust it instead of the owner gateway's leaf: the delete drops what is remembered of the Secret, and the read that follows goes to the API server and falls back to the owner gateway's leaf at once.
func TestAControllerDeleteStopsTheCacheServingTheSecret(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	leaf := getSecret(t, r, EnvoyLeafSecretName("my-agent"))
	leaf.Labels, leaf.ResourceVersion = map[string]string{labelEnvoyLeaf: "my-agent"}, "9"
	r.WithSecretCaches(staleInformer(&corev1.Secret{}, leaf), staleInformer(&corev1.Secret{}))
	r.rememberSecretKey(leaf, "ca.crt")
	_, cached := r.cachedSecretKey(EnvoyLeafSecretName("my-agent"), "ca.crt")
	require.True(t, cached, "the watch serves the leaf before the delete")

	r.deleteOwnGateway(ctx, "my-agent")

	_, cached = r.cachedSecret(EnvoyLeafSecretName("my-agent"))
	assert.False(t, cached, "the watch still holds the deleted Secret, and nothing is served from it")
	client.ClearActions()
	_, err := r.envoyLeafSecret(ctx, "my-agent", testOwner, nil)
	assert.Error(t, err, "the deleted leaf is not found live either")
	assert.Equal(t, 1, clientActionsOf(r, client, "get", "secrets", ownerGatewayName(r.config.ReleaseName, testOwner)+ownerGatewayLeafSuffix),
		"so the read falls back to the owner gateway's leaf, which is the CA the machine must trust")
}

// TEST_SCENARIO: the watch's copy of the runner's certificate can be the one cert-manager renewed after it. A reconcile that read the CA from that copy and then found no owner reference reads the Secret live to stamp it, and the runner must be dialled with the CA that read found: the copy the watch served is the one whose owner was stamped too.
func TestARunnerTLSRepairUsesTheLiveSecret(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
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
	watched := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: r.runnerTLSName(testOwner), Namespace: "test-agents", ResourceVersion: "3"}}
	r.WithSecretCaches(staleInformer(&corev1.Secret{}), staleInformer(&corev1.Secret{}, watched))
	before := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: r.runnerTLSName(testOwner), Labels: vmRunnerLabels(testOwner, r.config.ReleaseName), ResourceVersion: "3"},
		Data:       map[string][]byte{"ca.crt": []byte("CA-BEFORE-THE-RENEWAL")},
	}
	r.rememberSecretKey(before, "ca.crt")

	_, _, err = r.ensureRunner(ctx, testOwner, nil)
	require.NoError(t, err)

	assert.Equal(t, []byte("RUNNER-CA"), getSecret(t, r, r.runnerUsageName(testOwner)).Data["ca.crt"],
		"the CA the repair read live is the one the runner is dialled with, not the one the watch still served")
}

// TEST_SCENARIO: a runner token whose owner and every agent of it are gone is reported deleted by the watch, and what was remembered of it must go with it rather than sit in this process for as long as it runs.
func TestASecretTheWatchReportsDeletedIsForgotten(t *testing.T) {
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	token := getSecret(t, r, r.runnerName(testOwner))
	token.Labels, token.ResourceVersion = vmRunnerLabels(testOwner, r.config.ReleaseName), "7"
	r.WithSecretCaches(staleInformer(&corev1.Secret{}), staleInformer(&corev1.Secret{}, token))
	r.rememberSecretKey(token, "token")
	_, cached := r.cachedSecretKey(r.runnerName(testOwner), "token")
	require.True(t, cached)

	r.ForgetSecret(r.runnerName(testOwner))

	_, cached = r.cachedSecretKey(r.runnerName(testOwner), "token")
	assert.False(t, cached, "the token the cluster holds no more is not served")
}

// TEST_SCENARIO: the watches are wired before they start, so a reconcile runs on a cache that has not listed yet. Such a cache answers nothing, so the read goes to the API server as it did before the cache, and the machine is built from the live Secret: no read is so early that it sees an empty cluster.
func TestAWatchThatHasNotListedAnswersNothing(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	r.WithSecretCaches(staleInformer(&corev1.Secret{}), staleInformer(&corev1.Secret{}))
	client.ClearActions()

	leaf, err := r.envoyLeafSecret(ctx, "my-agent", testOwner, nil)

	require.NoError(t, err)
	assert.Equal(t, []byte("MITM-CA"), leaf.Data["ca.crt"])
	assert.Equal(t, 1, clientActionsOf(r, client, "get", "secrets", EnvoyLeafSecretName("my-agent")), "an unsynced watch is a miss, never an absent Secret")
}

// TEST_SCENARIO: the runner's certificate can be deleted between the copy the watch holds and this pass — a reissue, or the sweep of a superseded certificate. A pass that stamped it and found it gone must take the runner as having no certificate yet, as a live read of it always did, rather than dial it with the CA of the Secret the watch still holds.
func TestARunnerCertificateFoundDeletedIsNoCertificateYet(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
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
	watched := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: r.runnerTLSName(testOwner), Namespace: "test-agents", ResourceVersion: "3"}}
	r.WithSecretCaches(staleInformer(&corev1.Secret{}), staleInformer(&corev1.Secret{}, watched))
	before := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: r.runnerTLSName(testOwner), Labels: vmRunnerLabels(testOwner, r.config.ReleaseName), ResourceVersion: "3"},
		Data:       map[string][]byte{"ca.crt": []byte("CA-THE-WATCH-STILL-HOLDS")},
	}
	r.rememberSecretKey(before, "ca.crt")
	require.NoError(t, client.CoreV1().Secrets("test-agents").Delete(ctx, r.runnerTLSName(testOwner), metav1.DeleteOptions{}))

	_, _, err = r.ensureRunner(ctx, testOwner, nil)

	assert.ErrorIs(t, err, errRunnerTLSPending, "the runner has no certificate until cert-manager issues one")
}

// TEST_SCENARIO: the stamp can fail — a conflict, a refused write — while the Secret it read is newer than the watch's copy. The runner is still dialled with the CA that read found: the failure is reported and retried, and a renewal the cluster already made does not wait for the write.
func TestARunnerTLSRepairThatCouldNotStampStillUsesTheLiveCA(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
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
	watched := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: r.runnerTLSName(testOwner), Namespace: "test-agents", ResourceVersion: "3"}}
	r.WithSecretCaches(staleInformer(&corev1.Secret{}), staleInformer(&corev1.Secret{}, watched))
	before := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: r.runnerTLSName(testOwner), Labels: vmRunnerLabels(testOwner, r.config.ReleaseName), ResourceVersion: "3"},
		Data:       map[string][]byte{"ca.crt": []byte("CA-BEFORE-THE-RENEWAL")},
	}
	r.rememberSecretKey(before, "ca.crt")
	client.PrependReactor("update", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, k8serrors.NewConflict(corev1.Resource("secrets"), r.runnerTLSName(testOwner), stderrors.New("the object has been modified"))
	})

	_, _, err = r.ensureRunner(ctx, testOwner, nil)

	require.NoError(t, err, "the stamp is retried on the next pass, as it always was")
	assert.Equal(t, []byte("RUNNER-CA"), getSecret(t, r, r.runnerUsageName(testOwner)).Data["ca.crt"],
		"and the CA the repair read is the one the runner is dialled with")
}

// TEST_SCENARIO: cert-manager renews the agent's leaf behind the watch, and the pass that stamped its owner reference read that Secret live: the machine's CA is that read, not the copy the watch still held — and the stamp had nothing to write, so this is the one thing that told the pass the leaf had moved.
func TestALeafReadLiveIsTheCATheMachineGets(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	versionSecretWrites(client)
	labelConfiguredSecrets(t, r)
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
	require.NoError(t, r.Reconcile(ctx, agent), "the first pass stamps the leaf's owner reference")
	markGatewayReady(t, r)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true})
	leafName := EnvoyLeafSecretName("my-agent")
	labels := map[string]string{LabelAgent: "my-agent", labelEnvoyLeaf: "my-agent"}
	// UNIT_BOUNDARY_DESCRIPTION: the watch's copy is the leaf as it was before the renewal, without the owner reference the first pass stamped.
	stale := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: leafName, Namespace: "test-agents", Labels: labels, ResourceVersion: "1"}}
	r.WithSecretCaches(staleInformer(&corev1.Secret{}, stale), staleInformer(&corev1.Secret{}))
	before := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: leafName, Labels: labels, ResourceVersion: "1"},
		Data:       map[string][]byte{"ca.crt": []byte("CA-BEFORE-THE-RENEWAL")},
	}
	r.rememberSecretKey(before, "ca.crt")
	renewed := getSecret(t, r, leafName)
	renewed.Data["ca.crt"] = []byte("RENEWED-MITM-CA")
	_, err = client.CoreV1().Secrets("test-agents").Update(ctx, renewed, metav1.UpdateOptions{})
	require.NoError(t, err)

	client.ClearActions()
	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))

	assert.Equal(t, "RENEWED-MITM-CA", node.spec("my-agent").CACert,
		"the machine trusts the CA of the leaf this pass read, not the one the watch still served")
	assert.Equal(t, 1, clientActionsOf(r, client, "get", "secrets", leafName),
		"and the pass reads the leaf once: the stamp's read answers for the CA, not a second one the watch would answer older")
}

// TEST_SCENARIO: a Secret can be deleted between the read a stamp makes and the write that stamps it, and the copy that read returned is then one the cluster no longer has. A machine built on its CA would trust a gateway that is gone: the write's "not found" takes the remembered key with it, and the pass falls back to its owner gateway's leaf as it does for a leaf that was never issued.
func TestASecretDeletedBeforeItsStampFallsBackToTheOwnerGateway(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	versionWrites(client)
	versionSecretWrites(client)
	labelConfiguredSecrets(t, r)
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
	leafName := EnvoyLeafSecretName("my-agent")
	labels := map[string]string{LabelAgent: "my-agent", labelEnvoyLeaf: "my-agent"}
	stale := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: leafName, Namespace: "test-agents", Labels: labels, ResourceVersion: "1"}}
	r.WithSecretCaches(staleInformer(&corev1.Secret{}, stale), staleInformer(&corev1.Secret{}))
	before := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: leafName, Labels: labels, ResourceVersion: "1"},
		Data:       map[string][]byte{"ca.crt": []byte("THE-DELETED-LEAF-CA")},
	}
	r.rememberSecretKey(before, "ca.crt")
	ownerLeaf := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: ownerGatewayName(r.config.ReleaseName, testOwner) + ownerGatewayLeafSuffix, Namespace: "test-agents"},
		Data:       map[string][]byte{"ca.crt": []byte("OWNER-GATEWAY-CA")},
	}
	_, err = client.CoreV1().Secrets("test-agents").Create(ctx, ownerLeaf, metav1.CreateOptions{})
	require.NoError(t, err)
	client.PrependReactor("update", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.(k8stesting.UpdateAction).GetObject().(*corev1.Secret).Name != leafName {
			return false, nil, nil
		}
		require.NoError(t, client.Tracker().Delete(corev1.SchemeGroupVersion.WithResource("secrets"), "test-agents", leafName), "the leaf is deleted while its stamp is written")
		return true, nil, k8serrors.NewNotFound(corev1.Resource("secrets"), leafName)
	})
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true})

	require.NoError(t, r.Reconcile(ctx, agent))

	assert.Equal(t, "OWNER-GATEWAY-CA", node.spec("my-agent").CACert,
		"the machine trusts the owner gateway's CA, not the one of the leaf the stamp found deleted")
}

// TEST_SCENARIO: a leaf can lose the label the watch selects it by, and what was remembered of it must go with the label: the watch drops the Secret, and an entry nothing drops would serve the payload of a Secret the watches abandoned.
func TestALeafThatLostItsLabelIsForgotten(t *testing.T) {
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	leaf := getSecret(t, r, EnvoyLeafSecretName("my-agent"))
	leaf.Labels, leaf.ResourceVersion = map[string]string{labelEnvoyLeaf: "my-agent"}, "4"
	r.WithSecretCaches(staleInformer(&corev1.Secret{}, leaf), staleInformer(&corev1.Secret{}))
	r.rememberSecretKey(leaf, "ca.crt")
	_, cached := r.cachedSecretKey(EnvoyLeafSecretName("my-agent"), "ca.crt")
	require.True(t, cached)

	unlabelled := leaf.DeepCopy()
	unlabelled.Labels = nil
	r.rememberSecretKey(unlabelled, "ca.crt")

	_, cached = r.cachedSecretKey(EnvoyLeafSecretName("my-agent"), "ca.crt")
	assert.False(t, cached, "the key read of a Secret no watch selects is not kept")
}

// TEST_SCENARIO: a read that started before a Secret was deleted can finish after the watch delivered the delete and evicted what was remembered of it, and storing it then would put the revoked value back for good. A read is remembered only for a Secret the watch still holds, and only for the incarnation it holds: a name reused by a new Secret keeps nothing of the old one.
func TestAReadOfASecretTheWatchNoLongerHoldsIsNotRemembered(t *testing.T) {
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	name := EnvoyLeafSecretName("my-agent")
	read := getSecret(t, r, name)
	read.Labels, read.UID, read.ResourceVersion = map[string]string{labelEnvoyLeaf: "my-agent"}, "uid-1", "6"

	r.WithSecretCaches(staleInformer(&corev1.Secret{}), staleInformer(&corev1.Secret{}))
	r.rememberSecretKey(read, "ca.crt")
	_, remembered := r.secretMemo.Load(name)
	assert.False(t, remembered, "the watch holds no such Secret, so the read that finished late is not remembered")

	recreated := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "test-agents", Labels: read.Labels, UID: "uid-2", ResourceVersion: "6"}}
	r.WithSecretCaches(staleInformer(&corev1.Secret{}, recreated), staleInformer(&corev1.Secret{}))
	r.rememberSecretKey(read, "ca.crt")
	_, cached := r.cachedSecretKey(name, "ca.crt")
	assert.False(t, cached, "nor is a value of the deleted incarnation served under the version of the one that replaced it")
}
