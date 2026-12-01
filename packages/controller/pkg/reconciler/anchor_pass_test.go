package reconciler

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

// TEST_OVERVIEW: The anchor pass reads the fleet in one list per child kind, whatever the fleet's size, and
// TEST_OVERVIEW: hands every child to its Agent's anchor. These specs pin the calls it issues, the conflicts
// TEST_OVERVIEW: a concurrent reconcile produces, and the scope a retry round repeats.

type fixedAgents struct {
	AgentBackend
	agents []unstructured.Unstructured
}

func (b fixedAgents) List(context.Context, labels.Selector) ([]unstructured.Unstructured, error) {
	return b.agents, nil
}

func anchorPassReconciler(t *testing.T, agents ...*apiv1.Agent) (*AgentReconciler, *fake.Clientset) {
	t.Helper()
	r, client := setupReconciler(t, nil)
	items := make([]unstructured.Unstructured, 0, len(agents))
	for _, agent := range agents {
		u, err := agentToUnstructured(agent)
		require.NoError(t, err)
		items = append(items, *u)
	}
	r.WithAgentBackend(newRecordingBackend(fixedAgents{
		AgentBackend: crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace},
		agents:       items,
	}))
	client.PrependReactor("create", "configmaps", func(action k8stesting.Action) (bool, runtime.Object, error) {
		configMap := action.(k8stesting.CreateAction).GetObject().(*corev1.ConfigMap)
		configMap.UID = anchorUID(configMap.Name)
		return false, configMap, nil
	})
	return r, client
}

func anchorUID(anchor string) types.UID {
	return types.UID("anchor-uid-" + anchor)
}

func anchorPassAgents(n int) []*apiv1.Agent {
	agents := make([]*apiv1.Agent, 0, n)
	for i := range n {
		agent := agentCR()
		agent.Name = fmt.Sprintf("agent-%d", i)
		agent.UID = types.UID("uid-" + agent.Name)
		agent.Labels = map[string]string{envoyOwnerLabel: "owner-1"}
		agents = append(agents, agent)
	}
	return agents
}

func agentChildRefs(agent *apiv1.Agent) []metav1.OwnerReference {
	return []metav1.OwnerReference{{
		APIVersion: apiv1.GroupVersion.String(), Kind: "Agent", Name: agent.Name, UID: agent.UID,
	}}
}

func createAgentChildren(t *testing.T, client *fake.Clientset, namespace string, agent *apiv1.Agent) {
	t.Helper()
	ctx := context.Background()
	meta := metav1.ObjectMeta{
		Namespace:       namespace,
		Labels:          map[string]string{LabelAgent: agent.Name},
		OwnerReferences: agentChildRefs(agent),
	}
	statefulSet := meta
	statefulSet.Name = agent.Name
	_, err := client.AppsV1().StatefulSets(namespace).Create(ctx, &appsv1.StatefulSet{ObjectMeta: statefulSet}, metav1.CreateOptions{})
	require.NoError(t, err)
	service := meta
	service.Name = agent.Name + "-gateway"
	_, err = client.CoreV1().Services(namespace).Create(ctx, &corev1.Service{ObjectMeta: service}, metav1.CreateOptions{})
	require.NoError(t, err)
	secret := meta
	secret.Name = agent.Name + "-envoy-tls"
	_, err = client.CoreV1().Secrets(namespace).Create(ctx, &corev1.Secret{ObjectMeta: secret}, metav1.CreateOptions{})
	require.NoError(t, err)
}

func assertAnchorOwned(t *testing.T, what string, object metav1.Object, agent *apiv1.Agent) {
	t.Helper()
	refs := object.GetOwnerReferences()
	require.Len(t, refs, 1, "%s is owned by %v, want only %s", what, refs, anchorName(agent.Name))
	assert.Equal(t, "ConfigMap", refs[0].Kind, what)
	assert.Equal(t, anchorName(agent.Name), refs[0].Name, what)
	assert.Equal(t, anchorUID(anchorName(agent.Name)), refs[0].UID, what)
}

