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
// TEST_SCENARIO: whatever the fleet's size, create the three missing anchors, and update exactly the children
// TEST_SCENARIO: still owned by the custom resource, with the two dynamic kinds listed once each.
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
	assert.Zero(t, counts["get"], "the pass read a child one by one")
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
