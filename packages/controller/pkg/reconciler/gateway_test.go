package reconciler

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/kubernetes/fake"
)

func TestBuildGatewayStatefulSet_Shape(t *testing.T) {
	secrets := []corev1.Secret{credSecret("platform-cred-aaa", "api.example.com")}
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), secrets, nil, gatewayChoices{})

	require.NotNil(t, ss)
	assert.Equal(t, "my-instance-gateway", ss.Name)
	assert.Equal(t, "test-agents", ss.Namespace)
	assert.Equal(t, int32(1), *ss.Spec.Replicas)

	require.Len(t, ss.OwnerReferences, 1)
	assert.Equal(t, "cm-uid-123", string(ss.OwnerReferences[0].UID))

	labels := ss.Spec.Template.Labels
	assert.Equal(t, "my-instance", labels["agent-platform.ai/agent"])
	assert.Equal(t, "my-instance", labels["agent-platform.ai/pair"])
	assert.Equal(t, "gateway", labels["agent-platform.ai/role"])
	assert.Equal(t, testOwner, labels[envoyOwnerLabel], "a runner's egress admits gateways by this label")
	assert.NotContains(t, ss.Spec.Selector.MatchLabels, envoyOwnerLabel,
		"a StatefulSet selector is immutable, so the owner label is on the pods only and existing gateways keep reconciling")

	require.Len(t, ss.Spec.Template.Spec.Containers, 1, "gateway pod has exactly one Envoy container")
	envoy := ss.Spec.Template.Spec.Containers[0]
	assert.Equal(t, "envoy", envoy.Name)
	assert.Equal(t, "mirror.gcr.io/envoyproxy/envoy:distroless-v1.40.2", envoy.Image)

	mountPaths := map[string]string{}
	for _, m := range envoy.VolumeMounts {
		mountPaths[m.Name] = m.MountPath
	}
	assert.Equal(t, "/etc/envoy/credentials/cred-platform-cred-aaa", mountPaths["cred-platform-cred-aaa"])
	assert.Equal(t, "/etc/envoy/tls", mountPaths["envoy-tls"])
	assert.Equal(t, "/etc/envoy", mountPaths["envoy-bootstrap"])
}

// TEST_SCENARIO: a Connection Secret holds more than its chains read, such as the client secret and the refresh token the api-server keeps beside the keys the gateway sends. The gateway mounts only the files its chains name, so the rest never reaches the pod.
func TestBuildGatewayStatefulSet_MountsOnlyTheKeysItsChainsRead(t *testing.T) {
	host := "api.example.com"
	cred := credSecret("platform-cred-aaa", host)
	cred.Annotations[envoyInjectionHostsAnn] = `[{"host":"` + host + `","headerName":"Authorization","caKey":"ca.pem","sdsKey":"` + sdsFileKeyForHost(host) + `"}]`
	cred.Data["ca.pem"] = []byte("ca")
	cred.Data["refresh_token"] = []byte("refresh")
	cred.Data["client_secret"] = []byte("client")

	assert.ElementsMatch(t,
		[]string{sdsFileKeyForHost(host), "ca.pem"},
		mountedKeysOf(t, BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), []corev1.Secret{cred}, nil, gatewayChoices{}), cred.Name),
	)
}

// TEST_SCENARIO: an entry may name its own SDS file, which the gateway must mount whatever its name looks like, or the chain would find no credential there.
func TestBuildGatewayStatefulSet_MountsTheSDSFileAnEntryNames(t *testing.T) {
	cred := credSecret("platform-cred-aaa", "api.example.com")
	cred.Annotations[envoyInjectionHostsAnn] = `[{"host":"api.example.com","headerName":"Authorization","sdsKey":"delivered-credential"}]`
	delete(cred.Data, sdsFileKeyForHost("api.example.com"))
	cred.Data["delivered-credential"] = []byte("resources: []")

	assert.Equal(t,
		[]string{"delivered-credential"},
		mountedKeysOf(t, BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), []corev1.Secret{cred}, nil, gatewayChoices{}), cred.Name),
	)
}

