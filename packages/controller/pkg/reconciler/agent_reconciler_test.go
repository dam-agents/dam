package reconciler

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	fakediscovery "k8s.io/client-go/discovery/fake"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

var authzPolicyListGVR = schema.GroupVersionResource{Group: "security.istio.io", Version: "v1", Resource: "authorizationpolicies"}

func newFakeDynamic(objects ...runtime.Object) *dynfake.FakeDynamicClient {
	scheme := runtime.NewScheme()
	gvrToListKind := map[schema.GroupVersionResource]string{
		authzPolicyListGVR: "AuthorizationPolicyList",
		certificateGVR:     "CertificateList",
		AgentsGVR:          "AgentList",
		UserBudgetsGVR:     "UserBudgetList",
	}
	return dynfake.NewSimpleDynamicClientWithCustomListKinds(scheme, gvrToListKind, objects...)
}

func agentToUnstructured(agent *apiv1.Agent) (*unstructured.Unstructured, error) {
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(agent)
	if err != nil {
		return nil, fmt.Errorf("converting Agent to unstructured: %w", err)
	}
	u := &unstructured.Unstructured{Object: raw}
	u.SetAPIVersion(apiv1.GroupVersion.String())
	u.SetKind("Agent")
	return u, nil
}

func agentCR() *apiv1.Agent {
	return &apiv1.Agent{
		ObjectMeta: metav1.ObjectMeta{
			Name: "my-agent", Namespace: "test-agents", UID: "agent-uid",
		},
		Spec: *testAgent,
	}
}

// UNIT_BOUNDARY_DESCRIPTION: what an Agent's removal does for the controller's delete queue — the object goes, and the cleanup follows with the UID it went with — so a test calls Delete the way the informer's event does.
func deleteAgentCR(t *testing.T, r *AgentReconciler, name string) types.UID {
	t.Helper()
	ctx := context.Background()
	cli := r.dynamic.Resource(AgentsGVR).Namespace("test-agents")
	stored, err := cli.Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	require.NoError(t, cli.Delete(ctx, name, metav1.DeleteOptions{}))
	return stored.GetUID()
}

func setupReconciler(t *testing.T, agent *apiv1.Agent, objects ...runtime.Object) (*AgentReconciler, *fake.Clientset) {
	t.Helper()
	client := fake.NewSimpleClientset(objects...)
	// UNIT_BOUNDARY_DESCRIPTION: a cluster that answers discovery and does not resize pods in place; a test that wants the resize subresource says so with clusterResizesPods.
	client.Discovery().(*fakediscovery.FakeDiscovery).Resources = []*metav1.APIResourceList{{
		GroupVersion: "v1", APIResources: []metav1.APIResource{{Name: "pods"}, {Name: "pods/status"}},
	}}
	client.PrependReactor("create", "services", func(action k8stesting.Action) (bool, runtime.Object, error) {
		svc := action.(k8stesting.CreateAction).GetObject().(*corev1.Service)
		if svc.Spec.ClusterIP == "" {
			svc.Spec.ClusterIP = "10.96.42.42"
		}
		return false, svc, nil
	})
	cfg := &config.Config{
		Namespace:          "test-agents",
		ReleaseNamespace:   "default",
		ReleaseName:        "platform",
		HarnessServerPort:  4001,
		EnvoyImage:         "mirror.gcr.io/envoyproxy/envoy:distroless-v1.40.2",
		EnvoyPort:          10000,
		IstioTrustDomain:   "cluster.local",
		IstioWaypointName:  "apiserver-waypoint",
		IstioHostProbeSNAT: []string{"169.254.7.127/32", "fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128"},
		AgentBase: config.AgentBase{
			VMIdleTimeout: config.Duration(time.Hour),
		},
		HarnessTemplateDefaults: config.HarnessTemplateDefaults{
			StorageSize: "10Gi",
		},
		DefaultUserCPUBudget:    resource.MustParse("4"),
		DefaultUserMemoryBudget: resource.MustParse("8Gi"),
	}
	var dynObjs []runtime.Object
	if agent != nil {
		u, err := agentToUnstructured(agent)
		require.NoError(t, err)
		dynObjs = append(dynObjs, u)
	}
	r := NewAgentReconciler(client, newFakeDynamic(dynObjs...), cfg).WithSecretMeta(secretMetadataClient(objects...))
	return r, client
}