func assertEveryChildAnchorOwned(t *testing.T, client *fake.Clientset, namespace string, agents []*apiv1.Agent) {
	t.Helper()
	ctx := context.Background()
	for _, agent := range agents {
		statefulSet, err := client.AppsV1().StatefulSets(namespace).Get(ctx, agent.Name, metav1.GetOptions{})
		require.NoError(t, err)
		assertAnchorOwned(t, "the StatefulSet of "+agent.Name, statefulSet, agent)
		service, err := client.CoreV1().Services(namespace).Get(ctx, agent.Name+"-gateway", metav1.GetOptions{})
		require.NoError(t, err)
		assertAnchorOwned(t, "the Service of "+agent.Name, service, agent)
		secret, err := client.CoreV1().Secrets(namespace).Get(ctx, agent.Name+"-envoy-tls", metav1.GetOptions{})
		require.NoError(t, err)
		assertAnchorOwned(t, "the Secret of "+agent.Name, secret, agent)
	}
}

func actionsByVerb(client *fake.Clientset) map[string]int {
	counts := map[string]int{}
	for _, action := range client.Actions() {
		counts[action.GetVerb()]++
	}
	return counts
}

// TEST_SCENARIO: Five Agents, two of them already holding the right anchor: one pass must cost six list calls
// TEST_SCENARIO: whatever the fleet's size, create the three missing anchors, read again only the two listed
// TEST_SCENARIO: anchors that have a child to adopt, and update exactly the children still owned by the custom
// TEST_SCENARIO: resource, with the two dynamic kinds listed once each.
func TestTheAnchorPassReadsTheFleetInOneListPerKind(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(5)
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace

	for _, agent := range agents[:2] {
		_, err := client.CoreV1().ConfigMaps(namespace).Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name: anchorName(agent.Name), Namespace: namespace,
				UID:    anchorUID(anchorName(agent.Name)),
				Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
			},
			Data: map[string]string{anchorIncarnation: string(agent.UID)},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
		_, err = client.CoreV1().ServiceAccounts(namespace).Create(ctx, &corev1.ServiceAccount{
			ObjectMeta: metav1.ObjectMeta{
				Name: agent.Name + "-runner", Namespace: namespace,
				Labels:          map[string]string{LabelAgent: agent.Name},
				OwnerReferences: []metav1.OwnerReference{anchorOwnerRef(&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: anchorName(agent.Name), UID: anchorUID(anchorName(agent.Name))}})},
			},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	for _, agent := range agents {
		createAgentChildren(t, client, namespace, agent)
	}
	certificate := &unstructured.Unstructured{}
	certificate.SetAPIVersion(certificateGVR.GroupVersion().String())
	certificate.SetKind("Certificate")
	certificate.SetName("agent-0-gateway-tls")
	certificate.SetNamespace(namespace)
	certificate.SetLabels(map[string]string{LabelAgent: agents[0].Name})
	certificate.SetOwnerReferences(agentChildRefs(agents[0]))
	_, err := r.dynamic.Resource(certificateGVR).Namespace(namespace).Create(ctx, certificate, metav1.CreateOptions{})
	require.NoError(t, err)

	dynamic := r.dynamic.(*dynfake.FakeDynamicClient)
	client.ClearActions()
	dynamic.ClearActions()

	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)

	counts := actionsByVerb(client)
	assert.Equal(t, 6, counts["list"], "the pass listed the six typed child kinds")
	assert.Equal(t, 2, counts["get"], "the pass confirms each listed anchor that has a child to adopt, and reads no child one by one")
	for _, action := range client.Actions() {
		if action.GetVerb() == "get" {
			assert.Equal(t, "configmaps", action.GetResource().Resource, "the pass read a child one by one")
		}
	}
	assert.Equal(t, 3, counts["create"], "the pass creates one anchor per Agent that has none")
	assert.Equal(t, 15, counts["update"], "the pass updates one CR-owned child per write")

	var dynamicLists, dynamicUpdates int
	for _, action := range dynamic.Actions() {
		switch action.GetVerb() {
		case "list":
			dynamicLists++
		case "update":
			dynamicUpdates++
		}
	}
	assert.Equal(t, 2, dynamicLists, "the pass lists the two dynamic kinds once each")
	assert.Equal(t, 1, dynamicUpdates, "the Certificate owned by the custom resource is adopted")

	assertEveryChildAnchorOwned(t, client, namespace, agents)
	for _, agent := range agents[:2] {
		account, err := client.CoreV1().ServiceAccounts(namespace).Get(ctx, agent.Name+"-runner", metav1.GetOptions{})
		require.NoError(t, err)
		assertAnchorOwned(t, "the ServiceAccount of "+agent.Name, account, agent)
	}
	adopted, err := r.dynamic.Resource(certificateGVR).Namespace(namespace).Get(ctx, "agent-0-gateway-tls", metav1.GetOptions{})
	require.NoError(t, err)
	assertAnchorOwned(t, "the adopted Certificate", adopted, agents[0])
}