func mountedKeysOf(t *testing.T, ss *appsv1.StatefulSet, secretName string) []string {
	t.Helper()
	for _, v := range ss.Spec.Template.Spec.Volumes {
		if v.Name != "cred-"+secretName {
			continue
		}
		require.NotNil(t, v.Secret)
		keys := make([]string, 0, len(v.Secret.Items))
		for _, item := range v.Secret.Items {
			keys = append(keys, item.Key)
		}
		return keys
	}
	require.FailNow(t, "no volume for "+secretName)
	return nil
}

// TEST_SCENARIO: the proxy holds every Agent's credentials, and its own configuration is rendered from hosts a user names. So it runs in a shape that cannot gain privilege: no capability, no privilege escalation, the runtime's own seccomp profile, and a read-only root.
func TestBuildGatewayStatefulSet_TheProxyCannotGainPrivilege(t *testing.T) {
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	envoy := ss.Spec.Template.Spec.Containers[0]

	require.NotNil(t, envoy.SecurityContext)
	assert.Equal(t, []corev1.Capability{"ALL"}, envoy.SecurityContext.Capabilities.Drop)
	assert.False(t, *envoy.SecurityContext.AllowPrivilegeEscalation)
	assert.True(t, *envoy.SecurityContext.RunAsNonRoot)
	assert.True(t, *envoy.SecurityContext.ReadOnlyRootFilesystem)
	require.NotNil(t, envoy.SecurityContext.SeccompProfile)
	assert.Equal(t, corev1.SeccompProfileTypeRuntimeDefault, envoy.SecurityContext.SeccompProfile.Type)
}

func TestBuildGatewayStatefulSet_Hibernated(t *testing.T) {
	ss := BuildGatewayStatefulSet("my-instance", testOwner, true, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	assert.Equal(t, int32(0), *ss.Spec.Replicas, "gateway scales with the agent")
}

func TestBuildGatewayStatefulSet_AutomountSAFalse(t *testing.T) {
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NotNil(t, ss.Spec.Template.Spec.AutomountServiceAccountToken)
	assert.False(t, *ss.Spec.Template.Spec.AutomountServiceAccountToken,
		"gateway pod must have no SA token — Secret-read RBAC would bypass volume-mount scoping")
	require.NotNil(t, ss.Spec.Template.Spec.EnableServiceLinks)
	assert.False(t, *ss.Spec.Template.Spec.EnableServiceLinks,
		"service links would inject one env var set per sibling agent Service; nothing in the pod reads them")
}

func TestBuildGatewayStatefulSet_RollingUpdateMaxUnavailable(t *testing.T) {
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NotNil(t, ss.Spec.UpdateStrategy.RollingUpdate, "rolling update strategy must be set explicitly")
	require.NotNil(t, ss.Spec.UpdateStrategy.RollingUpdate.MaxUnavailable)
	assert.Equal(t, "1", ss.Spec.UpdateStrategy.RollingUpdate.MaxUnavailable.String(),
		"single-replica gateway must allow 1 unavailable so rollouts can proceed past a CrashLoop pod")
}

func TestBuildGatewayStatefulSet_NoAgentVolumes(t *testing.T) {
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	for _, v := range ss.Spec.Template.Spec.Volumes {
		assert.NotContains(t, v.Name, "home-agent",
			"gateway must not mount the workspace PVC")
		assert.NotEqual(t, "ca-cert", v.Name,
			"ca-cert is the agent-side projection; gateway holds the full leaf Secret")
	}
}

// TEST_SCENARIO: Envoy reads its bootstrap once, at start, so an input that reaches only the rendered bootstrap must change the gateway pod template or the running pod keeps the old value. The egress approval timeout is such an input: it is in no other part of the template, so changing it alone must change the template hash, and a reconcile from unchanged inputs must not.
func TestAGatewayRollsWhenItsRenderedBootstrapChanges(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	hash := func() string {
		ss := getStatefulSet(t, r, GatewayName("my-agent"))
		return templateHash(ss.Spec.Template, ss.Spec.UpdateStrategy)
	}

	require.NoError(t, r.Reconcile(ctx, agent))
	before := hash()
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, before, hash(), "an unchanged render must not roll the gateway")

	r.config.ExtAuthzHoldSeconds += 60
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.NotEqual(t, before, hash(), "the rendered bootstrap must roll the gateway")
}