func readyPod(name string) *corev1.Pod {
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "test-agents"},
		Status: corev1.PodStatus{
			Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}},
		},
	}
}

func agentCondition(t *testing.T, r *AgentReconciler, name, condType string) (string, bool) {
	t.Helper()
	u, err := r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Get(context.Background(), name, metav1.GetOptions{})
	require.NoError(t, err)
	conds, _, _ := unstructured.NestedSlice(u.Object, "status", "conditions")
	for _, c := range conds {
		m, ok := c.(map[string]interface{})
		if ok && m["type"] == condType {
			st, _ := m["status"].(string)
			return st, true
		}
	}
	return "", false
}

func rolloutSS(name string, generation, observedGen int64, updateRev string) *appsv1.StatefulSet {
	return &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "test-agents", Generation: generation},
		Spec:       appsv1.StatefulSetSpec{Replicas: new(int32(1))},
		Status:     appsv1.StatefulSetStatus{ObservedGeneration: observedGen, UpdateRevision: updateRev},
	}
}

func podAtRev(name, rev string, ready bool) *corev1.Pod {
	status := corev1.ConditionFalse
	if ready {
		status = corev1.ConditionTrue
	}
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name: name, Namespace: "test-agents",
			Labels: map[string]string{"controller-revision-hash": rev},
		},
		Status: corev1.PodStatus{
			Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: status}},
		},
	}
}

func TestPodCurrentAndReady(t *testing.T) {
	cases := []struct {
		name string
		ss   *appsv1.StatefulSet
		pod  *corev1.Pod
		want bool
	}{
		{"ready and on the latest revision", rolloutSS("x", 1, 1, "r1"), podAtRev("x-0", "r1", true), true},
		{"pod on a superseded revision (mid-rollout)", rolloutSS("x", 1, 1, "r2"), podAtRev("x-0", "r1", true), false},
		{"latest template not yet observed", rolloutSS("x", 2, 1, "r1"), podAtRev("x-0", "r1", true), false},
		{"pod current but not ready", rolloutSS("x", 1, 1, "r1"), podAtRev("x-0", "r1", false), false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, _ := setupReconciler(t, agentCR(), tc.ss, tc.pod)
			assert.Equal(t, tc.want, r.podCurrentAndReady(context.Background(), "x"))
		})
	}

	t.Run("statefulset absent", func(t *testing.T) {
		r, _ := setupReconciler(t, agentCR())
		assert.False(t, r.podCurrentAndReady(context.Background(), "ghost"))
	})
	t.Run("pod absent", func(t *testing.T) {
		r, _ := setupReconciler(t, agentCR(), rolloutSS("x", 1, 1, "r1"))
		assert.False(t, r.podCurrentAndReady(context.Background(), "x"))
	})
}

func TestForceRollStuckPod_DeletesNotReadyPodAtOldRev(t *testing.T) {
	ss := &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent-gateway", Namespace: "test-agents", UID: "ss-uid"},
		Spec: appsv1.StatefulSetSpec{
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"agent-platform.ai/role": "gateway", "agent-platform.ai/pair": "my-agent"}},
		},
		Status: appsv1.StatefulSetStatus{
			CurrentRevision: "rev-1",
			UpdateRevision:  "rev-2",
		},
	}
	stalePod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "my-agent-gateway-0",
			Namespace: "test-agents",
			Labels: map[string]string{
				"agent-platform.ai/role":   "gateway",
				"agent-platform.ai/pair":   "my-agent",
				"controller-revision-hash": "rev-1",
			},
		},
		Status: corev1.PodStatus{
			Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionFalse}},
		},
	}
	r, client := setupReconciler(t, nil, ss, stalePod)

	require.NoError(t, r.forceRollStuckPod(context.Background(), "test-agents", "my-agent-gateway"))

	_, err := client.CoreV1().Pods("test-agents").Get(context.Background(), "my-agent-gateway-0", metav1.GetOptions{})
	assert.True(t, errors.IsNotFound(err), "stale NotReady pod at old rev should be deleted; got err=%v", err)
}