// TEST_SCENARIO: A reconcile adopts one child at the moment the pass writes it, so the pass reads a 409. It
// TEST_SCENARIO: must read that one child again and stop, finishing the whole round without a retry.
func TestTheAnchorPassConvergesThroughConflicts(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(3)
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	for _, agent := range agents {
		createAgentChildren(t, client, namespace, agent)
	}

	var mu sync.Mutex
	adoptElsewhere := func(gvr schema.GroupVersionResource) k8stesting.ReactionFunc {
		seen := map[string]bool{}
		return func(action k8stesting.Action) (bool, runtime.Object, error) {
			object, err := meta.Accessor(action.(k8stesting.UpdateAction).GetObject())
			if err != nil {
				return true, nil, err
			}
			mu.Lock()
			first := !seen[object.GetName()]
			seen[object.GetName()] = true
			mu.Unlock()
			if !first {
				return false, nil, nil
			}
			stored, err := client.Tracker().Get(gvr, namespace, object.GetName())
			if err != nil {
				return true, nil, err
			}
			anchor, err := client.Tracker().Get(corev1.SchemeGroupVersion.WithResource("configmaps"), namespace, anchorName(object.GetLabels()[LabelAgent]))
			if err != nil {
				return true, nil, err
			}
			adopted, err := meta.Accessor(stored)
			if err != nil {
				return true, nil, err
			}
			adopted.SetOwnerReferences(adoptOwnerRefs(adopted.GetOwnerReferences(), anchorOwnerRef(anchor.(*corev1.ConfigMap))))
			if err := client.Tracker().Update(gvr, stored, namespace); err != nil {
				return true, nil, err
			}
			return true, nil, apierrors.NewConflict(gvr.GroupResource(), object.GetName(), errors.New("a reconcile wrote it first"))
		}
	}
	client.PrependReactor("update", "statefulsets", adoptElsewhere(appsv1.SchemeGroupVersion.WithResource("statefulsets")))
	client.PrependReactor("update", "services", adoptElsewhere(corev1.SchemeGroupVersion.WithResource("services")))

	client.ClearActions()
	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)
	assert.Equal(t, 6, actionsByVerb(client)["list"], "the pass listed again instead of finishing the round")

	assertEveryChildAnchorOwned(t, client, namespace, agents)
}

// TEST_SCENARIO: One Agent's child fails with an error a retry cannot fix. The pass reports that Agent alone,
// TEST_SCENARIO: and the next round, given only it, writes nothing of the other Agents.
func TestTheAnchorPassRetriesOnlyTheAgentsItReports(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(3)
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	for _, agent := range agents {
		createAgentChildren(t, client, namespace, agent)
	}

	var mu sync.Mutex
	failed := false
	client.PrependReactor("update", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		secret := action.(k8stesting.UpdateAction).GetObject().(*corev1.Secret)
		if secret.Labels[LabelAgent] != agents[1].Name {
			return false, nil, nil
		}
		mu.Lock()
		defer mu.Unlock()
		if failed {
			return false, nil, nil
		}
		failed = true
		return true, nil, errors.New("the API server said no")
	})

	client.ClearActions()
	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.Error(t, err)
	assert.Equal(t, []string{agents[1].Name}, retry)

	client.ClearActions()
	retry, err = r.EnsureAnchors(ctx, func(string) {}, retry)
	require.NoError(t, err)
	assert.Empty(t, retry)

	var touched []string
	for _, action := range client.Actions() {
		var object runtime.Object
		switch action.GetVerb() {
		case "create":
			object = action.(k8stesting.CreateAction).GetObject()
		case "update":
			object = action.(k8stesting.UpdateAction).GetObject()
		default:
			continue
		}
		m, err := meta.Accessor(object)
		require.NoError(t, err)
		touched = append(touched, m.GetLabels()[LabelAgent])
	}
	assert.Equal(t, []string{agents[1].Name}, touched, "the retry round wrote an Agent it was not given")
}