func TestBuildGatewayService(t *testing.T) {
	svc := BuildGatewayService("my-instance", testConfig, configMapOwnerRef(testOwnerCM))
	assert.Equal(t, "my-instance-gateway", svc.Name)
	assert.Empty(t, svc.Spec.ClusterIP, "gateway Service must not be headless")
	require.NotEmpty(t, svc.Spec.Ports)
	assert.Equal(t, "proxy", svc.Spec.Ports[0].Name)
	assert.Equal(t, int32(10000), svc.Spec.Ports[0].Port)

	assert.Equal(t, "my-instance", svc.Spec.Selector["agent-platform.ai/pair"])
	assert.Equal(t, "gateway", svc.Spec.Selector["agent-platform.ai/role"])
}

// TEST_SCENARIO: a rotated credential reaches the gateway only when the kubelet re-syncs its pod, so a new resource version on a mounted credential Secret must change the gateway pod's annotation, and nothing else may. An unchanged set writes nothing, so the pod update this causes does not loop the reconcile, and an allow-only Secret, which is never mounted, does not count.
func TestRefreshGatewayCredentials_AnnotatesOnRotationOnly(t *testing.T) {
	ctx := context.Background()
	client := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "a-gateway-0", Namespace: testConfig.Namespace}})
	r := NewAgentReconciler(client, nil, newFakeMetadata(client, nil), testConfig)
	cred := credSecret("platform-cred-aaa", "api.example.com")
	cred.ResourceVersion = "1"
	allowOnly := credSecret("platform-cred-bbb", "allow.example.com")
	allowOnly.Labels[envoySecretTypeLabel] = envoySecretTypeAllowOnly
	allowOnly.ResourceVersion = "1"
	now := time.Date(2026, 10, 19, 18, 4, 12, 0, time.UTC)
	refresh := func(at time.Time, secrets ...corev1.Secret) time.Duration {
		recheck, err := r.refreshGatewayCredentials(ctx, "a-gateway", secrets, at)
		require.NoError(t, err)
		return recheck
	}

	refresh(now, cred, allowOnly)
	first := gatewayPodAnnotations(t, client, "a-gateway-0")[annGatewayCredentialsRev]
	require.NotEmpty(t, first)
	refresh(now.Add(time.Minute), cred, allowOnly)
	settled := countActions(client.Actions(), "patch", "")

	allowOnly.ResourceVersion = "2"
	assert.Zero(t, refresh(now.Add(2*time.Minute), cred, allowOnly))
	assert.Equal(t, settled, countActions(client.Actions(), "patch", ""), "an unchanged mounted set must not write the pod")

	cred.ResourceVersion = "2"
	refresh(now.Add(3*time.Minute), cred, allowOnly)
	assert.NotEqual(t, first, gatewayPodAnnotations(t, client, "a-gateway-0")[annGatewayCredentialsRev], "a rotated credential must change the annotation")

	_, err := r.refreshGatewayCredentials(ctx, "b-gateway", []corev1.Secret{cred}, now)
	require.NoError(t, err, "a hibernated gateway has no pod to refresh")
}

