// TEST_OVERVIEW: a steady reconcile reads its objects from the informer caches, and a read that disagrees with the live object is redone live rather than acted on.
package reconciler

import (
	"context"
	stderrors "errors"
	"maps"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/kubernetes/fake"
	corelisters "k8s.io/client-go/listers/core/v1"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"

	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_SCENARIO: a vm agent that is up is reconciled again and again while it runs — a machine poll, a pod event, a drift sweep. Each of those reconciles read its gateway StatefulSet three to four times, its runner Deployment twice and its runner's pods once, all live, and the agent's leaf Secret along with the runner's token and certificate once each, a whole read for one key of a pass that changed nothing. The StatefulSet, the Deployment and the runner's pods are served from the informers the controller runs, and the three Secrets from the watches that hold their metadata alone, so a steady reconcile reads nothing live at all.
func TestASteadyVMReconcileReadsItsObjectsFromTheCaches(t *testing.T) {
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
		return writes == 0 && reads["get secrets "+EnvoyLeafSecretName("my-agent")] == 0 &&
			reads["get secrets "+r.runnerName(testOwner)] == 0 && reads["get secrets "+r.runnerTLSName(testOwner)] == 0
	}, 5*time.Second, 20*time.Millisecond, "the reconciles settle into one that reads no Secret and writes nothing")

	assert.Equal(t, metav1.ConditionTrue, readyCondition(t, r, "my-agent").Status)
	assert.Zero(t, reads["get statefulsets "+GatewayName("my-agent")], "the gateway StatefulSet comes from the cache")
	assert.Zero(t, reads["get deployments "+r.runnerName(testOwner)], "the runner Deployment comes from the cache")
	assert.Zero(t, reads["list pods"], "the runner's pods come from the cache")
	assert.Zero(t, reads["get secrets "+EnvoyLeafSecretName("my-agent")], "the machine's MITM CA is served from the key the watch was read for")
	assert.Zero(t, reads["get secrets "+r.runnerName(testOwner)], "so is the runner's token")
	assert.Zero(t, reads["get secrets "+r.runnerTLSName(testOwner)], "and the CA the runner is dialled with")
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
		return true, nil, errors.NewConflict(corev1.Resource("secrets"), r.runnerTLSName(testOwner), stderrors.New("the object has been modified"))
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
		return true, nil, errors.NewNotFound(corev1.Resource("secrets"), leafName)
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