// TEST_SCENARIO: cert-manager issues the envoy leaf Secret without the Agent label, and in CR mode the
// TEST_SCENARIO: reconcile made the custom resource its owner. The pass must still find it by that owner and
// TEST_SCENARIO: hand it to the anchor, or the contract release's delete would collect it.
func TestTheAnchorPassAdoptsAnUnlabelledSecretByItsOwner(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	_, err := client.CoreV1().Secrets(namespace).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
		Name: EnvoyLeafSecretName(agents[0].Name), Namespace: namespace, OwnerReferences: agentChildRefs(agents[0]),
	}}, metav1.CreateOptions{})
	require.NoError(t, err)
	_, err = client.CoreV1().Secrets(namespace).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
		Name: "unrelated", Namespace: namespace,
	}}, metav1.CreateOptions{})
	require.NoError(t, err)

	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)

	secret, err := client.CoreV1().Secrets(namespace).Get(ctx, EnvoyLeafSecretName(agents[0].Name), metav1.GetOptions{})
	require.NoError(t, err)
	assertAnchorOwned(t, "the unlabelled leaf Secret", secret, agents[0])
	unrelated, err := client.CoreV1().Secrets(namespace).Get(ctx, "unrelated", metav1.GetOptions{})
	require.NoError(t, err)
	assert.Empty(t, unrelated.OwnerReferences, "the pass adopted a Secret of no Agent")
}

// TEST_SCENARIO: The Agent is deleted and created again while the pass runs: its new reconcile creates a
// TEST_SCENARIO: new anchor and adopts the StatefulSet before the pass writes, so the pass reads a 409. The pass
// TEST_SCENARIO: must not write its listed anchor, which is gone, over the new one: it reports the Agent for a
// TEST_SCENARIO: fresh round and the StatefulSet keeps the new anchor.
func TestTheAnchorPassLeavesAChildOfARecreatedAgent(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	agent := agents[0]
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	createAgentChildren(t, client, namespace, agent)
	listed, err := client.CoreV1().ConfigMaps(namespace).Create(ctx, &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name: anchorName(agent.Name), Namespace: namespace,
			Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
		},
		Data: map[string]string{anchorIncarnation: string(agent.UID)},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	configMaps := corev1.SchemeGroupVersion.WithResource("configmaps")
	statefulSets := appsv1.SchemeGroupVersion.WithResource("statefulsets")
	newAnchor := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name: anchorName(agent.Name), Namespace: namespace, UID: "anchor-of-the-new-agent",
			Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
		},
		Data: map[string]string{anchorIncarnation: "uid-of-the-new-agent"},
	}
	recreated := false
	client.PrependReactor("update", "statefulsets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if recreated {
			return false, nil, nil
		}
		recreated = true
		require.NoError(t, client.Tracker().Delete(configMaps, namespace, listed.Name))
		require.NoError(t, client.Tracker().Create(configMaps, newAnchor, namespace))
		stored, err := client.Tracker().Get(statefulSets, namespace, agent.Name)
		require.NoError(t, err)
		statefulSet := stored.(*appsv1.StatefulSet)
		statefulSet.OwnerReferences = []metav1.OwnerReference{anchorOwnerRef(newAnchor)}
		require.NoError(t, client.Tracker().Update(statefulSets, statefulSet, namespace))
		return true, nil, apierrors.NewConflict(statefulSets.GroupResource(), agent.Name, errors.New("the new Agent's reconcile wrote it first"))
	})

	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.ErrorIs(t, err, errAnchorReplaced)
	assert.Equal(t, []string{agent.Name}, retry)

	statefulSet, err := client.AppsV1().StatefulSets(namespace).Get(ctx, agent.Name, metav1.GetOptions{})
	require.NoError(t, err)
	require.Len(t, statefulSet.OwnerReferences, 1)
	assert.Equal(t, newAnchor.UID, statefulSet.OwnerReferences[0].UID, "the pass handed a live child to an anchor that is gone")
	assertSiblingsUntouched(t, client, namespace, agent, listed.UID)
}

func assertSiblingsUntouched(t *testing.T, client *fake.Clientset, namespace string, agent *apiv1.Agent, gone types.UID) {
	t.Helper()
	ctx := context.Background()
	service, err := client.CoreV1().Services(namespace).Get(ctx, agent.Name+"-gateway", metav1.GetOptions{})
	require.NoError(t, err)
	secret, err := client.CoreV1().Secrets(namespace).Get(ctx, agent.Name+"-envoy-tls", metav1.GetOptions{})
	require.NoError(t, err)
	for what, object := range map[string]metav1.Object{"the Service": service, "the Secret": secret} {
		assert.Equal(t, agentChildRefs(agent), object.GetOwnerReferences(), "%s changed owner after the Agent was replaced", what)
		for _, ref := range object.GetOwnerReferences() {
			assert.NotEqual(t, gone, ref.UID, "%s was handed to the anchor that is gone", what)
		}
	}
}