// TEST_SCENARIO: the sync one annotation change causes can run before the kubelet's own copy of the Secret has the new version, and the old key then stays mounted until the periodic sync, a minute later. So a rotation must sync the pod a second time once the kubelet's copy has caught up: the first change asks to come back after the wait, an early return writes nothing and asks again for the time left, and the return after the wait changes a second annotation. Both done, the revision is settled and writes nothing more. A pod with no revision yet mounted its Secrets when it started, so it takes both at once and nothing comes back for it.
func TestRefreshGatewayCredentials_SyncsTwiceForAStaleKubeletCopy(t *testing.T) {
	ctx := context.Background()
	client := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "a-gateway-0", Namespace: testConfig.Namespace}})
	r := NewAgentReconciler(client, nil, newFakeMetadata(client, nil), testConfig)
	cred := credSecret("platform-cred-aaa", "api.example.com")
	cred.ResourceVersion = "7"
	now := time.Date(2026, 10, 19, 18, 4, 12, 0, time.UTC)
	refresh := func(at time.Time) time.Duration {
		recheck, err := r.refreshGatewayCredentials(ctx, "a-gateway", []corev1.Secret{cred}, at)
		require.NoError(t, err)
		return recheck
	}

	assert.Zero(t, refresh(now), "a pod with no revision yet mounted its Secrets when it started")
	assert.Equal(t, 1, countActions(client.Actions(), "patch", ""))
	ann := gatewayPodAnnotations(t, client, "a-gateway-0")
	assert.Equal(t, ann[annGatewayCredentialsRev], ann[annGatewayCredentialsResync])

	cred.ResourceVersion = "8"
	assert.Equal(t, gatewayCredentialsResyncWait, refresh(now), "the first sync after a rotation asks to come back for the second")
	assert.Equal(t, 2, countActions(client.Actions(), "patch", ""))
	ann = gatewayPodAnnotations(t, client, "a-gateway-0")
	assert.NotEqual(t, ann[annGatewayCredentialsRev], ann[annGatewayCredentialsResync], "the second sync is still due")

	assert.Equal(t, gatewayCredentialsResyncWait-2*time.Second, refresh(now.Add(2*time.Second)), "an early return waits for the time left")
	assert.Equal(t, 2, countActions(client.Actions(), "patch", ""), "an early return writes nothing")

	assert.Zero(t, refresh(now.Add(gatewayCredentialsResyncWait)))
	assert.Equal(t, 3, countActions(client.Actions(), "patch", ""), "the second sync is a second write")
	ann = gatewayPodAnnotations(t, client, "a-gateway-0")
	assert.Equal(t, ann[annGatewayCredentialsRev], ann[annGatewayCredentialsResync])

	assert.Zero(t, refresh(now.Add(time.Minute)))
	assert.Equal(t, 3, countActions(client.Actions(), "patch", ""), "a settled revision writes nothing")
}

func gatewayPodAnnotations(t *testing.T, client *fake.Clientset, pod string) map[string]string {
	t.Helper()
	p, err := client.CoreV1().Pods(testConfig.Namespace).Get(context.Background(), pod, metav1.GetOptions{})
	require.NoError(t, err)
	return p.Annotations
}

// TEST_SCENARIO: every agent has a gateway StatefulSet of one pod and every owner gateway a Deployment of one, so a spread that selects one gateway's pods spreads nothing. The spread selects every gateway pod of the install, an agent's own and an owner's, across agents and owners, and only prefers a node with fewer of them, so a wake never waits for an even spread.
func TestGatewayPodsSpreadAcrossNodesWithEveryOtherGateway(t *testing.T) {
	mine := BuildGatewayStatefulSet("agent-a", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	theirs := BuildGatewayStatefulSet("agent-b", "owner-2", false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})

	require.Len(t, mine.Spec.Template.Spec.TopologySpreadConstraints, 1)
	spread := mine.Spec.Template.Spec.TopologySpreadConstraints[0]
	assert.Equal(t, corev1.LabelHostname, spread.TopologyKey)
	assert.Equal(t, int32(1), spread.MaxSkew)
	assert.Equal(t, corev1.ScheduleAnyway, spread.WhenUnsatisfiable)
	selector, err := metav1.LabelSelectorAsSelector(spread.LabelSelector)
	require.NoError(t, err)
	assert.True(t, selector.Matches(labels.Set(mine.Spec.Template.Labels)), "its own pod")
	assert.True(t, selector.Matches(labels.Set(theirs.Spec.Template.Labels)), "another owner's agent's gateway pod")
	assert.False(t, selector.Matches(labels.Set{LabelAgent: "agent-a", LabelPair: "agent-a"}), "not the agent's other pods")

	owners := buildOwnerGatewayDeployment("owner-3", testConfig, nil, 1)
	assert.Equal(t, mine.Spec.Template.Spec.TopologySpreadConstraints, owners.Spec.Template.Spec.TopologySpreadConstraints, "an owner gateway pod spreads the same way")
	assert.True(t, selector.Matches(labels.Set(owners.Spec.Template.Labels)), "and counts toward every gateway's spread")
}