func TestForceRollStuckPod_LeavesReadyOldRevPodAlone(t *testing.T) {
	ss := &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent-gateway", Namespace: "test-agents"},
		Spec: appsv1.StatefulSetSpec{
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"agent-platform.ai/role": "gateway"}},
		},
		Status: appsv1.StatefulSetStatus{
			CurrentRevision: "rev-1",
			UpdateRevision:  "rev-2",
		},
	}
	healthyPod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "my-agent-gateway-0",
			Namespace: "test-agents",
			Labels: map[string]string{
				"agent-platform.ai/role":   "gateway",
				"controller-revision-hash": "rev-1",
			},
		},
		Status: corev1.PodStatus{
			Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}},
		},
	}
	r, client := setupReconciler(t, nil, ss, healthyPod)

	require.NoError(t, r.forceRollStuckPod(context.Background(), "test-agents", "my-agent-gateway"))

	_, err := client.CoreV1().Pods("test-agents").Get(context.Background(), "my-agent-gateway-0", metav1.GetOptions{})
	assert.NoError(t, err, "Ready old-rev pod must not be deleted — let normal rolling-update handle it")
}

func TestForceRollStuckPod_NoopWhenRevisionsMatch(t *testing.T) {
	ss := &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent-gateway", Namespace: "test-agents"},
		Spec: appsv1.StatefulSetSpec{
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"agent-platform.ai/role": "gateway"}},
		},
		Status: appsv1.StatefulSetStatus{
			CurrentRevision: "rev-1",
			UpdateRevision:  "rev-1",
		},
	}
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "my-agent-gateway-0",
			Namespace: "test-agents",
			Labels:    map[string]string{"agent-platform.ai/role": "gateway", "controller-revision-hash": "rev-1"},
		},
		Status: corev1.PodStatus{
			Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionFalse}},
		},
	}
	r, client := setupReconciler(t, nil, ss, pod)

	require.NoError(t, r.forceRollStuckPod(context.Background(), "test-agents", "my-agent-gateway"))

	_, err := client.CoreV1().Pods("test-agents").Get(context.Background(), "my-agent-gateway-0", metav1.GetOptions{})
	assert.NoError(t, err, "no-op required when SS revisions match")
}

func gatewayRevFixture(currentRev, updateRev, podRev string, ready bool) (*appsv1.StatefulSet, *corev1.Pod) {
	labels := map[string]string{"agent-platform.ai/role": "gateway", "agent-platform.ai/pair": "my-agent"}
	ss := &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent-gateway", Namespace: "test-agents", UID: "ss-uid"},
		Spec:       appsv1.StatefulSetSpec{Selector: &metav1.LabelSelector{MatchLabels: labels}},
		Status:     appsv1.StatefulSetStatus{CurrentRevision: currentRev, UpdateRevision: updateRev},
	}
	podLabels := map[string]string{"controller-revision-hash": podRev}
	for k, v := range labels {
		podLabels[k] = v
	}
	readyStatus := corev1.ConditionFalse
	if ready {
		readyStatus = corev1.ConditionTrue
	}
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "my-agent-gateway-0", Namespace: "test-agents", Labels: podLabels},
		Status: corev1.PodStatus{
			Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: readyStatus}},
		},
	}
	return ss, pod
}

func TestForceRollStuckPod_DeletesNotReadyPodAtIntermediateRev(t *testing.T) {
	ss, stuckPod := gatewayRevFixture("rev-1", "rev-3", "rev-2", false)
	r, client := setupReconciler(t, nil, ss, stuckPod)

	require.NoError(t, r.forceRollStuckPod(context.Background(), "test-agents", "my-agent-gateway"))

	_, err := client.CoreV1().Pods("test-agents").Get(context.Background(), "my-agent-gateway-0", metav1.GetOptions{})
	assert.True(t, errors.IsNotFound(err),
		"pod wedged on an intermediate revision must be evicted; got err=%v", err)
}

func TestForceRollStuckPod_DeletesStuckPodWhenCorrectionReusedPriorRevision(t *testing.T) {
	ss, stuckPod := gatewayRevFixture("rev-1", "rev-1", "rev-2", false)
	r, client := setupReconciler(t, nil, ss, stuckPod)

	require.NoError(t, r.forceRollStuckPod(context.Background(), "test-agents", "my-agent-gateway"))

	_, err := client.CoreV1().Pods("test-agents").Get(context.Background(), "my-agent-gateway-0", metav1.GetOptions{})
	assert.True(t, errors.IsNotFound(err),
		"pod off the update revision must be evicted even when current==update; got err=%v", err)
}