func anchorLockHeld(r *AgentReconciler, name string) bool {
	lock, ok := r.anchorLocks.Load(name)
	if !ok {
		return false
	}
	if lock.(*sync.Mutex).TryLock() {
		lock.(*sync.Mutex).Unlock()
		return false
	}
	return true
}

// TEST_SCENARIO: The Agent is deleted and created again after the pass listed the fleet and before it reaches
// TEST_SCENARIO: that Agent. The pass must read its listed anchor again before its first write, find it gone,
// TEST_SCENARIO: and write nothing for that Agent: no child may be handed to the anchor that is gone.
func TestTheAnchorPassWritesNothingForAnAgentReplacedBeforeItsTurn(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	agent := agents[0]
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	createAgentChildren(t, client, namespace, agent)
	listed, err := client.CoreV1().ConfigMaps(namespace).Create(ctx, &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{
			Name: anchorName(agent.Name), Namespace: namespace,
			Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
		},
		Data: map[string]string{anchorIncarnation: string(agent.UID)},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	configMaps := corev1.SchemeGroupVersion.WithResource("configmaps")
	replaced := false
	client.PrependReactor("list", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
		if !replaced {
			replaced = true
			require.NoError(t, client.Tracker().Delete(configMaps, namespace, listed.Name))
			require.NoError(t, client.Tracker().Create(configMaps, &corev1.ConfigMap{
				ObjectMeta: metav1.ObjectMeta{
					Name: anchorName(agent.Name), Namespace: namespace, UID: "anchor-of-the-new-agent",
					Labels: map[string]string{envoyOwnerLabel: "owner-1", LabelAgent: agent.Name},
				},
				Data: map[string]string{anchorIncarnation: "uid-of-the-new-agent"},
			}, namespace))
		}
		return false, nil, nil
	})

	client.ClearActions()
	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.ErrorIs(t, err, errAnchorReplaced)
	assert.Equal(t, []string{agent.Name}, retry)
	assert.Zero(t, actionsByVerb(client)["update"], "the pass wrote for an Agent whose anchor had gone")
	assertSiblingsUntouched(t, client, namespace, agent, listed.UID)
}

// TEST_SCENARIO: The delete worker removes an anchor only under the same per-Agent lock the pass holds while
// TEST_SCENARIO: it writes, so an anchor the pass confirmed cannot go between its read and its writes.
func TestTheAnchorPassWritesUnderTheAgentsAnchorLock(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	r, client := anchorPassReconciler(t, agents...)
	createAgentChildren(t, client, r.config.Namespace, agents[0])
	var unlocked []string
	client.PrependReactor("*", "*", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if verb := action.GetVerb(); (verb == "create" || verb == "update") && !anchorLockHeld(r, agents[0].Name) {
			unlocked = append(unlocked, verb+" "+action.GetResource().Resource)
		}
		return false, nil, nil
	})

	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)
	assert.Empty(t, unlocked, "the pass wrote without holding the Agent's anchor lock")
	assertEveryChildAnchorOwned(t, client, r.config.Namespace, agents)
}

// TEST_SCENARIO: Without the label, only an owner reference to this platform's Agent group with the UID the
// TEST_SCENARIO: store holds makes an object a child. Another product's Agent of the same name, an Agent
// TEST_SCENARIO: reference with another UID, and an unrelated ConfigMap whose name ends in -anchor must leave
// TEST_SCENARIO: the object untouched; a labelled child keeps a foreign owner beside the anchor.
func TestTheAnchorPassTouchesNoObjectOfAnotherOwner(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	agent := agents[0]
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	foreignAgent := metav1.OwnerReference{APIVersion: "agents.example.com/v1", Kind: "Agent", Name: agent.Name, UID: agent.UID}
	strangers := map[string][]metav1.OwnerReference{
		"owned-by-another-products-agent": {foreignAgent},
		"owned-by-another-incarnation":    {{APIVersion: apiv1.GroupVersion.String(), Kind: "Agent", Name: agent.Name, UID: "uid-of-a-deleted-agent"}},
		"owned-by-an-unrelated-anchor":    {{APIVersion: "v1", Kind: "ConfigMap", Name: agent.Name + "-anchor", UID: "uid-of-some-configmap"}},
	}
	for name, refs := range strangers {
		_, err := client.CoreV1().Secrets(namespace).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
			Name: name, Namespace: namespace, OwnerReferences: refs,
		}}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	_, err := client.AppsV1().StatefulSets(namespace).Create(ctx, &appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{
		Name: agent.Name, Namespace: namespace, Labels: map[string]string{LabelAgent: agent.Name},
		OwnerReferences: append(agentChildRefs(agent), foreignAgent),
	}}, metav1.CreateOptions{})
	require.NoError(t, err)

	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)

	for name, refs := range strangers {
		secret, err := client.CoreV1().Secrets(namespace).Get(ctx, name, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Equal(t, refs, secret.OwnerReferences, "the pass changed %s", name)
	}
	statefulSet, err := client.AppsV1().StatefulSets(namespace).Get(ctx, agent.Name, metav1.GetOptions{})
	require.NoError(t, err)
	require.Len(t, statefulSet.OwnerReferences, 2, "the labelled child lost its foreign owner or kept the custom resource")
	assert.Equal(t, foreignAgent, statefulSet.OwnerReferences[0], "the labelled child lost its foreign owner")
	assert.Equal(t, anchorUID(anchorName(agent.Name)), statefulSet.OwnerReferences[1].UID, "the labelled child is not owned by its anchor")
}