// TEST_SCENARIO: the spread arrives on an install whose gateways are already awake. Writing it into an awake gateway's template would restart that pod, a reconnect for every awake agent at the upgrade, so an awake gateway keeps the template it runs; it takes the spread when it next sleeps, written at zero replicas where nothing restarts.
func TestTheGatewaySpreadReachesAnAwakeGatewayWhenItNextSleeps(t *testing.T) {
	ctx := context.Background()
	r, client := setupReconciler(t, agentCR())
	desired := BuildGatewayStatefulSet("my-agent", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	before := desired.DeepCopy()
	before.Spec.Template.Spec.TopologySpreadConstraints = nil
	require.NoError(t, r.applyStatefulSet(ctx, before, true))

	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), true))
	awake, err := client.AppsV1().StatefulSets("test-agents").Get(ctx, desired.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Empty(t, awake.Spec.Template.Spec.TopologySpreadConstraints, "the awake pod is not restarted for the spread")

	zero := int32(0)
	awake.Spec.Replicas = &zero
	_, err = client.AppsV1().StatefulSets("test-agents").Update(ctx, awake, metav1.UpdateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), false))
	asleep, err := client.AppsV1().StatefulSets("test-agents").Get(ctx, desired.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Len(t, asleep.Spec.Template.Spec.TopologySpreadConstraints, 1, "the sleeping gateway takes it, for its next start")
}

// TEST_SCENARIO: the #2817 race. A reconcile renders the gateway while a Connection Secret still exists and writes that render after the Secret is deleted, so the pod waits on a mount that never appears. The next render drops the Secret, its template hash differs from the one the stale write stamped, and the StatefulSet is written again without the dead reference: the unchanged-hash skip never keeps a stale render.
func TestAGatewayWrittenFromAStaleRenderLosesTheDeletedSecretAtTheNextRender(t *testing.T) {
	ctx := context.Background()
	r, client := setupReconciler(t, agentCR())
	stale := BuildGatewayStatefulSet("my-agent", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), []corev1.Secret{credSecret("platform-conn-deleted", "api.example.com")}, nil, gatewayChoices{})
	require.NoError(t, r.applyStatefulSet(ctx, stale, true))
	require.Contains(t, volumeNames(getStatefulSet(t, r, stale.Name)), "cred-platform-conn-deleted")

	client.ClearActions()
	current := BuildGatewayStatefulSet("my-agent", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NoError(t, r.applyStatefulSet(ctx, current.DeepCopy(), true))
	assert.Equal(t, 1, countActions(client.Actions(), "update", "statefulsets"))
	healed := getStatefulSet(t, r, current.Name)
	assert.NotContains(t, volumeNames(healed), "cred-platform-conn-deleted")
	assert.Equal(t, templateHash(current.Spec.Template, current.Spec.UpdateStrategy), healed.Annotations[annStatefulSetTemplate])
}

func volumeNames(ss *appsv1.StatefulSet) []string {
	names := make([]string, 0, len(ss.Spec.Template.Spec.Volumes))
	for _, v := range ss.Spec.Template.Spec.Volumes {
		names = append(names, v.Name)
	}
	return names
}

// TEST_SCENARIO: a gateway's ControllerRevisions are never read: the controller re-renders the desired state and no path rolls one back, and the StatefulSet controller never prunes the revision a rollout is using, so a new gateway keeps none of them.
func TestANewGatewayStatefulSetKeepsNoRevisionHistory(t *testing.T) {
	ctx := context.Background()
	r, client := setupReconciler(t, agentCR())
	desired := BuildGatewayStatefulSet("my-agent", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), true))

	created, err := client.AppsV1().StatefulSets("test-agents").Get(ctx, desired.Name, metav1.GetOptions{})
	require.NoError(t, err)
	require.NotNil(t, created.Spec.RevisionHistoryLimit)
	assert.Zero(t, *created.Spec.RevisionHistoryLimit)
}