func TestForceRollStuckPod_WaitsForObservedGeneration(t *testing.T) {
	ss, stuckPod := gatewayRevFixture("rev-1", "rev-1", "rev-2", false)
	ss.Generation = 2
	ss.Status.ObservedGeneration = 1
	r, client := setupReconciler(t, nil, ss, stuckPod)

	require.NoError(t, r.forceRollStuckPod(context.Background(), "test-agents", "my-agent-gateway"))

	_, err := client.CoreV1().Pods("test-agents").Get(context.Background(), "my-agent-gateway-0", metav1.GetOptions{})
	assert.NoError(t, err, "must not evict against an unobserved target revision")
}

func TestGatewayNotReadyCause(t *testing.T) {
	oomPod := podAtRev("my-agent-gateway-0", "rev-2", false)
	oomPod.Status.ContainerStatuses = []corev1.ContainerStatus{{
		Name: "envoy",
		State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{
			Reason: "OOMKilled", ExitCode: 137,
		}},
	}}

	cases := []struct {
		name       string
		objects    []runtime.Object
		wantReason string
	}{
		{
			name:       "no pod yet",
			objects:    []runtime.Object{rolloutSS("my-agent-gateway", 1, 1, "rev-2")},
			wantReason: "PodNotReady",
		},
		{
			name: "on the target revision, still starting",
			objects: []runtime.Object{
				rolloutSS("my-agent-gateway", 1, 1, "rev-2"),
				podAtRev("my-agent-gateway-0", "rev-2", false),
			},
			wantReason: "PodNotReady",
		},
		{
			name: "wedged on a superseded revision",
			objects: []runtime.Object{
				rolloutSS("my-agent-gateway", 1, 1, "rev-3"),
				podAtRev("my-agent-gateway-0", "rev-2", false),
			},
			wantReason: apiv1.ReasonStuckOnSupersededRevision,
		},
		{
			name: "ready pod on an old revision is an ordinary roll",
			objects: []runtime.Object{
				rolloutSS("my-agent-gateway", 1, 1, "rev-3"),
				podAtRev("my-agent-gateway-0", "rev-2", true),
			},
			wantReason: "PodNotReady",
		},
		{
			name: "statefulset has not observed the newest template",
			objects: []runtime.Object{
				rolloutSS("my-agent-gateway", 2, 1, "rev-2"),
				podAtRev("my-agent-gateway-0", "rev-1", false),
			},
			wantReason: "PodNotReady",
		},
		{
			name: "abnormal termination outranks the revision mismatch",
			objects: []runtime.Object{
				rolloutSS("my-agent-gateway", 1, 1, "rev-3"),
				oomPod,
			},
			wantReason: "OutOfMemory",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, _ := setupReconciler(t, nil, tc.objects...)
			reason, _ := r.gatewayNotReadyCause(context.Background(), "my-agent-gateway")
			assert.Equal(t, tc.wantReason, reason)
		})
	}
}

func TestEnsureLeafSecretOwnerReference_AddsOwnerRef(t *testing.T) {
	agent := agentCR()
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "my-agent-envoy-tls",
			Namespace: "test-agents",
		},
		Type: corev1.SecretTypeTLS,
	}
	r, client := setupReconciler(t, agent, secret)

	require.NoError(t, r.ensureSecretOwnerReference(context.Background(), EnvoyLeafSecretName("my-agent"), nil, agentOwnerRef(agent)))

	got, err := client.CoreV1().Secrets("test-agents").Get(context.Background(), "my-agent-envoy-tls", metav1.GetOptions{})
	require.NoError(t, err)
	require.Len(t, got.OwnerReferences, 1)
	assert.Equal(t, agent.UID, got.OwnerReferences[0].UID)
	assert.Equal(t, "Agent", got.OwnerReferences[0].Kind)
	assert.Equal(t, agent.Name, got.OwnerReferences[0].Name)
}