// TEST_SCENARIO: A child still names the anchor of a previous incarnation, and the pass's anchor is the
// TEST_SCENARIO: current one. The pass confirms that with one read of the anchor and takes the child over, as
// TEST_SCENARIO: the reconcile would.
func TestTheAnchorPassTakesAChildFromAPreviousAnchor(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	agent := agents[0]
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	_, err := client.AppsV1().StatefulSets(namespace).Create(ctx, &appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{
		Name: agent.Name, Namespace: namespace, Labels: map[string]string{LabelAgent: agent.Name},
		OwnerReferences: []metav1.OwnerReference{{APIVersion: "v1", Kind: "ConfigMap", Name: anchorName(agent.Name), UID: "anchor-of-a-previous-agent"}},
	}}, metav1.CreateOptions{})
	require.NoError(t, err)

	client.ClearActions()
	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)
	assert.Equal(t, 1, actionsByVerb(client)["get"], "the pass confirmed its anchor once")

	statefulSet, err := client.AppsV1().StatefulSets(namespace).Get(ctx, agent.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assertAnchorOwned(t, "the StatefulSet", statefulSet, agent)
}

// TEST_SCENARIO: A write unrelated to ownership lands between the pass's list and its update, so the update
// TEST_SCENARIO: reads a 409 and the child still names the custom resource. The pass must read that child again
// TEST_SCENARIO: and adopt it with a second update, not take the conflict as done.
func TestTheAnchorPassAdoptsAfterAnUnrelatedConflict(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(1)
	agent := agents[0]
	r, client := anchorPassReconciler(t, agents...)
	namespace := r.config.Namespace
	createAgentChildren(t, client, namespace, agent)

	statefulSets := appsv1.SchemeGroupVersion.WithResource("statefulsets")
	conflicted := false
	client.PrependReactor("update", "statefulsets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if conflicted {
			return false, nil, nil
		}
		conflicted = true
		stored, err := client.Tracker().Get(statefulSets, namespace, agent.Name)
		require.NoError(t, err)
		statefulSet := stored.(*appsv1.StatefulSet)
		statefulSet.Annotations = map[string]string{"touched": "by an unrelated write"}
		require.NoError(t, client.Tracker().Update(statefulSets, statefulSet, namespace))
		return true, nil, apierrors.NewConflict(statefulSets.GroupResource(), agent.Name, errors.New("an unrelated write landed first"))
	})

	client.ClearActions()
	retry, err := r.EnsureAnchors(ctx, func(string) {}, nil)
	require.NoError(t, err)
	assert.Empty(t, retry)

	var statefulSetGets, statefulSetUpdates int
	for _, action := range client.Actions() {
		if action.GetResource().Resource != "statefulsets" {
			continue
		}
		switch action.GetVerb() {
		case "get":
			statefulSetGets++
		case "update":
			statefulSetUpdates++
		}
	}
	assert.Equal(t, 1, statefulSetGets, "the pass did not read the conflicted child again")
	assert.Equal(t, 2, statefulSetUpdates, "the pass did not write the adoption after the conflict")
	statefulSet, err := client.AppsV1().StatefulSets(namespace).Get(ctx, agent.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assertAnchorOwned(t, "the StatefulSet", statefulSet, agent)
	assert.Equal(t, "by an unrelated write", statefulSet.Annotations["touched"], "the adoption overwrote the unrelated write")
}