// TEST_SCENARIO: an existing gateway keeps the revisions it already holds until something writes its StatefulSet, so a sleeping one takes the limit on its own, at zero replicas: one write that changes neither the template, the replica count nor the template hash, shared with the owner-reference adoption so the webhook is asked once. A second reconcile then writes nothing.
func TestASleepingGatewayTakesTheRevisionHistoryLimitInOneWrite(t *testing.T) {
	ctx := context.Background()
	r, client := setupReconciler(t, agentCR())
	sets := client.AppsV1().StatefulSets("test-agents")
	desired := BuildGatewayStatefulSet("my-agent", testOwner, true, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), false))

	existing, err := sets.Get(ctx, desired.Name, metav1.GetOptions{})
	require.NoError(t, err)
	ten := int32(10)
	existing.Spec.RevisionHistoryLimit = &ten
	existing.OwnerReferences = nil
	existing, err = sets.Update(ctx, existing, metav1.UpdateOptions{})
	require.NoError(t, err)
	template, annotation := existing.Spec.Template.DeepCopy(), existing.Annotations[annStatefulSetTemplate]
	r.anchors = true

	client.ClearActions()
	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), false))
	adopted, err := sets.Get(ctx, desired.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, 1, countActions(client.Actions(), "update", "statefulsets"), "the limit and the owner are one write")
	require.NotNil(t, adopted.Spec.RevisionHistoryLimit)
	assert.Zero(t, *adopted.Spec.RevisionHistoryLimit)
	assert.Equal(t, template, &adopted.Spec.Template)
	assert.Equal(t, int32(0), *adopted.Spec.Replicas)
	assert.Equal(t, annotation, adopted.Annotations[annStatefulSetTemplate])
	require.Len(t, adopted.OwnerReferences, 1)

	client.ClearActions()
	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), false))
	assert.Zero(t, countActions(client.Actions(), "update", "statefulsets"), "the adopted limit needs no second write")
}

// TEST_SCENARIO: a spec write raises an awake gateway's generation ahead of its observed one, which readiness reads as a gateway not current, so an awake gateway is not written for the limit: it takes it when it next sleeps.
func TestAnAwakeGatewayIsNotWrittenForTheRevisionHistoryLimit(t *testing.T) {
	ctx := context.Background()
	r, client := setupReconciler(t, agentCR())
	sets := client.AppsV1().StatefulSets("test-agents")
	desired := BuildGatewayStatefulSet("my-agent", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), true))

	existing, err := sets.Get(ctx, desired.Name, metav1.GetOptions{})
	require.NoError(t, err)
	ten := int32(10)
	existing.Spec.RevisionHistoryLimit = &ten
	_, err = sets.Update(ctx, existing, metav1.UpdateOptions{})
	require.NoError(t, err)

	client.ClearActions()
	require.NoError(t, r.applyStatefulSet(ctx, desired.DeepCopy(), true))
	assert.Zero(t, countActions(client.Actions(), "update", "statefulsets"))
	awake := getStatefulSet(t, r, desired.Name)
	assert.Equal(t, int32(10), *awake.Spec.RevisionHistoryLimit)
}

// TEST_SCENARIO: the pods of every gateway the controller renders now dial the release's one ext-authz Service, and say so in a label, so a sweep can tell them from pods that may still dial an Agent's own ext-authz Service. The label is on the pods only: a StatefulSet's selector cannot change, and an owner gateway's Deployment must keep finding its old pods while it rolls.
func TestGatewayPodsCarryTheSharedExtAuthzLabel(t *testing.T) {
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	assert.Equal(t, "shared", ss.Spec.Template.Labels[labelExtAuthzShared])
	assert.NotContains(t, ss.Spec.Selector.MatchLabels, labelExtAuthzShared)

	dep := buildOwnerGatewayDeployment("owner-a", testConfig, nil, 1)
	assert.Equal(t, "shared", dep.Spec.Template.Labels[labelExtAuthzShared])
	assert.NotContains(t, dep.Spec.Selector.MatchLabels, labelExtAuthzShared)
	assert.NotContains(t, dep.Labels, labelExtAuthzShared)
}