func TestEnsureLeafSecretOwnerReference_Idempotent(t *testing.T) {
	agent := agentCR()
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "my-agent-envoy-tls",
			Namespace: "test-agents",
			OwnerReferences: []metav1.OwnerReference{{
				APIVersion: apiv1.GroupVersion.String(), Kind: "Agent", Name: agent.Name, UID: agent.UID,
			}},
		},
	}
	r, client := setupReconciler(t, agent, secret)

	require.NoError(t, r.ensureSecretOwnerReference(context.Background(), EnvoyLeafSecretName("my-agent"), nil, agentOwnerRef(agent)))

	got, err := client.CoreV1().Secrets("test-agents").Get(context.Background(), "my-agent-envoy-tls", metav1.GetOptions{})
	require.NoError(t, err)
	require.Len(t, got.OwnerReferences, 1, "must not duplicate the owner ref across reconciles")
}

// TEST_SCENARIO: the sweep collects a leaf it issued and nothing else. A Secret is one because its Certificate wrote the leaf label and its name is that Agent's leaf, or, when it predates the label, because the platform left a mark on it or on the Certificate that issued it. A Secret that credits its issue to a Certificate the platform does not name is left alone, and every delete names the UID and the resource version the sweep saw.
func TestReconcileOrphanLeafSecrets(t *testing.T) {
	ctx := context.Background()
	leaf := func(name, uid string, labels map[string]string, ownerRefs ...metav1.OwnerReference) *corev1.Secret {
		return &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:            name,
				Namespace:       "test-agents",
				UID:             types.UID(uid),
				ResourceVersion: "7",
				Labels:          labels,
				OwnerReferences: ownerRefs,
				Annotations:     map[string]string{annCertManagerCertificate: name},
			},
			Type: corev1.SecretTypeTLS,
		}
	}
	labelled := func(name, agent, uid string) *corev1.Secret {
		return leaf(name, uid, map[string]string{LabelAgent: agent, labelEnvoyLeaf: agent})
	}
	orphan := labelled("deleted-agent-envoy-tls", "deleted-agent", "orphan-uid")
	live := labelled("my-agent-envoy-tls", "my-agent", "live-uid")
	staleLabel := labelled("stale-envoy-tls", "deleted-agent", "stale-uid")
	agentOwned := leaf("legacy-agent-envoy-tls", "legacy-uid", nil, metav1.OwnerReference{
		APIVersion: apiv1.GroupVersion.String(), Kind: "Agent", Name: "legacy-agent", UID: "legacy-agent-uid",
	})
	anchorOwned := leaf("anchored-agent-envoy-tls", "anchor-leaf-uid", nil, metav1.OwnerReference{
		APIVersion: "v1", Kind: "ConfigMap", Name: "anchored-agent-anchor", UID: "anchor-uid",
	})
	certOwned := leaf("cert-owned-envoy-tls", "cert-owned-uid", nil)
	foreign := leaf("metrics-envoy-tls", "foreign-uid", nil)
	unrelated := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "vault-envoy-tls", Namespace: "test-agents", UID: "unrelated-uid"},
		Type:       corev1.SecretTypeTLS,
	}
	r, client := setupReconciler(t, agentCR(), orphan, live, staleLabel, agentOwned, anchorOwned, certOwned, foreign, unrelated)
	var deleted []k8stesting.DeleteAction
	client.PrependReactor("delete", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		deleted = append(deleted, action.(k8stesting.DeleteAction))
		return false, nil, nil
	})
	createCertificate := func(name string, ownerRefs ...metav1.OwnerReference) {
		cert := &unstructured.Unstructured{}
		cert.SetAPIVersion(certificateGVR.GroupVersion().String())
		cert.SetKind("Certificate")
		cert.SetName(name)
		cert.SetNamespace("test-agents")
		cert.SetOwnerReferences(ownerRefs)
		_, err := r.dynamic.Resource(certificateGVR).Namespace("test-agents").Create(ctx, cert, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	createCertificate("cert-owned-envoy-tls", metav1.OwnerReference{
		APIVersion: apiv1.GroupVersion.String(), Kind: "Agent", Name: "cert-owned", UID: "cert-owned-agent-uid",
	})
	createCertificate("metrics-envoy-tls")

	r.ReconcileOrphanLeafSecrets(ctx)

	for _, gone := range []corev1.Secret{*orphan, *agentOwned, *anchorOwned, *certOwned} {
		_, err := client.CoreV1().Secrets("test-agents").Get(ctx, gone.Name, metav1.GetOptions{})
		assert.True(t, errors.IsNotFound(err), "%s is a leaf of a missing Agent and must be deleted", gone.Name)
	}
	_, err := client.CoreV1().Secrets("test-agents").Get(ctx, live.Name, metav1.GetOptions{})
	assert.NoError(t, err, "a live Agent's leaf Secret must be retained")
	_, err = client.CoreV1().Secrets("test-agents").Get(ctx, staleLabel.Name, metav1.GetOptions{})
	assert.NoError(t, err, "a stale leaf label must not make another Secret an Agent's leaf")
	_, err = client.CoreV1().Secrets("test-agents").Get(ctx, foreign.Name, metav1.GetOptions{})
	assert.NoError(t, err, "a certificate another Certificate in the namespace issued must be left alone")
	_, err = client.CoreV1().Secrets("test-agents").Get(ctx, unrelated.Name, metav1.GetOptions{})
	assert.NoError(t, err, "a TLS Secret that only resembles a leaf by its name must not be touched")
	require.Len(t, deleted, 4)
	for _, action := range deleted {
		preconditions := action.GetDeleteOptions().Preconditions
		require.NotNil(t, preconditions, "%s must not be deleted blind", action.GetName())
		require.NotNil(t, preconditions.UID)
		require.NotNil(t, preconditions.ResourceVersion, "%s must not be deleted by a sweep that saw another version of it", action.GetName())
		assert.Equal(t, "7", *preconditions.ResourceVersion)
	}
}

func secretListCount(client *fake.Clientset) int {
	count := 0
	for _, action := range client.Actions() {
		if action.GetVerb() == "list" && action.GetResource().Resource == "secrets" {
			count++
		}
	}
	return count
}

// TEST_SCENARIO: a Secret that changed after the sweep listed it is left to the next pass: the delete names the resource version the list carried, the API server answers a conflict, and the pass neither retries nor treats it as a failure.
func TestReconcileOrphanLeafSecretsLeavesAChangedSecretToTheNextSweep(t *testing.T) {
	orphan := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:            EnvoyLeafSecretName("deleted-agent"),
			Namespace:       "test-agents",
			UID:             "orphan-uid",
			ResourceVersion: "7",
			Labels:          map[string]string{labelEnvoyLeaf: "deleted-agent"},
		},
		Type: corev1.SecretTypeTLS,
	}
	r, client := setupReconciler(t, agentCR(), orphan)
	attempts := 0
	client.PrependReactor("delete", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
		attempts++
		return true, nil, errors.NewConflict(schema.GroupResource{Resource: "secrets"}, orphan.Name, fmt.Errorf("the object has been modified"))
	})

	r.ReconcileOrphanLeafSecrets(context.Background())

	assert.Equal(t, 1, attempts, "a conflict is deferred to the next pass, not retried in this one")
}

// TEST_SCENARIO: The pass reads one inventory of Secret metadata and asks the API server for the two sets it means, so no Secret payload enters the controller: the leaves by their label, and the Secrets that predate it, restricted to certificate Secrets. An Agent in the fleet costs no live read, and a leaf whose Agent is gone is still removed.
func TestReconcileOrphanLeafSecretsReadsTheFleetOnce(t *testing.T) {
	ctx := context.Background()
	agents := anchorPassAgents(5)
	leaves := make([]runtime.Object, 0, len(agents))
	for _, agent := range agents {
		leaves = append(leaves, &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:      EnvoyLeafSecretName(agent.Name),
				Namespace: "test-agents",
				Labels:    map[string]string{LabelAgent: agent.Name, labelEnvoyLeaf: agent.Name},
			},
			Type: corev1.SecretTypeTLS,
		})
	}

	empty, emptyClient := setupReconciler(t, nil)
	emptyBackend := newRecordingBackend(crAgentBackend{dynamic: empty.dynamic, namespace: empty.config.Namespace})
	empty.WithAgentBackend(emptyBackend)
	createAgents(t, empty, agents...)
	empty.ReconcileOrphanLeafSecrets(ctx)
	lists, gets := emptyBackend.readCounts()
	assert.Equal(t, 0, lists, "the pass listed the fleet with no leaf Secret to check")
	assert.Equal(t, 0, gets, "the pass read an Agent with no leaf Secret to check")
	assert.Zero(t, secretListCount(emptyClient), "a pass with no leaf must not list Secrets")

	r, client := setupReconciler(t, nil, leaves...)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	r.WithAgentBackend(backend)
	createAgents(t, r, agents...)
	var listed []metav1.ListOptions
	inner := r.listSecretMeta
	r.listSecretMeta = func(ctx context.Context, opts metav1.ListOptions) ([]metav1.Object, error) {
		listed = append(listed, opts)
		return inner(ctx, opts)
	}
	lists, gets = backend.readCounts()
	r.ReconcileOrphanLeafSecrets(ctx)
	afterLists, afterGets := backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the pass read the fleet more than once")
	assert.Equal(t, 0, afterGets-gets, "the pass read a healthy Agent live")
	assert.Equal(t, []metav1.ListOptions{
		{LabelSelector: labelEnvoyLeaf, FieldSelector: "type=kubernetes.io/tls"},
		{LabelSelector: "!" + labelEnvoyLeaf, FieldSelector: "type=kubernetes.io/tls"},
	}, listed, "the pass named the leaves and the Secrets that predate the label to the API server")
	assert.Zero(t, secretListCount(client), "the pass listed Secrets through the client that carries their payloads")
	for _, agent := range agents {
		_, err := client.CoreV1().Secrets("test-agents").Get(ctx, EnvoyLeafSecretName(agent.Name), metav1.GetOptions{})
		require.NoError(t, err, "a live Agent's leaf Secret was removed")
	}

	orphan := agents[2]
	require.NoError(t, r.dynamic.Resource(AgentsGVR).Namespace(r.config.Namespace).Delete(ctx, orphan.Name, metav1.DeleteOptions{}))
	lists, gets = backend.readCounts()
	r.ReconcileOrphanLeafSecrets(ctx)
	afterLists, afterGets = backend.readCounts()
	assert.Equal(t, 1, afterLists-lists, "the pass read the fleet more than once")
	assert.Equal(t, 1, afterGets-gets, "the pass read more than the one suspect live")
	_, err := client.CoreV1().Secrets("test-agents").Get(ctx, EnvoyLeafSecretName(orphan.Name), metav1.GetOptions{})
	assert.True(t, errors.IsNotFound(err), "the leaf Secret of a deleted Agent outlived the pass")
}

// TEST_SCENARIO: On the custom resources the pass keeps reading each candidate live, so a bulk Agent
// TEST_SCENARIO: list that times out costs no collection there, and an orphan is still removed.
func TestReconcileOrphanLeafSecretsInCRDModeReadsEachCandidateLive(t *testing.T) {
	ctx := context.Background()
	live := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name: EnvoyLeafSecretName("my-agent"), Namespace: "test-agents",
			Labels: map[string]string{labelEnvoyLeaf: "my-agent"},
		},
		Type: corev1.SecretTypeTLS,
	}
	orphan := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name: EnvoyLeafSecretName("deleted-agent"), Namespace: "test-agents",
			Labels: map[string]string{labelEnvoyLeaf: "deleted-agent"},
		},
		Type: corev1.SecretTypeTLS,
	}
	r, client := setupReconciler(t, agentCR(), live, orphan)
	backend := newRecordingBackend(crAgentBackend{dynamic: r.dynamic, namespace: r.config.Namespace})
	backend.writable = true
	r.WithAgentBackend(backend)
	require.False(t, r.anchors, "the custom resources are not the authority of the anchor mode")

	lists, gets := backend.readCounts()
	r.ReconcileOrphanLeafSecrets(ctx)
	afterLists, afterGets := backend.readCounts()
	assert.Equal(t, 0, afterLists-lists, "the pass listed the fleet on the custom resources")
	assert.Equal(t, 2, afterGets-gets, "the pass did not read each candidate live")

	_, err := client.CoreV1().Secrets("test-agents").Get(ctx, orphan.Name, metav1.GetOptions{})
	assert.True(t, errors.IsNotFound(err), "the leaf Secret of a deleted Agent outlived the pass")
	_, err = client.CoreV1().Secrets("test-agents").Get(ctx, live.Name, metav1.GetOptions{})
	assert.NoError(t, err, "a live Agent's leaf Secret must be retained")
}

func TestEnsureLeafSecretOwnerReference_NoSecretYetIsNoop(t *testing.T) {
	agent := agentCR()
	r, _ := setupReconciler(t, agent)
	assert.NoError(t, r.ensureSecretOwnerReference(context.Background(), EnvoyLeafSecretName("my-agent"), nil, agentOwnerRef(agent)))
}
