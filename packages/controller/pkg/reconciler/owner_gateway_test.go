package reconciler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path"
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
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"
	"sigs.k8s.io/yaml"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_OVERVIEW: with virtualization.gateway.perOwner on, an owner's vm Agents share one gateway pod beside the owner's runner, each on a slot of ports recorded on its own gateway Service. The pod and every object it is made of are named after the owner, never after an agent, and go away when the owner's last vm Agent does.

// TEST_SCENARIO: the slot is read back from the agent's own Service, so a reconcile after a controller restart gives every agent the slot it had; a new agent gets the lowest slot nobody holds, which is the gap a deleted agent left; and a Service that still selects the owner gateway holds the slot its ports map even when its annotation is missing, which an older controller could leave behind.
func TestOwnerGatewaySlot_StableAndLowestFree(t *testing.T) {
	svc := func(agent string, slot int) corev1.Service {
		return corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: GatewayName(agent), Annotations: map[string]string{annOwnerGatewaySlot: strconv.Itoa(slot)}}}
	}
	services := []corev1.Service{svc("a", 0), svc("c", 2)}
	slot, ok := allocateOwnerGatewaySlot("c", testOwner, services)
	require.True(t, ok)
	assert.Equal(t, 2, slot)
	slot, _ = allocateOwnerGatewaySlot("new", testOwner, services)
	assert.Equal(t, 1, slot)
	assert.Equal(t, 20002, ownerGatewayProxyPort(1))
	assert.Equal(t, 20003, ownerGatewayResolverPort(1))

	unrecorded := corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName("b")},
		Spec: corev1.ServiceSpec{
			Selector: map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: testOwner},
			Ports:    []corev1.ServicePort{{Name: "proxy", Port: 10000, TargetPort: intstr.FromInt(ownerGatewayProxyPort(1))}},
		},
	}
	slot, _ = allocateOwnerGatewaySlot("new", testOwner, []corev1.Service{unrecorded})
	assert.Equal(t, 0, slot, "the port an unrecorded Service maps is held")
	slot, _ = allocateOwnerGatewaySlot("b", testOwner, []corev1.Service{unrecorded})
	assert.Equal(t, 1, slot, "and is the slot that Service comes back on")
}

// TEST_SCENARIO: an agent is gone from the store while its delete cleanup has not run yet, so its machine still runs and its gateway Service still maps slot 0 onto the owner gateway. A new agent of the same owner must not be given slot 0, or the deleted agent's machine lands on the new agent's listener.
func TestOwnerGatewaySlot_NotReusedWhileTheDeletedAgentsServiceMapsIt(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	old := getService(t, r, GatewayName("my-agent"))
	require.Equal(t, "0", old.Annotations[annOwnerGatewaySlot])
	require.Equal(t, ownerGatewayProxyPort(0), old.Spec.Ports[0].TargetPort.IntValue())

	deleteAgent(t, r, "my-agent")
	ownerSecondAgent(t, r, "agent-new", "10.96.42.43", false)
	updateService(t, r, GatewayName("agent-new"), func(svc *corev1.Service) { svc.Annotations = map[string]string{} })

	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	svc := getService(t, r, GatewayName("agent-new"))
	old = getService(t, r, GatewayName("my-agent"))
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.NotEqual(t, old.Annotations[annOwnerGatewaySlot], svc.Annotations[annOwnerGatewaySlot], "the new agent took the slot the deleted agent's live Service still maps")
	assert.True(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(1)), "the new agent's listener is on the slot it was given")
	assert.False(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(0)), "the new agent's listener is not on the deleted agent's port")
	assert.False(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "my-agent", ownerGatewayProxyPort(0)), "the deleted agent's listener is gone from the LDS")
}

// TEST_SCENARIO: a move back interrupted under an older controller left the Service selecting the owner gateway with no slot annotation. Its target ports still map slot 0, so a new agent of the owner must not be given slot 0.
func TestOwnerGatewaySlot_InterruptedMoveBackStillHoldsItsPort(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	updateService(t, r, GatewayName("my-agent"), func(s *corev1.Service) { s.Annotations = map[string]string{} })

	deleteAgent(t, r, "my-agent")
	ownerSecondAgent(t, r, "agent-new", "10.96.42.43", false)
	updateService(t, r, GatewayName("agent-new"), func(svc *corev1.Service) { svc.Annotations = map[string]string{} })

	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	svc := getService(t, r, GatewayName("agent-new"))
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.Equal(t, "1", svc.Annotations[annOwnerGatewaySlot], "the Service still mapping slot 0 holds it without an annotation")
	assert.True(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(1)))
	assert.False(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(0)), "the new agent's listener is not on the port the interrupted Service maps")
}

func containsListenerOn(t *testing.T, lds, agent string, port int) bool {
	t.Helper()
	var doc struct {
		Resources []struct {
			Name    string `json:"name"`
			Address struct {
				SocketAddress struct {
					PortValue int `json:"port_value"`
				} `json:"socket_address"`
			} `json:"address"`
		} `json:"resources"`
	}
	require.NoError(t, yaml.Unmarshal([]byte(lds), &doc), "the LDS must parse")
	require.NotEmpty(t, doc.Resources, "the LDS must name its listeners")
	for _, l := range doc.Resources {
		if l.Name == "agent_egress_"+agent && l.Address.SocketAddress.PortValue == port {
			return true
		}
	}
	return false
}

// TEST_SCENARIO: with the flag off, a vm Agent's reconcile renders no owner gateway object at all, so an install that never switches keeps exactly what it ran before.
func TestOwnerGateway_FlagOffRendersNothing(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(context.Background(), agent))
	deps, err := r.client.AppsV1().Deployments("test-agents").List(context.Background(), metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent})
	require.NoError(t, err)
	assert.Empty(t, deps.Items)
}

// TEST_SCENARIO: the kubelet's readiness probe of an owner gateway in the ambient mesh arrives from the fixed link-local source istio-cni rewrites a host probe to, so the ingress policy admits each configured source on the health port alone — the agent listeners stay on the runner's range, and no other range reaches the pod.
func TestOwnerGatewayIngressAdmitsTheMeshProbeOnTheHealthPortAlone(t *testing.T) {
	cfg := *testConfig
	cfg.IstioHostProbeSNAT = []string{"169.254.7.127/32", "fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128"}
	np := buildOwnerGatewayPolicy(testOwner, &cfg, nil)

	tcp := corev1.ProtocolTCP
	health := intstr.FromInt(cfg.EnvoyPort)
	require.Len(t, np.Spec.Ingress, 3)
	assert.Contains(t, np.Spec.Ingress, networkingv1.NetworkPolicyIngressRule{
		From: []networkingv1.NetworkPolicyPeer{
			{IPBlock: &networkingv1.IPBlock{CIDR: "169.254.7.127/32"}},
			{IPBlock: &networkingv1.IPBlock{CIDR: "fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128"}},
		},
		Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &health}},
	})

	var blocks []string
	for _, rule := range np.Spec.Ingress {
		for _, peer := range rule.From {
			if peer.IPBlock == nil {
				continue
			}
			blocks = append(blocks, peer.IPBlock.CIDR)
			assert.Equal(t, []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &health}}, rule.Ports, "a probe source reaches the health port and no agent listener")
		}
	}
	assert.ElementsMatch(t, []string{"169.254.7.127/32", "fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128"}, blocks, "no other range is admitted")
}

// TEST_SCENARIO: a policy rule with no peers admits every source, so an install that names no probe source gets no probe rule rather than a health port open to anyone.
func TestOwnerGatewayIngressWithoutProbeSourcesAdmitsNoOneElse(t *testing.T) {
	cfg := *testConfig
	cfg.IstioHostProbeSNAT = nil
	np := buildOwnerGatewayPolicy(testOwner, &cfg, nil)
	require.Len(t, np.Spec.Ingress, 2)
	for _, rule := range np.Spec.Ingress {
		assert.NotEmpty(t, rule.From, "every rule names who it admits")
	}
}

// TEST_SCENARIO: with the flag on, an owner gets exactly one owner gateway with one Secret holding its files and its credentials, ServiceAccount and policies, and the agent's gateway Service records its slot, while the agent still routes to its own gateway pod. The agent's harness policy admits the owner gateway's principal, only with the guard's header.
func TestOwnerGateway_FlagOnRendersOneOwnerGateway(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	require.NoError(t, r.Reconcile(context.Background(), agent))
	client := r.client.(*fake.Clientset)
	client.ClearActions()
	require.NoError(t, r.Reconcile(context.Background(), agent))
	for _, action := range client.Actions() {
		assert.False(t, action.Matches("create", "serviceaccounts"), "a create was sent for an existing ServiceAccount")
	}
	ctx, ns := context.Background(), "test-agents"
	name := ownerGatewayName("platform", testOwner)

	deps, err := r.client.AppsV1().Deployments(ns).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent})
	require.NoError(t, err)
	require.Len(t, deps.Items, 1)
	dep := deps.Items[0]
	assert.Equal(t, name, dep.Name)
	assert.Equal(t, int32(0), dep.Spec.Strategy.RollingUpdate.MaxUnavailable.IntVal)
	assert.Equal(t, int32(1), dep.Spec.Strategy.RollingUpdate.MaxSurge.IntVal)
	assert.Equal(t, name, dep.Spec.Template.Spec.ServiceAccountName)
	probe := dep.Spec.Template.Spec.Containers[0].ReadinessProbe
	require.NotNil(t, probe, "the surge holds only if the new pod turns ready once Envoy has loaded the agents' files")
	assert.Equal(t, r.config.EnvoyPort, probe.HTTPGet.Port.IntValue())

	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.Contains(t, string(files.Data[ownerGatewayLDSKey]), "agent_egress_my-agent")
	assert.Contains(t, string(files.Data[machineDNSCorefileKey]), ".:20001 {")
	assert.Contains(t, string(files.Data[ownerGatewayBootstrap]), "owner_gateway_health")
	_, err = r.client.CoreV1().ServiceAccounts(ns).Get(ctx, name, metav1.GetOptions{})
	assert.NoError(t, err)
	_, err = r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, name+"-gateway-policy", metav1.GetOptions{})
	assert.NoError(t, err)
	svc := getService(t, r, GatewayName("my-agent"))
	assert.Equal(t, "0", svc.Annotations[annOwnerGatewaySlot])
	assert.Equal(t, "my-agent", svc.Spec.Selector[LabelPair], "the agent still routes to its own gateway pod")

	policy, err := r.dynamic.Resource(AuthzPolicyGVR).Namespace("default").Get(ctx, "my-agent-harness-allow", metav1.GetOptions{})
	require.NoError(t, err)
	rules := policy.Object["spec"].(map[string]interface{})["rules"].([]interface{})
	require.Len(t, rules, 2)
	assert.Contains(t, rules[1], "when")
}

// TEST_SCENARIO: the owner gateway lives exactly as long as the owner has a vm Agent: the orphan sweep that finds none left removes it with all its objects.
func TestOwnerGateway_SweptWithTheOwnersLastVMAgent(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	require.NoError(t, r.Reconcile(context.Background(), agent))
	ctx, ns := context.Background(), "test-agents"
	name := ownerGatewayName("platform", testOwner)
	_, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)

	deleteAgent(t, r, "my-agent")
	r.ReconcileOrphanMachines(ctx)

	_, err = r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	assert.Error(t, err)
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, ownerGatewayFilesName("platform", testOwner), metav1.GetOptions{})
	assert.Error(t, err)
	_, err = r.client.CoreV1().ServiceAccounts(ns).Get(ctx, name, metav1.GetOptions{})
	assert.Error(t, err)
}

// TEST_SCENARIO: the cut-over keeps the Service's ClusterIP, which the machine's allowlist and resolver name, and changes only where it points: the owner gateway pod, with every port the Service declares mapped onto the agent's own slot and no other port declared.
func TestOwnerGateway_RetargetMapsOnlyTheAgentsSlot(t *testing.T) {
	svc := BuildGatewayService("agent-a", testConfig, metav1.OwnerReference{})
	svc.Spec.ClusterIP = "10.43.0.7"
	moved := retargetedGatewayService(svc, testOwner, 3)
	assert.Equal(t, "10.43.0.7", moved.Spec.ClusterIP)
	assert.Equal(t, map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: testOwner}, moved.Spec.Selector)
	require.Len(t, moved.Spec.Ports, len(svc.Spec.Ports))
	for _, p := range moved.Spec.Ports {
		want := ownerGatewayProxyPort(3)
		if p.Name == "dns" || p.Name == "dns-tcp" {
			want = ownerGatewayResolverPort(3)
		}
		assert.Equal(t, want, p.TargetPort.IntValue(), p.Name)
	}
}

func ownerGatewayPod(ip string) *corev1.Pod {
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "owner-gw-1", Namespace: "test-agents", Labels: map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: testOwner}},
		Status:     corev1.PodStatus{PodIP: ip, Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}},
	}
}

// TEST_SCENARIO: an agent moves to its owner gateway only once that pod answers its listener's health path with the revision rendered for it. A stale answer leaves it on its own gateway; the right answer moves it, every later reconcile keeps it moved, and its gateway readiness is then the probe through its own Service: true while current, false with the stale reason when not.
func TestOwnerGateway_CutOverWaitsForTheCurrentListener(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	answer := "stale"
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		asked = append(asked, req.Host)
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(srv.Close)
	r.ownerProbeClient = &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}}}
	ctx, ns := context.Background(), "test-agents"
	_, err := r.client.CoreV1().Pods(ns).Create(ctx, ownerGatewayPod("10.42.0.9"), metav1.CreateOptions{})
	require.NoError(t, err)

	require.NoError(t, r.Reconcile(ctx, agent))
	svc := getService(t, r, GatewayName("my-agent"))
	assert.Empty(t, svc.Annotations[annOwnerGatewayServed], "a stale listener must not take the agent's traffic")
	assert.Contains(t, asked, "10.42.0.9:20000")

	rev, _ := r.ownerGatewayRevisions.Load("my-agent")
	answer = rev.(string)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.Reconcile(ctx, agent))
	svc = getService(t, r, GatewayName("my-agent"))
	assert.Equal(t, "true", svc.Annotations[annOwnerGatewayServed])
	assert.Equal(t, ownerGatewayComponent, svc.Spec.Selector["app.kubernetes.io/component"], "a later reconcile keeps the agent moved")
	assert.Equal(t, 20000, svc.Spec.Ports[0].TargetPort.IntValue())

	var rechecks []time.Duration
	r.requeue = func(name string, after time.Duration) {
		if name == "my-agent" {
			rechecks = append(rechecks, after)
		}
	}
	ready, _, _ := r.gatewayReadiness(ctx, agent)
	assert.True(t, ready)
	assert.Contains(t, asked, svc.Spec.ClusterIP+":10000", "after the move readiness is probed through the agent's own Service")
	assert.Equal(t, []time.Duration{ownerListenerHealthRecheck}, rechecks, "a listener that answers is probed again on its own timer, not on the drift pass")
	answer = "older"
	ready, reason, _ := r.gatewayReadiness(ctx, agent)
	assert.False(t, ready)
	assert.Equal(t, apiv1.ReasonOwnerGatewayListenerStale, reason)
}

func servedVMReconciler(t *testing.T) (*AgentReconciler, *fakeNode, *apiv1.Agent) {
	t.Helper()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	serveOwnerGateway(t, r)
	for range 3 {
		require.NoError(t, r.Reconcile(context.Background(), agent))
	}
	svc := getService(t, r, GatewayName("my-agent"))
	require.Equal(t, "true", svc.Annotations[annOwnerGatewayServed])
	return r, node, agent
}

func serveOwnerGateway(t *testing.T, r *AgentReconciler) {
	t.Helper()
	r.config.VM.Gateway.PerOwner = true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		rev, _ := r.ownerGatewayRevisions.Load("my-agent")
		s, _ := rev.(string)
		_, _ = w.Write([]byte(s))
	}))
	t.Cleanup(srv.Close)
	r.ownerProbeClient = &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}}}
	_, err := r.client.CoreV1().Pods("test-agents").Create(context.Background(), ownerGatewayPod("10.42.0.9"), metav1.CreateOptions{})
	require.NoError(t, err)
	_, err = r.client.CoreV1().Secrets("test-agents").Create(context.Background(), &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: ownerGatewayName("platform", testOwner) + ownerGatewayLeafSuffix, Namespace: "test-agents"},
		Data:       map[string][]byte{"ca.crt": []byte("MITM-CA")},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
}

// TEST_SCENARIO: the owner gateway mounts one Secret for all of the owner's agents, and the kubelet refreshes that mount only when it syncs the pod, as it does an agent's own gateway's. So its pod carries the Secret's content hash, and a new hash syncs it at once and asks one of its agents to come back for the second sync, which a kubelet whose copy of the Secret was still old needs. A pod that is going away is left alone.
func TestOwnerGateway_ACredentialChangeSyncsItsPodTwice(t *testing.T) {
	r, _, _ := servedVMReconciler(t)
	ctx, ns := context.Background(), "test-agents"
	requeued := &requeueLog{}
	r.WithRequeue(t.Context(), requeued.add)
	ownerPod := func() *corev1.Pod {
		pod, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
		require.NoError(t, err)
		return pod
	}

	creds := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.Equal(t, creds.Annotations[annOwnerCredentialsHash], ownerPod().Annotations[annGatewayCredentialsRev], "the owner gateway pod carries the hash of the Secret it mounts")

	now := time.Date(2026, 10, 19, 18, 4, 12, 0, time.UTC)
	r.refreshOwnerGatewayCredentials(ctx, testOwner, "rotated", []string{"my-agent"}, now)
	assert.Equal(t, "rotated", ownerPod().Annotations[annGatewayCredentialsRev])
	assert.Equal(t, []time.Duration{gatewayCredentialsResyncWait}, requeued.all(), "one of its agents comes back for the second sync")

	r.refreshOwnerGatewayCredentials(ctx, testOwner, "rotated", []string{"my-agent"}, now.Add(gatewayCredentialsResyncWait))
	assert.Equal(t, "rotated", ownerPod().Annotations[annGatewayCredentialsResync])

	pod := ownerPod()
	deleting := metav1.NewTime(now)
	pod.DeletionTimestamp = &deleting
	_, err := r.client.CoreV1().Pods(ns).Update(ctx, pod, metav1.UpdateOptions{})
	require.NoError(t, err)
	r.refreshOwnerGatewayCredentials(ctx, testOwner, "next", []string{"my-agent"}, now.Add(time.Minute))
	assert.Equal(t, "rotated", ownerPod().Annotations[annGatewayCredentialsRev], "a pod going away is not synced")
}

// TEST_SCENARIO: an owner gateway pod that starts as an agent joins can mount the Secret before that agent's files are in it, so a pod with no revision yet is not taken to have mounted the current one: while it starts it is left alone and asked about again soon, since a sync asked for during its container start was lost; once ready it is synced twice like a changed revision.
func TestOwnerGateway_AStartingPodIsSyncedOnceReady(t *testing.T) {
	r, _, _ := servedVMReconciler(t)
	ctx, ns := context.Background(), "test-agents"
	pod, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
	require.NoError(t, err)
	delete(pod.Annotations, annGatewayCredentialsRev)
	delete(pod.Annotations, annGatewayCredentialsResync)
	pod.Status.Conditions = nil
	_, err = r.client.CoreV1().Pods(ns).Update(ctx, pod, metav1.UpdateOptions{})
	require.NoError(t, err)
	requeued := &requeueLog{}
	r.WithRequeue(t.Context(), requeued.add)
	ownerPod := func() *corev1.Pod {
		pod, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
		require.NoError(t, err)
		return pod
	}
	now := time.Date(2026, 12, 9, 11, 15, 0, 0, time.UTC)

	r.refreshOwnerGatewayCredentials(ctx, testOwner, "joined", []string{"my-agent"}, now)
	assert.Empty(t, ownerPod().Annotations[annGatewayCredentialsRev], "a pod still starting is not synced")
	assert.Equal(t, []time.Duration{ownerGatewayPodStartRecheck}, requeued.all(), "an agent comes back once it may have started")

	started := ownerPod()
	started.Status.Conditions = []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}
	_, err = r.client.CoreV1().Pods(ns).Update(ctx, started, metav1.UpdateOptions{})
	require.NoError(t, err)
	r.refreshOwnerGatewayCredentials(ctx, testOwner, "joined", []string{"my-agent"}, now.Add(time.Second))
	assert.Equal(t, "joined", ownerPod().Annotations[annGatewayCredentialsRev])
	assert.NotEqual(t, "joined", ownerPod().Annotations[annGatewayCredentialsResync], "the second sync is still due: the pod may have mounted an older Secret")
}

// TEST_SCENARIO: the failure of the vm lane was two volumes. Envoy read the file naming a new signing credential while the Secret that holds it had not been projected yet, built the provider, and the provider never read its file again; the listener was accepted, so the health path answered the current revision and nothing the controller reads said the agent was unsigned. The owner gateway's files and the connections' credentials are therefore one Secret mounted as one volume, which the kubelet flips once: a listener that names a credential and the credential itself become visible together, and no provider is built in the gap.
func TestOwnerGateway_ItsFilesAndItsCredentialsAreOneVolume(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	ctx, ns := context.Background(), "test-agents"
	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.Reconcile(ctx, agent))
	name := ownerGatewayName("platform", testOwner)

	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	var sources []corev1.VolumeSource
	for _, volume := range dep.Spec.Template.Spec.Volumes {
		if volume.ConfigMap != nil {
			t.Fatalf("volume %s is a ConfigMap, so its keys reach the pod on a projection of their own", volume.Name)
		}
		if volume.Secret != nil {
			sources = append(sources, volume.VolumeSource)
		}
	}
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.Contains(t, string(files.Data[ownerGatewayLDSKey]), "tls_inspect_internal_my-agent", "the listener file lives in the Secret")

	// TEST_SCENARIO: every file the render names is a key of that one Secret, so the pod that reads a listener has its credential beside it.
	rendered, err := renderOwnerGateway([]ownerGatewayAgent{{Name: "my-agent", ProxyPort: 20000, Chains: chainsFromSecrets([]corev1.Secret{signingSecret("platform-conn-cos", "conn-cos", "s3.example.cloud")}, nil)}}, r.config, nil)
	require.NoError(t, err)
	credential := credentialFileOf(t, rendered.LDS)
	require.NotEmpty(t, credential)
	assert.Equal(t, envoyBootstrapMount, path.Dir(credential), "the credential is a file of the one directory the pod mounts")
	names := make([]string, 0, len(sources))
	for _, source := range sources {
		names = append(names, source.Secret.SecretName)
	}
	assert.Contains(t, names, ownerGatewayFilesName("platform", testOwner), "and of a volume the pod mounts")
}

// TEST_SCENARIO: an offer re-offers what the pod refused without replacing what it took: the files carry a new version, and every listener and cluster in them is byte-identical, so Envoy deduplicates them and no stream is drained for a repair.
func TestOwnerGateway_AnOfferMovesOnlyTheVersion(t *testing.T) {
	cfg := telemetryTestCfg()
	agents := []ownerGatewayAgent{
		{Name: "agent-signed", ProxyPort: 20000, Chains: chainsFromSecrets([]corev1.Secret{signingSecret("platform-conn-cos", "conn-cos", "s3.example.cloud")}, nil)},
		{Name: "agent-injected", ProxyPort: 20002, Chains: ownerTestAgents()[0].Chains},
	}
	plain, err := renderOwnerGateway(agents, cfg, nil)
	require.NoError(t, err)
	offered, err := renderOwnerGateway(agents, cfg, &ownerGatewayRepairPlan{version: ownerGatewayTemplateRev + "-repair-1"})
	require.NoError(t, err)

	assert.Equal(t, ownerGatewayTemplateRev+"-repair-1", ownerGatewayLDSVersion(t, offered.LDS), "the files move, so the pod reads them again")
	assert.Equal(t, plain.Revisions, offered.Revisions, "the revision a health path answers is what was rendered, not how often it was sent")
	assert.Equal(t, resourcesOf(t, plain.LDS), resourcesOf(t, offered.LDS), "every listener is the one Envoy already has")
	assert.Equal(t, resourcesOf(t, plain.CDS), resourcesOf(t, offered.CDS))
	assert.Equal(t, plain.Bootstrap, offered.Bootstrap)
}

// UNIT_BOUNDARY_DESCRIPTION: the path a listener names for the credential its chain signs with, from the rendered listener file.
func credentialFileOf(t *testing.T, lds string) string {
	t.Helper()
	for _, listener := range resourcesOf(t, lds) {
		var file string
		var walk func(v any)
		walk = func(v any) {
			switch v := v.(type) {
			case map[string]any:
				if source, ok := v["credentials_data_source"].(map[string]any); ok && file == "" {
					file, _ = source["filename"].(string)
				}
				for _, nested := range v {
					walk(nested)
				}
			case []any:
				for _, nested := range v {
					walk(nested)
				}
			}
		}
		walk(listener)
		if file != "" {
			return file
		}
	}
	return ""
}

func ownerGatewayLDSVersion(t *testing.T, lds string) string {
	t.Helper()
	var parsed struct {
		Version string `json:"version_info"`
	}
	require.NoError(t, yaml.Unmarshal([]byte(lds), &parsed))
	return parsed.Version
}

// TEST_SCENARIO: the repair state is the two numbers the Secret carries, so an agent whose credential key set has not moved and whose listener was rebuilt for its last arrival owes nothing, however often the owner is reconciled.
func TestOwnerGatewayRepairPlan_ASettledOwnerOwesNothing(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	held := map[string][]string{"my-agent": {cos}}

	first := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	require.True(t, first.arrivals, "the first render that names a key is that agent's first arrival")
	assert.Equal(t, 1, first.arrivedOf("my-agent"))
	assert.Zero(t, first.generation("my-agent"), "and nothing rebuilds for it yet")

	first.adopt(r.ownerGatewayOffersFor(testOwner))
	settled := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	assert.Equal(t, 1, settled.arrivedOf("my-agent"), "the epoch it arrived at stays")
	assert.False(t, settled.arrivals, "and the same key set is no second arrival")
}

// TEST_SCENARIO: an arrival is the agent's own credential key set moving, so a removal is one: the render projects a chain that no longer names the key, and that chain's provider has to be built again to forget it. The rebuild is one write and then the owner is settled.
func TestOwnerGatewayRepairPlan_ARemovalIsAnArrivalToo(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	both := map[string][]string{"my-agent": {cos, "platform-conn-two.aws-credentials"}}
	one := map[string][]string{"my-agent": {cos}}

	start := r.ownerGatewayRepairPlan(testOwner, both, nil, time.Now())
	start.adopt(set)
	removed := r.ownerGatewayRepairPlan(testOwner, one, nil, time.Now())
	assert.True(t, removed.arrivals, "the key that left moves the agent's own set")
	assert.Equal(t, 2, removed.arrivedOf("my-agent"))
}

// TEST_SCENARIO: a key a sibling already published is still an arrival for the agent just granted it. The pod may deliver the sibling's write and this one in a single flip, so the agent's listener is built naming a pathname that appears in that same flip, which is the failure being repaired.
func TestOwnerGatewayRepairPlan_ASharedKeyIsAnArrivalForTheAgentGrantedIt(t *testing.T) {
	shared := "platform-conn-shared.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	onlyB := map[string][]string{"my-agent": {}, "agent-b": {shared}}

	published := r.ownerGatewayRepairPlan(testOwner, onlyB, nil, time.Now())
	published.adopt(set)
	both := map[string][]string{"my-agent": {shared}, "agent-b": {shared}}
	joined := r.ownerGatewayRepairPlan(testOwner, both, nil, time.Now())
	assert.Equal(t, 2, joined.arrivedOf("my-agent"), "the key is new to this agent even though the Secret already carried it")
	assert.Zero(t, joined.generation("my-agent"))
	assert.Equal(t, published.arrivedOf("agent-b"), joined.arrivedOf("agent-b"), "and it is nothing to the agent that already named it")
}

// TEST_SCENARIO: a repair never shares a write with an arrival. The write that publishes a key is the flip whose gap builds the broken provider, so a member that arrived in this plan keeps its debt even when it already answered the revision it is being given.
func TestOwnerGatewayRepairPlan_AnArrivalIsNeverRepairedInItsOwnWrite(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	held := map[string][]string{"my-agent": {cos}}

	start := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	start.adopt(set)
	// TEST_SCENARIO: the agent answered the revision this render will carry, which is the strongest possible evidence, and it still does not repair: this is the arrival's own write.
	r.ownerGatewayRevisions.Store("my-agent", "rev-arrival")
	r.ownerGatewayEpochs.Store("my-agent", 1)
	r.ownerGatewayAnswered.Store("my-agent", "rev-arrival")
	held["my-agent"] = []string{cos, "platform-conn-new.aws-credentials"}
	// TEST_SCENARIO: the fresh receipt for this very revision, and the arrival still wins: a repair never shares the write that publishes the key.
	arriving := r.ownerGatewayRepairPlan(testOwner, held, map[string]string{"my-agent": "rev-arrival"}, time.Now())
	require.Equal(t, 2, arriving.arrivedOf("my-agent"))
	assert.Zero(t, arriving.generation("my-agent"), "the arrival's own write carries no rebuild")
}

// TEST_SCENARIO: an answer kept from before the arrival cannot authorise the repair, even when the rendering has returned to the same content hash. Revoking the key and granting it again produces the same resources, but a later epoch, so the health revision differs and the old answer no longer matches it.
func TestOwnerGatewayRepairPlan_ARegrantIsNotRepairedOnTheOldAnswer(t *testing.T) {
	cos, other := "platform-conn-cos.aws-credentials", "platform-conn-other.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	settled := map[string][]string{"my-agent": {cos, other}}

	start := r.ownerGatewayRepairPlan(testOwner, settled, nil, time.Now())
	start.adopt(set)
	r.ownerGatewayRevisions.Store("my-agent", "rev-1")
	r.ownerGatewayEpochs.Store("my-agent", 1)
	r.ownerGatewayAnswered.Store("my-agent", "rev-1")
	repaired := r.ownerGatewayRepairPlan(testOwner, settled, map[string]string{"my-agent": "rev-1"}, time.Now())
	require.Equal(t, 1, repaired.generation("my-agent"), "the agent repaired for its arrival")

	// TEST_SCENARIO: revoke one key, keeping the other, and grant it back: the resources this agent reads are the ones it had before.
	revoked := map[string][]string{"my-agent": {other}}
	revoking := r.ownerGatewayRepairPlan(testOwner, revoked, nil, time.Now())
	require.Equal(t, 2, revoking.arrivedOf("my-agent"))
	revoking.adopt(set)
	regranting := r.ownerGatewayRepairPlan(testOwner, settled, nil, time.Now())
	require.Equal(t, 3, regranting.arrivedOf("my-agent"), "the regrant is an arrival again")

	// TEST_SCENARIO: and the answer from before the revocation is still recorded against a revision whose epoch is the old one, so the render after the regrant does not spend it.
	// TEST_SCENARIO: and a receipt for that same revision, taken fresh this plan, is still old: the stored epoch is the pre-revocation one.
	after := r.ownerGatewayRepairPlan(testOwner, settled, map[string]string{"my-agent": "rev-1"}, time.Now())
	assert.Equal(t, 3, after.arrivedOf("my-agent"), "the regrant opened a new epoch")
	assert.Zero(t, after.generation("my-agent"), "which the pre-revocation answer cannot repair")
}

// TEST_SCENARIO: a repair waits for exactly one owner gateway pod. A rollout leaves the new pod with the previous publication already mounted, and it would take the arrival and its repair in one flip, so no receipt is taken while two pods exist and the debt is kept. The same probe against the sole pod does record the answer, which is what shows the second pod is the whole reason it did not.
func TestOwnerGatewayRepairPlan_ARepairWaitsOutTheRollout(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = "test-agents"
	_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	granted := grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	members := map[string]ownerGatewayMember{"my-agent": {agent: granted, slot: 0, secrets: []corev1.Secret{s}}}
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	require.Contains(t, files.Data, "platform-conn-cos.aws-credentials", "the credential reached the applied Secret")

	// TEST_SCENARIO: one pod, and this plan takes the answer: that receipt is the evidence a repair needs.
	receipts := r.probeOwnerGatewayForRepair(ctx, testOwner, members, []string{"my-agent"})
	require.Equal(t, map[string]string{"my-agent": r.ownerGatewayRevisionOf("my-agent")}, receipts, "the sole pod answering its own revision is the receipt")
	held := map[string][]string{"my-agent": memberCredentialKeys(members["my-agent"], testOwner)}
	plan := r.ownerGatewayRepairPlan(testOwner, held, receipts, time.Now())
	assert.False(t, plan.arrivals, "the arrival was published by the render above, so this plan takes none")
	assert.Equal(t, plan.arrivedOf("my-agent"), plan.generation("my-agent"), "and the receipt this plan took settles the debt it left")

	// TEST_SCENARIO: a second, not terminating pod is the surge, and the same probe now takes nothing at all.
	surging := ownerGatewayPod("10.42.0.10")
	surging.Name = "owner-gw-2"
	_, err = r.client.CoreV1().Pods("test-agents").Create(ctx, surging, metav1.CreateOptions{})
	require.NoError(t, err)
	assert.Empty(t, r.probeOwnerGatewayForRepair(ctx, testOwner, members, []string{"my-agent"}), "two pods, so no receipt is taken")
}

// TEST_SCENARIO: an arrival whose own write failed was never published, so the revision the pod answers belongs to the write before it and cannot be the receipt for the arrival. The debt stays until the arrival is published and answered.
func TestOwnerGatewayRepairPlan_AnUnpublishedArrivalIsNotRepaired(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	held := map[string][]string{"my-agent": {cos}}

	start := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	start.adopt(set)
	r.ownerGatewayRevisions.Store("my-agent", "rev-1")
	r.ownerGatewayEpochs.Store("my-agent", 1)
	r.ownerGatewayAnswered.Store("my-agent", "rev-1")
	r.ownerGatewayRepairPlan(testOwner, held, map[string]string{"my-agent": "rev-1"}, time.Now()).adopt(set)

	// TEST_SCENARIO: the arrival's write fails, so nothing is adopted; the stored revision and its epoch are still the ones from before the arrival.
	held["my-agent"] = []string{cos, "platform-conn-new.aws-credentials"}
	failed := r.ownerGatewayRepairPlan(testOwner, held, map[string]string{"my-agent": "rev-1"}, time.Now())
	require.Equal(t, 2, failed.arrivedOf("my-agent"), "the arrival takes a new epoch")
	retry := r.ownerGatewayRepairPlan(testOwner, held, map[string]string{"my-agent": "rev-1"}, time.Now())
	assert.Equal(t, 1, retry.generation("my-agent"), "the listener still carries the rebuild of the epoch before the arrival")
	assert.True(t, retry.agents["my-agent"].Repaired < retry.agents["my-agent"].Arrived, "and the answer to the older stored revision does not repair it")
	assert.True(t, retry.arrivals, "the arrival is re-detected on the retry, which is the safe direction: the failed write recorded nothing")
	assert.Equal(t, 2, retry.arrivedOf("my-agent"))
}

// TEST_SCENARIO: the same through the reconcile loop: a rendering the pod read is offered once more, one Secret update carries it, and every later reconcile with the same rendering and the same answer writes nothing.
func TestOwnerGateway_ARenderingIsOfferedOnceThroughTheReconcile(t *testing.T) {
	ctx := context.Background()
	r, _, agent := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	updates := func() int {
		n := 0
		for _, a := range r.client.(*fake.Clientset).Actions() {
			updated, ok := a.(k8stesting.UpdateAction)
			if !ok || a.GetResource().Resource != "secrets" {
				continue
			}
			if secret, ok := updated.GetObject().(*corev1.Secret); ok && secret.Name == ownerGatewayName("platform", testOwner) {
				n++
			}
		}
		return n
	}
	files := func() string {
		got := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
		return ownerGatewayLDSVersion(t, string(got.Data[ownerGatewayLDSKey]))
	}

	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.Reconcile(ctx, agent))
	settled := updates()
	assert.Contains(t, files(), "-repair-", "the rendering the pod read was offered again")
	for range 3 {
		now = now.Add(time.Minute)
		require.NoError(t, r.Reconcile(ctx, agent))
	}
	assert.Equal(t, settled, updates(), "a settled rendering writes nothing more")
}

// TEST_SCENARIO: an agent its owner gateway serves hibernates and wakes without its own gateway pod: the idle checker stops the machine and records the agent down on its Service, the agent still reads hibernated only once the machine stopped, and a wake records it up and starts the machine while its own gateway stays at zero. Its listener stays configured the whole time, so a wake needs no configuration change.
func TestOwnerGateway_HibernateAndWakeLeaveTheOwnGatewayAtZero(t *testing.T) {
	ctx := context.Background()
	r, node, agent := servedVMReconciler(t)
	_, err := r.client.AppsV1().StatefulSets("test-agents").Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "a served agent's own gateway is removed")
	up, ok, err := r.servedDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	assert.True(t, ok)
	assert.True(t, up)

	lapseActivity(t, r, agent)
	checker := NewIdleChecker(r.client, r.dynamic, r.config).WithMachineHalt(r.HaltMachine)
	checker.idleProbe = func(context.Context, string) (bool, bool) { return true, true }
	checker.check(ctx)
	assert.False(t, node.spec("my-agent").Running)
	up, _, _ = r.servedDesiredUp(ctx, "my-agent")
	assert.False(t, up)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.False(t, node.spec("my-agent").Running, "a lapsed idle timeout with the agent recorded down keeps the machine stopped")
	assert.Equal(t, apiv1.ReasonHibernated, readyCondition(t, r, "my-agent").Reason)
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.Contains(t, string(files.Data[ownerGatewayLDSKey]), "agent_egress_my-agent", "a hibernated agent keeps its listener")

	agent.Annotations[annLastActivity] = time.Now().UTC().Format(time.RFC3339)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.True(t, node.spec("my-agent").Running)
	up, _, _ = r.servedDesiredUp(ctx, "my-agent")
	assert.True(t, up)
	_, err = r.client.AppsV1().StatefulSets("test-agents").Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "a wake starts no gateway pod")
}

func lapseActivity(t *testing.T, r *AgentReconciler, agent *apiv1.Agent) {
	t.Helper()
	agent.Annotations[annLastActivity] = rfc3339Ago(2 * time.Hour)
	setAgentActivity(t, r, agent.Name, 2*time.Hour)
}

// TEST_SCENARIO: QA on dev: a turn runs a long command with its chat closed, so nothing bumps the activity stamp, and five minutes later the agent's own reconcile recorded it down on its Service and stopped the machine without asking agent-runtime. Only the idle checker may take a served agent down: its reconciles keep the machine running while the runtime answers busy, and once the runtime answers idle the sweep hibernates it as before.
func TestOwnerGateway_ALapsedIdleTimeoutLeavesAWorkingMachineUp(t *testing.T) {
	ctx := context.Background()
	r, node, agent := servedVMReconciler(t)
	lapseActivity(t, r, agent)
	for range 2 {
		require.NoError(t, r.Reconcile(ctx, agent))
	}
	assert.True(t, node.spec("my-agent").Running, "the reconcile does not stop a machine on its activity stamp alone")
	up, _, _ := r.servedDesiredUp(ctx, "my-agent")
	assert.True(t, up, "and does not record the agent down")

	checker := NewIdleChecker(r.client, r.dynamic, r.config).WithMachineHalt(r.HaltMachine)
	checker.idleProbe = func(context.Context, string) (bool, bool) { return false, true }
	for range 3 {
		checker.check(ctx)
		require.NoError(t, r.Reconcile(ctx, agent))
	}
	assert.True(t, node.spec("my-agent").Running, "a runtime that answers busy keeps its machine through sweeps and reconciles")

	checker.idleProbe = func(context.Context, string) (bool, bool) { return true, true }
	checker.check(ctx)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.False(t, node.spec("my-agent").Running, "a runtime that answers idle is hibernated")
	assert.Equal(t, apiv1.ReasonHibernated, readyCondition(t, r, "my-agent").Reason)
}

// TEST_SCENARIO: a served agent whose machine does not read ready and whose probe does not answer is down or failed to start, so the sweep still hibernates it, and its reconcile keeps it stopped.
func TestOwnerGateway_ASilentMachineThatIsNotReadyStillHibernates(t *testing.T) {
	ctx := context.Background()
	r, node, agent := servedVMReconciler(t)
	lapseActivity(t, r, agent)
	require.NoError(t, r.backend.UpdateStatus(ctx, "my-agent", func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionAgentPodReady, false, "PodReady", apiv1.ReasonNeverReady, "", 0)
		setStatusCondition(s, apiv1.ConditionStartFailed, true, "StartFailed", apiv1.ReasonNeverReady, "", 0)
	}))
	checker := NewIdleChecker(r.client, r.dynamic, r.config).WithMachineHalt(r.HaltMachine)
	checker.idleProbe = func(context.Context, string) (bool, bool) { return false, false }
	checker.check(ctx)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.False(t, node.spec("my-agent").Running)
	up, _, _ := r.servedDesiredUp(ctx, "my-agent")
	assert.False(t, up)
}

// TEST_SCENARIO: an agent moves onto its owner gateway while its turn runs with the activity stamp lapsed, as every agent of an owner does when the flag is turned on. The move carries over that its own gateway was up, so the machine is not stopped for a record that was never written.
func TestOwnerGateway_AMoveKeepsAWorkingMachineUp(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.True(t, node.spec("my-agent").Running)
	lapseActivity(t, r, agent)

	serveOwnerGateway(t, r)
	for range 3 {
		require.NoError(t, r.Reconcile(ctx, agent))
	}
	_, ok, _ := r.servedDesiredUp(ctx, "my-agent")
	require.True(t, ok, "the agent moved onto its owner gateway")
	assert.True(t, node.spec("my-agent").Running)
}

// TEST_SCENARIO: the first start of an agent can move it onto its owner gateway in the same reconcile, before its own gateway pod is applied, so the own gateway reads as down at the move. The agent should run, so the move records it up, and a turn that outlasts the idle timeout before the next waking reconcile keeps its machine.
func TestOwnerGateway_AMoveDuringTheFirstStartRecordsTheAgentUp(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	serveOwnerGateway(t, r)
	require.NoError(t, r.Reconcile(ctx, agent))
	up, ok, _ := r.servedDesiredUp(ctx, "my-agent")
	require.True(t, ok, "the first reconcile moved the agent onto its owner gateway")
	assert.True(t, up)

	lapseActivity(t, r, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.True(t, node.spec("my-agent").Running)
}

// TEST_SCENARIO: one release that changes the owner gateway's template would restart every owner's egress at the same moment, so a changed template waits for a place: with one place, the first owner gateway rolls and the second waits until the first has rolled out, then rolls on the next sweep. A gateway whose template is unchanged is never touched.
func TestOwnerGateway_TemplateChangesRollOneOwnerAtATime(t *testing.T) {
	ctx := context.Background()
	r, _ := setupReconciler(t, agentCR())
	r.config.VM = config.VMConfig{Gateway: config.VMGateway{PerOwner: true}, Runner: config.VMRunnerSpec{Rollout: config.VMRunnerRollout{MaxConcurrent: 1}}}
	owners := []string{"owner-a", "owner-b"}
	for _, owner := range owners {
		_, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(owner, r.config, nil, 1))
		require.NoError(t, err)
	}
	awakeAgentOf(t, r, owners...)
	image := func(owner string) string {
		dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName("platform", owner), metav1.GetOptions{})
		require.NoError(t, err)
		return dep.Spec.Template.Spec.Containers[0].Image
	}
	r.config.EnvoyImage = "envoy:next"
	r.rollOwnerGateways(ctx)
	first, second := "owner-a", "owner-b"
	if image(first) != "envoy:next" {
		first, second = second, first
	}
	assert.Equal(t, "envoy:next", image(first))
	assert.NotEqual(t, "envoy:next", image(second), "the second owner waits while the first is mid-roll")
	r.rollOwnerGateways(ctx)
	assert.NotEqual(t, "envoy:next", image(second), "it keeps waiting until the first has rolled out")

	dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName("platform", first), metav1.GetOptions{})
	require.NoError(t, err)
	dep.Status = appsv1.DeploymentStatus{ObservedGeneration: dep.Generation, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1}
	_, err = r.client.AppsV1().Deployments(r.config.Namespace).UpdateStatus(ctx, dep, metav1.UpdateOptions{})
	require.NoError(t, err)
	r.rollOwnerGateways(ctx)
	assert.Equal(t, "envoy:next", image(second))
}

// TEST_SCENARIO: an owner gateway rolls under the runner roll's width, so a share stated there widths the gateways too: with half of four owners as the width, two roll and two wait, where `maxConcurrent: 1` would move them one at a time.
func TestOwnerGateway_TemplateChangesRollTheWidthOfTheShare(t *testing.T) {
	ctx := context.Background()
	r, _ := setupReconciler(t, agentCR())
	r.config.VM = config.VMConfig{Gateway: config.VMGateway{PerOwner: true}, Runner: config.VMRunnerSpec{Rollout: config.VMRunnerRollout{MaxConcurrent: 1, MaxConcurrentPercent: 50}}}
	owners := []string{"owner-a", "owner-b", "owner-c", "owner-d"}
	for _, owner := range owners {
		_, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(owner, r.config, nil, 1))
		require.NoError(t, err)
	}
	awakeAgentOf(t, r, owners...)
	r.config.EnvoyImage = "envoy:next"
	r.rollOwnerGateways(ctx)

	rolled := 0
	for _, owner := range owners {
		dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName("platform", owner), metav1.GetOptions{})
		require.NoError(t, err)
		if dep.Spec.Template.Spec.Containers[0].Image == "envoy:next" {
			rolled++
		}
	}
	assert.Equal(t, 2, rolled, "half of four owners roll at once under the share, and the rest wait")
}

// TEST_SCENARIO: when the owner gateway pod crash-loops, every agent it serves has no gateway, so each one's gateway readiness carries the pod's own reason, the account the UI shows as a failed gateway, rather than a stale listener.
func TestOwnerGateway_ACrashLoopingPodIsEachAgentsGatewayFailure(t *testing.T) {
	ctx := context.Background()
	r, _, agent := servedVMReconciler(t)
	pod, err := r.client.CoreV1().Pods("test-agents").Get(ctx, "owner-gw-1", metav1.GetOptions{})
	require.NoError(t, err)
	pod.Status.Conditions = nil
	pod.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: "envoy", State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff", Message: "back-off restarting"}}, LastTerminationState: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "OOMKilled", ExitCode: 137}}}}
	_, err = r.client.CoreV1().Pods("test-agents").UpdateStatus(ctx, pod, metav1.UpdateOptions{})
	require.NoError(t, err)
	r.ownerProbeClient = &http.Client{Transport: &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("refused") }}}
	ready, reason, _ := r.gatewayReadiness(ctx, agent)
	assert.False(t, ready)
	assert.NotEqual(t, apiv1.ReasonOwnerGatewayListenerStale, reason)
	assert.NotEmpty(t, reason)
}

// TEST_SCENARIO: an owner gateway written before the controller rendered the limit keeps the API server's default of ten, and the pass that reaches it may be the one that ends a roll. It takes the field and clears the settled roll in the same write: the pod template and the hash the roll compares stay as they were, so no pod restarts and no owner waits for a place.
func TestOwnerGateway_AnOlderGatewayTakesTheRevisionHistoryLimitWithoutARoll(t *testing.T) {
	ctx := context.Background()
	r, _ := setupReconciler(t, agentCR())
	r.config.VM = config.VMConfig{Gateway: config.VMGateway{PerOwner: true}}
	name := ownerGatewayName("platform", "owner-a")
	deps := r.client.AppsV1().Deployments(r.config.Namespace)

	// TEST_SCENARIO: the stored gateway is the one an older release wrote: the API server's default history, the hash of its own template and strategy, and the marker of a roll that has just finished.
	old := buildOwnerGatewayDeployment("owner-a", r.config, nil, 1)
	require.NotNil(t, old.Spec.RevisionHistoryLimit)
	assert.Zero(t, *old.Spec.RevisionHistoryLimit)
	ten := int32(10)
	old.Spec.RevisionHistoryLimit = &ten
	old.Annotations = map[string]string{
		annStatefulSetTemplate: templateHash(old.Spec.Template, old.Spec.Strategy),
		annRunnerRolledAt:      time.Now().UTC().Format(time.RFC3339),
	}
	stored, err := deps.Create(ctx, old, metav1.CreateOptions{})
	require.NoError(t, err)
	stored.Status = appsv1.DeploymentStatus{ObservedGeneration: stored.Generation, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1}
	stored, err = deps.UpdateStatus(ctx, stored, metav1.UpdateOptions{})
	require.NoError(t, err)
	cs := r.client.(*fake.Clientset)
	cs.ClearActions()

	_, err = r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment("owner-a", r.config, nil, 1))
	require.NoError(t, err)

	after, err := deps.Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	require.NotNil(t, after.Spec.RevisionHistoryLimit)
	assert.Zero(t, *after.Spec.RevisionHistoryLimit)
	assert.Equal(t, stored.Spec.Template, after.Spec.Template)
	assert.Equal(t, stored.Annotations[annStatefulSetTemplate], after.Annotations[annStatefulSetTemplate])
	assert.NotContains(t, after.Annotations, annRunnerRolledAt, "the settled roll is cleared")
	writes := 0
	for _, a := range cs.Actions() {
		if a.GetVerb() == "update" && a.GetResource().Resource == "deployments" {
			writes++
		}
	}
	assert.Equal(t, 1, writes, "the limit and the settled roll land in one write")
}

// TEST_SCENARIO: a replica change is no roll, so it lands with the template unchanged and marks none; a template that changes while the gateway asks for no replicas restarts nothing, so it is applied at once even with every place in the roll budget taken; and a gateway asleep at zero holds no place in that count, so a waking one never waits behind it.
func TestOwnerGatewayDeployment_ReplicasMoveWithoutARollAndZeroHoldsNoPlace(t *testing.T) {
	ctx := context.Background()
	r, _ := setupReconciler(t, agentCR())
	r.config.VM = config.VMConfig{Gateway: config.VMGateway{PerOwner: true}, Runner: config.VMRunnerSpec{Rollout: config.VMRunnerRollout{MaxConcurrent: 1}}}
	deps := r.client.AppsV1().Deployments(r.config.Namespace)
	owners := []string{"owner-a", "owner-b", "owner-c"}
	for _, owner := range owners {
		_, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(owner, r.config, nil, 1))
		require.NoError(t, err)
	}

	// TEST_SCENARIO: a replica-only change, written although the template hash is the one already there.
	_, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment("owner-a", r.config, nil, 0))
	require.NoError(t, err)
	dep, err := deps.Get(ctx, ownerGatewayName("platform", "owner-a"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, int32(0), *dep.Spec.Replicas)
	assert.NotContains(t, dep.Annotations, annRunnerRolledAt, "a replica change is no roll")

	// TEST_SCENARIO: one place, taken by owner-b, so a template change anywhere else would wait.
	r.config.EnvoyImage = "envoy:next"
	_, err = r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment("owner-b", r.config, nil, 1))
	require.NoError(t, err)
	busy, err := deps.Get(ctx, ownerGatewayName("platform", "owner-b"), metav1.GetOptions{})
	require.NoError(t, err)
	require.Contains(t, busy.Annotations, annRunnerRolledAt, "owner-b holds the only place the budget has")

	// TEST_SCENARIO: a template change on a gateway that is already at zero restarts nothing, so it takes no place.
	_, err = r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment("owner-a", r.config, nil, 0))
	require.NoError(t, err)
	dep, err = deps.Get(ctx, ownerGatewayName("platform", "owner-a"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "envoy:next", dep.Spec.Template.Spec.Containers[0].Image, "an asleep gateway catches up without a place")
	assert.NotContains(t, dep.Annotations, annRunnerRolledAt)
	assert.Equal(t, int32(0), *dep.Spec.Replicas)

	// TEST_SCENARIO: a template change that scales a gateway to zero leaves nothing to restart either.
	_, err = r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment("owner-c", r.config, nil, 0))
	require.NoError(t, err)
	idle, err := deps.Get(ctx, ownerGatewayName("platform", "owner-c"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "envoy:next", idle.Spec.Template.Spec.Containers[0].Image, "a gateway nothing will serve takes the template at once")
	assert.NotContains(t, idle.Annotations, annRunnerRolledAt, "and marks no roll it would never finish")

	rolling, total, err := r.ownerGatewaysMidRoll(ctx)
	require.NoError(t, err)
	assert.Equal(t, []string{ownerGatewayName("platform", "owner-b")}, rolling)
	assert.Equal(t, 1, total, "the two gateways at zero hold no place")
}

// TEST_SCENARIO: a gateway that goes to sleep leaves no roll behind it. Its mark must not hold a place in the budget while its status still reports the pod it had, or one sleeping owner blocks every other owner's template change; and a replica change that takes it to zero drops the mark, so no later pass has to notice.
func TestOwnerGatewayDeployment_ASleepingGatewayHoldsNoPlaceAndDropsItsMark(t *testing.T) {
	ctx := context.Background()
	r, _ := setupReconciler(t, agentCR())
	r.config.VM = config.VMConfig{Gateway: config.VMGateway{PerOwner: true}, Runner: config.VMRunnerSpec{Rollout: config.VMRunnerRollout{MaxConcurrent: 1}}}
	deps := r.client.AppsV1().Deployments(r.config.Namespace)
	image := func(owner string) string {
		dep, err := deps.Get(ctx, ownerGatewayName("platform", owner), metav1.GetOptions{})
		require.NoError(t, err)
		return dep.Spec.Template.Spec.Containers[0].Image
	}
	for _, owner := range []string{"owner-a", "owner-b"} {
		_, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(owner, r.config, nil, 1))
		require.NoError(t, err)
	}

	// TEST_SCENARIO: owner-a slept mid-roll: no replicas, the mark of the roll still there, and a status that still reports the pod it had.
	asleep, err := deps.Get(ctx, ownerGatewayName("platform", "owner-a"), metav1.GetOptions{})
	require.NoError(t, err)
	asleep.Spec.Replicas = new(int32(0))
	metav1.SetMetaDataAnnotation(&asleep.ObjectMeta, annRunnerRolledAt, time.Now().Add(-time.Hour).UTC().Format(time.RFC3339))
	asleep.Status = appsv1.DeploymentStatus{Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1}
	_, err = deps.Update(ctx, asleep, metav1.UpdateOptions{})
	require.NoError(t, err)
	rolling, total, err := r.ownerGatewaysMidRoll(ctx)
	require.NoError(t, err)
	assert.Empty(t, rolling, "a gateway at zero is not mid-roll")
	assert.Equal(t, 1, total)

	r.config.EnvoyImage = "envoy:next"
	_, err = r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment("owner-b", r.config, nil, 1))
	require.NoError(t, err)
	assert.Equal(t, "envoy:next", image("owner-b"), "the sleeping owner holds no place")

	// TEST_SCENARIO: and putting a gateway to sleep drops the mark it was left with, on both writes that can do it.
	_, err = r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment("owner-b", r.config, nil, 0))
	require.NoError(t, err)
	woken, err := deps.Get(ctx, ownerGatewayName("platform", "owner-b"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, int32(0), *woken.Spec.Replicas)
	require.NoError(t, r.scaleOwnerGateway(ctx, "owner-b", 1))
	woken, err = deps.Get(ctx, ownerGatewayName("platform", "owner-b"), metav1.GetOptions{})
	require.NoError(t, err)
	metav1.SetMetaDataAnnotation(&woken.ObjectMeta, annRunnerRolledAt, time.Now().UTC().Format(time.RFC3339))
	_, err = deps.Update(ctx, woken, metav1.UpdateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.scaleOwnerGateway(ctx, "owner-b", 0))
	woken, err = deps.Get(ctx, ownerGatewayName("platform", "owner-b"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, int32(0), *woken.Spec.Replicas)
	assert.NotContains(t, woken.Annotations, annRunnerRolledAt, "a replica write to zero drops the mark")
}

// TEST_SCENARIO: an owner gateway runs while one of the owner's agents wants it up and sleeps while they all do, so an idle owner costs no pod. A served agent counts by the record on its Service, and an agent not served yet by its own gateway running, since the pod it migrates onto must be there; a sleeping one counts nothing, since there is nothing to serve and no pod would start.
func TestOwnerGateway_ReplicasFollowItsAgents(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	replicas := func() int32 {
		dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
		require.NoError(t, err)
		return *dep.Spec.Replicas
	}
	assert.Equal(t, int32(1), replicas(), "a served agent recorded up keeps the owner gateway up")

	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "false" })
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, int32(0), replicas(), "a served agent recorded down leaves no pod")

	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "true" })
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, int32(1), replicas())

	// TEST_SCENARIO: a second agent of the owner that its gateway does not serve yet, awake by its own annotations.
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", false)
	_, err = r.client.AppsV1().StatefulSets(ns).Create(ctx, &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName("agent-b"), Namespace: ns},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "false" })
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, int32(1), replicas(), "an awake member not served yet keeps the pod it migrates onto")

	// TEST_SCENARIO: the member sleeps by its annotations and its own gateway goes to zero, so nothing is left to migrate.
	setAgentActivity(t, r, "agent-b", 2*time.Hour)
	ss, err := r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName("agent-b"), metav1.GetOptions{})
	require.NoError(t, err)
	ss.Spec.Replicas = new(int32(0))
	_, err = r.client.AppsV1().StatefulSets(ns).Update(ctx, ss, metav1.UpdateOptions{})
	require.NoError(t, err)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, int32(0), replicas(), "a sleeping member needs no pod")
}

// TEST_SCENARIO: a new agent of an owner whose gateway is asleep asks for that pod in the pass that renders it, before its own gateway is applied: the agent should run by its own annotations, so it moves onto the owner gateway instead of starting a gateway pod of its own and migrating a pass later.
func TestOwnerGateway_ANewAgentWakesItsSleepingOwnerGateway(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	name := ownerGatewayName("platform", testOwner)
	_, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(testOwner, r.config, nil, 0))
	require.NoError(t, err)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	require.Equal(t, int32(0), *dep.Spec.Replicas, "the owner gateway is asleep")

	require.NoError(t, r.Reconcile(ctx, agent))
	dep, err = r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, int32(1), *dep.Spec.Replicas, "the pass that renders a waking agent asks for its gateway")
}

// TEST_SCENARIO: a start the runner refused is parked with the agent's activity still fresh, since the parked tick keeps asking, and with its own gateway scaled down. It must not hold the owner gateway up for a machine that is not coming.
func TestOwnerGateway_AParkedAgentDoesNotKeepItUp(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	replicas := func() int32 {
		dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
		require.NoError(t, err)
		return *dep.Spec.Replicas
	}
	require.NoError(t, r.Reconcile(ctx, agent))
	require.Equal(t, int32(1), replicas())

	require.NoError(t, r.backend.UpdateStatus(ctx, "my-agent", func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReady, false, "AllPodsReady", vmrunner.ReasonStorageFull, "the owner's storage is full", 0)
	}))
	ss, err := r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	ss.Spec.Replicas = new(int32(0))
	_, err = r.client.AppsV1().StatefulSets(ns).Update(ctx, ss, metav1.UpdateOptions{})
	require.NoError(t, err)

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, int32(0), replicas(), "a parked agent asks for no pod of its own and none of the owner's")
}

// TEST_SCENARIO: a start the runner refused for the owner's storage parks the agent in the same pass that renders its listener, and that pass must not move it onto the owner gateway: the move is made only by a pass the agent is not parked in, or its Service would point at a pod for a machine that never started.
func TestOwnerGateway_AParkedPassMovesItNowhere(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	serveOwnerGateway(t, r)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateAbsent, Reason: vmrunner.ReasonStorageFull, Message: "the owner's storage is full"})

	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, vmrunner.ReasonStorageFull, readyCondition(t, r, "my-agent").Reason, "the pass parked the agent")
	svc := getService(t, r, GatewayName("my-agent"))
	assert.NotEqual(t, ownerGatewayComponent, svc.Spec.Selector["app.kubernetes.io/component"], "a parked pass moves no agent onto the owner gateway")
	assert.Empty(t, svc.Annotations[annOwnerGatewayServed])
}

// TEST_SCENARIO: the first start of an owner's only agent refused for the owner's storage leaves the owner gateway at zero in that same pass: the parked reason is published after the replica recompute, so the agent this pass is taking down counts through its served record alone, which it has none of yet.
func TestOwnerGateway_AFirstStartRefusalLeavesItAtZero(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateAbsent, Reason: vmrunner.ReasonStorageFull, Message: "the owner's storage is full"})

	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, vmrunner.ReasonStorageFull, readyCondition(t, r, "my-agent").Reason, "the pass parked the agent")
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, int32(0), *dep.Spec.Replicas, "a machine that never started asks for no gateway pod")
}

// TEST_SCENARIO: the idle checker hibernates a served agent, its reconcile scales the owner gateway down to nothing, and its wake scales that pod back up before the runner is asked to start the machine: the pod's start is most of a warm wake, and the machine must not wait for it.
func TestOwnerGateway_SleepScalesItDownAndWakeBeforeTheRunnerCall(t *testing.T) {
	ctx := context.Background()
	r, node, agent := servedVMReconciler(t)
	replicas := func() int32 {
		dep, err := r.client.AppsV1().Deployments("test-agents").Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
		require.NoError(t, err)
		return *dep.Spec.Replicas
	}

	lapseActivity(t, r, agent)
	checker := NewIdleChecker(r.client, r.dynamic, r.config).WithMachineHalt(r.HaltMachine)
	checker.idleProbe = func(context.Context, string) (bool, bool) { return true, true }
	checker.check(ctx)
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, int32(0), replicas(), "the reconcile behind the hibernation takes the owner gateway down")

	atStart := int32(-1)
	node.onPut = func(spec vmrunner.MachineSpec) {
		if spec.Running && atStart < 0 {
			atStart = replicas()
		}
	}
	woken := getAgent(t, r, "my-agent")
	woken.Annotations[annLastActivity] = time.Now().UTC().Format(time.RFC3339)
	require.NoError(t, r.Reconcile(ctx, woken))
	assert.Equal(t, int32(1), atStart, "the owner gateway is up when the machine is asked to run")
}

// TEST_SCENARIO: recording a missing slot appends a copy of the Service that carries the two annotations it just wrote and none of the others, so the replica count must read the copy that came from the cluster: a served agent of a refused owner, recorded up, keeps the owner gateway at one replica whatever its slot annotation says.
func TestOwnerGatewayWanted_ARecordedSlotKeepsTheServedRecord(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	svc := getService(t, r, GatewayName("my-agent"))
	fingerprint := ownerGatewayFingerprint(map[string]ownerGatewayMember{
		"my-agent": {agent: getAgent(t, r, "my-agent"), slot: 0, clusterIP: svc.Spec.ClusterIP, served: true},
	}, []string{"my-agent"}, ownerGatewayConfigBudget-ownerGatewayHeadroom)
	r.ownerGatewayRefused.Store(testOwner, ownerGatewayRefusal{fingerprint: fingerprint, decided: r.clockNow()})
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { delete(svc.Annotations, annOwnerGatewaySlot) })

	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.False(t, r.ownerGatewayOn(testOwner), "the refusal holds through the pass")
	dep, err := r.client.AppsV1().Deployments("test-agents").Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, int32(1), *dep.Spec.Replicas, "a served agent recorded up still reaches the pod it is on")
}

// TEST_SCENARIO: only an agent's own pass moves it onto its owner gateway: a sibling's pass and the rollout sweep render the files and scale the gateway but move nobody, so neither can race the agent's own pass with a desired-up it is about to write.
func TestOwnerGateway_OnlyItsOwnPassMovesAnAgent(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", false)
	_, err := r.client.AppsV1().StatefulSets(ns).Create(ctx, &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName("agent-b"), Namespace: ns},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.NotEmpty(t, r.ownerGatewayRevisionOf("agent-b"), "the pass rendered agent-b, so its listener has a revision to answer")

	// TEST_SCENARIO: the owner pod answers agent-b's listener, which is what a move takes as ready.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(r.ownerGatewayRevisionOf("agent-b")))
	}))
	t.Cleanup(srv.Close)
	r.ownerProbeClient = &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}}}
	movedNowhere := func(why string) {
		t.Helper()
		svc := getService(t, r, GatewayName("agent-b"))
		assert.NotEqual(t, ownerGatewayComponent, svc.Spec.Selector["app.kubernetes.io/component"], why)
		assert.Empty(t, svc.Annotations[annOwnerGatewayServed], why)
	}

	require.NoError(t, r.Reconcile(ctx, getAgent(t, r, "my-agent")))
	movedNowhere("a sibling's pass moves no other agent")

	r.rollOwnerGateways(ctx)
	movedNowhere("the rollout sweep moves no agent")
}

// TEST_SCENARIO: an agent that typed its turn past its idle timeout moves onto its owner gateway with the agent recorded up, carried over from its own gateway: its reconcile records only a wake, so a move that wrote false would let the idle rule take a working machine.
func TestOwnerGateway_AMovedAgentPastItsIdleTimeoutKeepsItsOwnGatewayUp(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	require.True(t, node.spec("my-agent").Running)
	lapseActivity(t, r, agent)
	serveOwnerGateway(t, r)

	require.NoError(t, r.Reconcile(ctx, agent))
	up, ok, err := r.servedDesiredUp(ctx, "my-agent")
	require.NoError(t, err)
	require.True(t, ok, "the agent moved onto its owner gateway")
	assert.True(t, up, "the move carries over that its own gateway was up")
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.True(t, node.spec("my-agent").Running, "the machine a turn holds stays up")
}

// TEST_SCENARIO: a render that refuses the owner in the same pass must not leave the agent on its owner gateway, however well the pod it already has answers its listener: the refusal is what says its files no longer change. The sibling it keeps the render small enough to fit is what keeps the gateway applied, so a move is only the refusal away.
func TestOwnerGateway_ARefusedRenderMovesNobody(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	serveOwnerGateway(t, r)
	require.NoError(t, r.Reconcile(ctx, agent))
	svc := getService(t, r, GatewayName("my-agent"))
	require.Equal(t, "true", svc.Annotations[annOwnerGatewayServed], "the agent is on its owner gateway, whose pod answers its listener")

	// TEST_SCENARIO: a credential the render carries, so the wide render is well past the budget the kept one fits in.
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = "test-agents"
	_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	grantConnectionToAgent(t, r, "cos")
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", true)
	updateService(t, r, GatewayName("agent-b"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "true" })
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.True(t, r.ownerGatewayOn(testOwner), "two agents still fit")
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { delete(svc.Annotations, annOwnerGatewayServed) })

	r.ownerGatewayBudget = 38 << 10
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.False(t, r.ownerGatewayOn(testOwner), "the render refused the owner in this pass")
	dep, err := r.client.AppsV1().Deployments("test-agents").Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	require.Equal(t, int32(1), *dep.Spec.Replicas, "the sibling it keeps still asks for its pod")
	svc = getService(t, r, GatewayName("my-agent"))
	assert.Empty(t, svc.Annotations[annOwnerGatewayServed], "a refused render moves nobody onto it")
}

// TEST_SCENARIO: a pass whose owner files could not be written must not move the agent onto that gateway either: the listener there still answers, but with the last write that succeeded, and the pass would report the agent up on files nobody wrote.
func TestOwnerGateway_AFailedRenderMovesNobody(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	serveOwnerGateway(t, r)
	require.NoError(t, r.Reconcile(ctx, agent))
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { delete(svc.Annotations, annOwnerGatewayServed) })
	// TEST_SCENARIO: a grant lands, so the render this pass makes has files to write, and the write is what fails.
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = "test-agents"
	_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	grantConnectionToAgent(t, r, "cos")

	fail := func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("the store is down")
	}
	client := r.client.(*fake.Clientset)
	client.PrependReactor("create", "secrets", fail)
	client.PrependReactor("update", "secrets", fail)

	require.NoError(t, r.Reconcile(ctx, agent))
	svc := getService(t, r, GatewayName("my-agent"))
	assert.Empty(t, svc.Annotations[annOwnerGatewayServed], "files that were not written move nobody")
}

// TEST_SCENARIO: a refusal clears on a pass that renders the owner wide again, and the awake agent waiting to move onto the gateway counts from that same pass: deciding the replicas before the refusal would leave it asleep at zero until an agent reconciled again.
func TestOwnerGateway_AClearedRefusalCountsItsAwakeAgent(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	require.NoError(t, r.Reconcile(ctx, agent))
	r.ownerGatewayRefused.Store(testOwner, ownerGatewayRefusal{fingerprint: "a set this pass no longer renders", decided: r.clockNow()})

	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.True(t, r.ownerGatewayOn(testOwner), "the refusal cleared: the owner fits one Secret again")
	dep, err := r.client.AppsV1().Deployments("test-agents").Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	svc := getService(t, r, GatewayName("my-agent"))
	require.Empty(t, svc.Annotations[annOwnerGatewayServed], "the agent has not moved onto the owner gateway yet")
	assert.Equal(t, int32(1), *dep.Spec.Replicas, "the awake agent counts in the pass that cleared the refusal")
}

// TEST_SCENARIO: an owner gateway asleep at zero owes no credential repair: no pod is left to answer one, and the pod that starts next reads every file it mounts. So the state is settled in memory and in the applied render, nothing is requeued for a probe, and the answer a pod that is gone gave is forgotten rather than credited to the next pod.
func TestOwnerGateway_AtZeroOwesNoRepairAndKeepsNoAnswer(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = ns
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	hold := grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	// TEST_SCENARIO: the agent sleeps and the gateway goes to zero with its pod.
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "false" })
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	require.Equal(t, int32(0), *dep.Spec.Replicas, "the owner gateway is asleep")

	set := r.ownerGatewayOffersFor(testOwner)
	set.mu.Lock()
	set.agents[hold.Name].Repaired = 0
	arrived := set.agents[hold.Name].Arrived
	set.mu.Unlock()
	require.Greater(t, arrived, 0, "the grant was an arrival, so the agent owes its repair")
	r.ownerGatewayAnswered.Store(hold.Name, r.ownerGatewayRevisionOf(hold.Name))
	requeued := &requeueLog{}
	r.WithRequeue(t.Context(), requeued.add)

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	held := map[string][]string{hold.Name: {"platform-conn-cos.aws-credentials"}}
	assert.Empty(t, r.ownerGatewayOwesRepair(testOwner, held, []string{hold.Name}), "an owner at zero settles the debt no pod can answer")
	assert.Empty(t, requeued.all(), "and sends no agent back for a probe")
	_, answered := r.ownerGatewayAnswered.Load(hold.Name)
	assert.False(t, answered, "the answer a pod that is gone gave is forgotten")
	set.mu.Lock()
	offer := *set.offers[hold.Name]
	set.mu.Unlock()
	assert.Equal(t, r.ownerGatewayRevisionOf(hold.Name), offer.revision)
	assert.Equal(t, ownerGatewayOfferTries, offer.tries)
	assert.True(t, offer.reoffered, "the offer is settled, so a new pod is not asked for files it reads anyway")
}

// TEST_SCENARIO: a gateway a park or a stop took to zero has had no render at zero, so the wake that scales it up settles what the gone pod owed before the replica rises: no render after it sees the gateway at zero.
func TestOwnerGateway_AWakeFromZeroSettlesWhatTheGonePodOwed(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = ns
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	hold := grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	set := r.ownerGatewayOffersFor(testOwner)
	set.mu.Lock()
	set.agents[hold.Name].Repaired = 0
	set.mu.Unlock()
	r.ownerGatewayAnswered.Store(hold.Name, r.ownerGatewayRevisionOf(hold.Name))

	// TEST_SCENARIO: a park takes the gateway to zero without a render, and its pod goes.
	require.NoError(t, r.scaleOwnerGateway(ctx, testOwner, 0))
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))

	woke, err := r.wakeOwnerGateway(ctx, testOwner, getAgent(t, r, "my-agent"))
	require.NoError(t, err)
	require.True(t, woke)

	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, int32(1), *dep.Spec.Replicas, "the wake scales the gateway up")
	assert.False(t, r.ownerGatewayOwesThisRepair(testOwner, hold.Name), "the fresh pod owes no repair for the gone one")
	_, answered := r.ownerGatewayAnswered.Load(hold.Name)
	assert.False(t, answered, "the gone pod's answer is not credited to the new one")
}

// TEST_SCENARIO: at zero the offers are settled before the plan is made, not only after it is adopted: an offer that was due with its tries spent would otherwise be taken as owed, warned about though no pod is there to load the files, and written again under a new version.
func TestOwnerGateway_AtZeroSettlesOffersBeforePlanning(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "false" })
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	require.Equal(t, int32(0), *dep.Spec.Replicas, "the owner gateway is asleep")

	set := r.ownerGatewayOffersFor(testOwner)
	set.mu.Lock()
	set.offers["my-agent"] = &ownerGatewayOffer{revision: r.ownerGatewayRevisionOf("my-agent"), next: r.clockNow().Add(-time.Minute), tries: ownerGatewayOfferTries - 1}
	set.mu.Unlock()
	before := ownerGatewayLDSVersion(t, string(getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).Data[ownerGatewayLDSKey]))
	captured := captureLog(t)

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	after := ownerGatewayLDSVersion(t, string(getSecret(t, r, ownerGatewayFilesName("platform", testOwner)).Data[ownerGatewayLDSKey]))
	assert.Equal(t, before, after, "nothing at zero owes an offer, so the files keep their version")
	for _, message := range captured.messages() {
		assert.NotContains(t, message, "has not loaded the files", "no pod is there to have failed to load them")
	}
}

// TEST_SCENARIO: an owner gateway whose pod is on its way out is not at zero: a pod in preStop still answers its listeners, so the repair it owes is not settled and no new pod is credited with a clean start it never made.
func TestOwnerGateway_ATerminatingPodIsNotAtZero(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = ns
	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	agent := grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	// TEST_SCENARIO: the agent sleeps, the manifest asks for no pod, and the pod it had is still there behind a finalizer, terminating.
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "false" })
	_, err = r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(testOwner, r.config, nil, 0))
	require.NoError(t, err)
	pod, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
	require.NoError(t, err)
	pod.Finalizers = []string{"test.example/finalizer"}
	pod.DeletionTimestamp = &metav1.Time{Time: r.clockNow()}
	_, err = r.client.CoreV1().Pods(ns).Update(ctx, pod, metav1.UpdateOptions{})
	require.NoError(t, err)
	stored, err := r.client.CoreV1().Pods(ns).Get(ctx, "owner-gw-1", metav1.GetOptions{})
	require.NoError(t, err)
	require.NotNil(t, stored.DeletionTimestamp, "the pod is still there, as a finalizer keeps it")

	atZero, err := r.ownerGatewayAtZero(ctx, testOwner)
	require.NoError(t, err)
	assert.False(t, atZero, "a terminating pod still answers its listeners")

	set := r.ownerGatewayOffersFor(testOwner)
	set.mu.Lock()
	set.agents[agent.Name].Repaired = 0
	set.mu.Unlock()
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	held := map[string][]string{agent.Name: {"platform-conn-cos.aws-credentials"}}
	assert.Equal(t, []string{agent.Name}, r.ownerGatewayOwesRepair(testOwner, held, []string{agent.Name}), "the debt the pod still owes stays owed")
}

// TEST_SCENARIO: an asleep agent of a refused owner moves back to its own gateway at once. Nothing is being served, and waiting for a pod that starts only on the next wake would leave that wake with no endpoint, so the Service selects the agent's own gateway again with no pod standing, and keeps the slot it holds.
func TestOwnerGateway_AnAsleepAgentOfARefusedOwnerMovesBackAtOnce(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations[annDesiredUp] = "false" })
	r.ownerGatewayRefused.Store(testOwner, ownerGatewayRefusal{fingerprint: "refused", decided: r.clockNow()})
	require.False(t, r.ownerGatewayOn(testOwner))

	svc, err := r.reconcileGatewayService(ctx, BuildGatewayService("my-agent", r.config, metav1.OwnerReference{}), testOwner)
	require.NoError(t, err)
	assert.Equal(t, "my-agent", svc.Spec.Selector[LabelPair], "the Service selects its own gateway again without a pod")
	assert.Empty(t, svc.Annotations[annOwnerGatewayServed])
	assert.Empty(t, svc.Annotations[annDesiredUp])
	assert.Equal(t, "0", svc.Annotations[annOwnerGatewaySlot], "the slot stays reserved for as long as the Service exists")
	_, err = r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "no gateway pod is started for an agent that is asleep")
}

// TEST_SCENARIO: Envoy exits at once on SIGTERM, so a roll would cut every stream the old pod holds. The old pod sleeps before it is signalled, inside its grace, so streams shorter than the sleep finish on it while the new pod takes new connections.
func TestOwnerGateway_OldPodServesItsStreamsBeforeItStops(t *testing.T) {
	dep := buildOwnerGatewayDeployment(testOwner, testConfig, nil, 1)
	envoy := dep.Spec.Template.Spec.Containers[0]
	require.NotNil(t, envoy.Lifecycle)
	require.NotNil(t, envoy.Lifecycle.PreStop.Sleep)
	assert.Less(t, envoy.Lifecycle.PreStop.Sleep.Seconds, *dep.Spec.Template.Spec.TerminationGracePeriodSeconds)
	assert.GreaterOrEqual(t, envoy.Lifecycle.PreStop.Sleep.Seconds, int64(20))
}

// TEST_SCENARIO: once its owner gateway serves an agent, the agent's own gateway objects are removed and its policies admit only the owner gateway. Its gateway Service, with the same ClusterIP, and its ext-authz Service stay, so the machine keeps its allowlist and a gateway that has not restarted keeps its address. Turning the flag off renders the own gateway again, and the agent moves back only once that pod is ready, after which its owner gateway no longer lists it.
func TestOwnerGateway_MigrationRemovesTheOwnGatewayAndRollsBack(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, agent := servedVMReconciler(t)
	before, err := r.client.CoreV1().Services(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	for _, get := range []func() error{
		func() error {
			_, err := r.client.CoreV1().ConfigMaps(ns).Get(ctx, EnvoyBootstrapName("my-agent"), metav1.GetOptions{})
			return err
		},
		func() error {
			_, err := r.client.CoreV1().ServiceAccounts(ns).Get(ctx, "my-agent", metav1.GetOptions{})
			return err
		},
		func() error {
			_, err := r.client.CoreV1().Secrets(ns).Get(ctx, EnvoyLeafSecretName("my-agent"), metav1.GetOptions{})
			return err
		},
		func() error {
			_, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, "my-agent-gateway-policy", metav1.GetOptions{})
			return err
		},
	} {
		assert.True(t, k8serrors.IsNotFound(get()))
	}
	policy, err := r.dynamic.Resource(AuthzPolicyGVR).Namespace("default").Get(ctx, "my-agent-harness-allow", metav1.GetOptions{})
	require.NoError(t, err)
	rules := policy.Object["spec"].(map[string]interface{})["rules"].([]interface{})
	require.Len(t, rules, 1, "only the owner gateway is admitted")
	assert.Contains(t, rules[0], "when")
	_, err = r.client.CoreV1().Services("default").Get(ctx, r.config.ExtAuthzServiceName("my-agent"), metav1.GetOptions{})
	assert.NoError(t, err)

	r.config.VM.Gateway.PerOwner = false
	require.NoError(t, r.Reconcile(ctx, agent))
	svc, err := r.client.CoreV1().Services(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, ownerGatewayComponent, svc.Spec.Selector["app.kubernetes.io/component"], "the agent stays on its owner gateway until its own gateway is ready")
	_, err = r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "the own gateway is rendered again")
	policy, err = r.dynamic.Resource(AuthzPolicyGVR).Namespace("default").Get(ctx, "my-agent-harness-allow", metav1.GetOptions{})
	require.NoError(t, err)
	assert.Len(t, policy.Object["spec"].(map[string]interface{})["rules"], 2, "the agent and, while its Service still selects it, the owner gateway")
	_, err = r.dynamic.Resource(AuthzPolicyGVR).Namespace("default").Get(ctx, "my-agent-extauthz-allow", metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "no gateway gets an ext-authz policy: the checks dial the release's own Service")

	markGatewayPodReady(t, r, "my-agent")
	require.NoError(t, r.Reconcile(ctx, agent))
	svc, err = r.client.CoreV1().Services(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "my-agent", svc.Spec.Selector[LabelPair])
	assert.Equal(t, before.Spec.ClusterIP, svc.Spec.ClusterIP)
	assert.Empty(t, svc.Annotations[annOwnerGatewayServed])
	assert.Equal(t, 10000, svc.Spec.Ports[0].TargetPort.IntValue())
	_, err = r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "an owner gateway no agent is left on is removed with its copy of the credentials")
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, ownerGatewayFilesName("platform", testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))

	// TEST_SCENARIO: the owner gateway's pod is still there, so its NetworkPolicies stay; with no agent on that gateway any more to ask for it, the rollout sweep finishes the removal once the pod is gone.
	ownerPolicies := []string{ownerGatewayName("platform", testOwner) + "-gateway-policy"}
	for _, policy := range ownerPolicies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, policy, metav1.GetOptions{})
		require.NoError(t, err, "%s stays while the owner gateway pod is there", policy)
	}
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	r.rollOwnerGateways(ctx)
	for _, policy := range ownerPolicies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, policy, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s goes once the pod is gone", policy)
	}
}

// TEST_SCENARIO: an owner whose configuration outgrows one ConfigMap after its agents moved is refused: its moved agents get their own gateways back and move back once those are ready, the same way as with the flag off, and the owner gateway goes once none is left on it, rather than serving them a configuration that no longer changes.
func TestOwnerGateway_RefusedOwnerMovesItsAgentsBack(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, agent := servedVMReconciler(t)
	r.ownerGatewayBudget = 1
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.False(t, r.ownerGatewayOn(testOwner))
	require.NoError(t, r.Reconcile(ctx, agent))
	_, err := r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "the refused agent's own gateway is rendered again")
	svc := getService(t, r, GatewayName("my-agent"))
	assert.Equal(t, ownerGatewayComponent, svc.Spec.Selector["app.kubernetes.io/component"], "the agent stays on its owner gateway until its own gateway is ready")

	markGatewayPodReady(t, r, "my-agent")
	require.NoError(t, r.Reconcile(ctx, agent))
	svc = getService(t, r, GatewayName("my-agent"))
	assert.Equal(t, "my-agent", svc.Spec.Selector[LabelPair])
	_, err = r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
}

// TEST_SCENARIO: a refusal is decided once for a set of agents and grants. A reconcile of the same owner with nothing changed does not render the whole configuration again, so it neither logs the refusal a second time nor spends the wide render; a second render there would be the wasted work and the log noise that a refused owner produced on every reconcile of every one of its agents.
func TestOwnerGateway_ARefusedOwnerIsNotRenderedAgainUntilItsAgentsChange(t *testing.T) {
	ctx := context.Background()
	r, _, agent := servedVMReconciler(t)
	captured := captureLog(t)
	r.ownerGatewayBudget = 1
	require.NoError(t, r.Reconcile(ctx, agent))
	require.False(t, r.ownerGatewayOn(testOwner))
	require.Len(t, captured.lines(ownerGatewayRefusalMessage), 1, "the refusal is decided once")
	wide := r.ownerGatewayWideRenders.Load()

	require.NoError(t, r.Reconcile(ctx, agent))
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, wide, r.ownerGatewayWideRenders.Load(), "a reconcile with nothing changed renders no wide configuration")
	assert.Len(t, captured.lines(ownerGatewayRefusalMessage), 1, "and so does not decide the refusal again")
}

// TEST_SCENARIO: the address a member answers on is rendered into the resolver's Corefile, so a gateway Service recreated at the same slot with a shorter address can bring an owner that was one byte past the budget back under it. The refusal sees the address, so it is re-decided instead of holding until something else moves.
func TestOwnerGateway_ARefusedOwnerIsReevaluatedWhenItsServiceAddressChanges(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	// TEST_SCENARIO: agent-b has not moved onto the owner gateway yet, which is what lets a refusal discard it and keep the served agent.
	ownerSecondAgent(t, r, "agent-b", "10.255.255.254", false)
	ownerTwoSigningSecrets(t, r)

	r.ownerGatewayBudget = 0
	for range 2 {
		_, err := r.ensureOwnerGateway(ctx, testOwner)
		require.NoError(t, err)
	}
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))

	// TEST_SCENARIO: three bytes short of the wide render, which the six bytes agent-b's shorter address frees.
	r.ownerGatewayBudget = secretSize(files) + ownerGatewayHeadroom - 3
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.False(t, r.ownerGatewayOn(testOwner), "both agents together are past the budget")

	svc := getService(t, r, GatewayName("agent-b"))
	require.NoError(t, r.client.CoreV1().Services(ns).Delete(ctx, svc.Name, metav1.DeleteOptions{}))
	svc.ResourceVersion, svc.Spec.ClusterIP = "", "10.9.4.3"
	_, err = r.client.CoreV1().Services(ns).Create(ctx, svc, metav1.CreateOptions{})
	require.NoError(t, err)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.True(t, r.ownerGatewayOn(testOwner), "the shorter address makes the same agents fit, so the owner is admitted at once")
}

// TEST_SCENARIO: the fingerprint cannot see everything a wide render is made of, such as repair state a migration pruned or reset, so it is not trusted forever: after the re-check interval the wide render is tried again even though nothing it sees changed, and a still-too-large owner is refused again rather than un-refused.
func TestOwnerGateway_ARefusedOwnerIsReevaluatedAfterTheInterval(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	// TEST_SCENARIO: agent-b has not moved onto the owner gateway yet, which is what lets a refusal discard it and keep the served agent.
	ownerSecondAgent(t, r, "agent-b", "10.255.255.254", false)
	ownerTwoSigningSecrets(t, r)
	now := time.Date(2026, 11, 9, 13, 0, 0, 0, time.UTC)
	r.clock = func() time.Time { return now }

	r.ownerGatewayBudget = 0
	for range 2 {
		_, err := r.ensureOwnerGateway(ctx, testOwner)
		require.NoError(t, err)
	}
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	r.ownerGatewayBudget = secretSize(files) + ownerGatewayHeadroom - 1
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.False(t, r.ownerGatewayOn(testOwner), "the wide render is past the budget")
	wide := r.ownerGatewayWideRenders.Load()

	now = now.Add(ownerGatewayRefusalRecheck - time.Second)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.Equal(t, wide, r.ownerGatewayWideRenders.Load(), "inside the interval a refused owner costs no wide render")

	now = now.Add(time.Second)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, wide+1, r.ownerGatewayWideRenders.Load(), "the interval passing re-decides the refusal")
	assert.False(t, r.ownerGatewayOn(testOwner), "still past the budget, so the refusal holds and is decided for another interval")

	now = now.Add(ownerGatewayRefusalRecheck - time.Second)
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, wide+1, r.ownerGatewayWideRenders.Load(), "the decision is good for a further interval")
}

// TEST_SCENARIO: the refusal is held against what the owner's agents render, not against the owner for good: an agent that pushed the configuration past one Secret leaves, the wide render fits again, and the owner gateway serves it once more.
func TestOwnerGateway_AnOwnerThatFitsAgainIsNoLongerRefused(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	// TEST_SCENARIO: agent-b has not moved onto the owner gateway yet, which is what lets a refusal discard it and keep the served agent.
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", false)
	ownerTwoSigningSecrets(t, r)

	// TEST_SCENARIO: both fit, which measures the wide render the budget is set below.
	r.ownerGatewayBudget = 0
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	require.Contains(t, files.Data, "platform-conn-two.aws-credentials", "both agents render to begin with")

	r.ownerGatewayBudget = secretSize(files) - 512
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	require.False(t, r.ownerGatewayOn(testOwner), "both agents together are past one Secret")

	deleteAgent(t, r, "agent-b")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.True(t, r.ownerGatewayOn(testOwner), "the agents that are left fit, so the owner is rendered wide and no longer refused")
}

func markGatewayPodReady(t *testing.T, r *AgentReconciler, agent string) {
	t.Helper()
	ctx, ns := context.Background(), "test-agents"
	ss, err := r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName(agent), metav1.GetOptions{})
	require.NoError(t, err)
	ss.Status = appsv1.StatefulSetStatus{ObservedGeneration: ss.Generation, UpdateRevision: "rev-1"}
	_, err = r.client.AppsV1().StatefulSets(ns).UpdateStatus(ctx, ss, metav1.UpdateOptions{})
	require.NoError(t, err)
	_, err = r.client.CoreV1().Pods(ns).Create(ctx, &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName(agent) + "-0", Namespace: ns, Labels: map[string]string{"controller-revision-hash": "rev-1"}},
		Status:     corev1.PodStatus{Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: EnvoyLeafSecretName(agent), Namespace: ns},
		Data:       map[string][]byte{"ca.crt": []byte("MITM-CA")},
	}, metav1.CreateOptions{})
	require.NoError(t, err, "a gateway pod starts only once its leaf is issued")
}

func moveBackGatewayService(t *testing.T, r *AgentReconciler, agent, owner string) {
	t.Helper()
	ctx, ns := context.Background(), "test-agents"
	gw := GatewayName(agent)
	if _, err := r.client.AppsV1().StatefulSets(ns).Get(ctx, gw, metav1.GetOptions{}); k8serrors.IsNotFound(err) {
		_, err = r.client.AppsV1().StatefulSets(ns).Create(ctx, &appsv1.StatefulSet{
			ObjectMeta: metav1.ObjectMeta{Name: gw, Namespace: ns},
			Status:     appsv1.StatefulSetStatus{UpdateRevision: "rev-1"},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	if _, err := r.client.CoreV1().Pods(ns).Get(ctx, gw+"-0", metav1.GetOptions{}); k8serrors.IsNotFound(err) {
		_, err = r.client.CoreV1().Pods(ns).Create(ctx, &corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: gw + "-0", Namespace: ns, Labels: map[string]string{"controller-revision-hash": "rev-1"}},
			Status:     corev1.PodStatus{Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	was := r.config.VM.Gateway.PerOwner
	r.config.VM.Gateway.PerOwner = false
	defer func() { r.config.VM.Gateway.PerOwner = was }()
	_, err := r.reconcileGatewayService(ctx, BuildGatewayService(agent, r.config, metav1.OwnerReference{}), owner)
	require.NoError(t, err)
}

// TEST_SCENARIO: an agent moving back to its own gateway keeps its slot, which belongs to the Service for the Service's lifetime, and gives up only the mark that puts it on the owner gateway.
func TestOwnerGateway_MoveBackKeepsTheSlot(t *testing.T) {
	r, _, _ := servedVMReconciler(t)
	svc := getService(t, r, GatewayName("my-agent"))
	require.Equal(t, "0", svc.Annotations[annOwnerGatewaySlot])
	require.Equal(t, ownerGatewayComponent, svc.Spec.Selector["app.kubernetes.io/component"])

	moveBackGatewayService(t, r, "my-agent", testOwner)

	svc = getService(t, r, GatewayName("my-agent"))
	assert.Equal(t, "my-agent", svc.Spec.Selector[LabelPair], "back on its own gateway")
	assert.Equal(t, r.config.EnvoyPort, svc.Spec.Ports[0].TargetPort.IntValue())
	assert.Empty(t, svc.Annotations[annOwnerGatewayServed])
	assert.Equal(t, "0", svc.Annotations[annOwnerGatewaySlot], "and still holding its slot")
	assert.Equal(t, testOwner, svc.Annotations[annOwnerGatewayOwner], "which names the owner it is held for")
}

// TEST_SCENARIO: the slot is held for the Service's whole lifetime: a moved-back Service keeps it after its agent is deleted, so a new agent of the owner does not take the port that Service could still forward to, and the slot is free again only once the Service is gone.
func TestOwnerGatewaySlot_HeldUntilTheServiceIsGone(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	moveBackGatewayService(t, r, "my-agent", testOwner)
	deleteAgent(t, r, "my-agent")
	ownerSecondAgent(t, r, "agent-new", "10.96.42.43", false)
	updateService(t, r, GatewayName("agent-new"), func(svc *corev1.Service) { svc.Annotations = map[string]string{} })

	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	svc := getService(t, r, GatewayName("agent-new"))
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.Equal(t, "1", svc.Annotations[annOwnerGatewaySlot], "the moved-back Service of the deleted agent still holds slot 0")
	assert.True(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(1)))
	assert.False(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(0)), "the new agent's listener is not on the port that Service could still forward to")

	require.NoError(t, r.client.CoreV1().Services(ns).Delete(ctx, GatewayName("my-agent"), metav1.DeleteOptions{}))
	ownerSecondAgent(t, r, "agent-three", "10.96.42.44", false)
	updateService(t, r, GatewayName("agent-three"), func(svc *corev1.Service) { svc.Annotations = map[string]string{} })
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	third := getService(t, r, GatewayName("agent-three"))
	assert.Equal(t, "0", third.Annotations[annOwnerGatewaySlot], "the slot is free once the Service that held it is gone")
}

// TEST_SCENARIO: a Service an older controller put on its owner gateway carries a slot and the mark that it is served, but not the owner. Its first reconcile after the upgrade, with its own gateway already ready, moves it back before any owner render sees it, and that render skips it from then on because the mark is gone. Unless the move back records the owner, the slot is invisible to allocation once its agent is deleted. The retained sibling holds slot 1, so the new agent must land on slot 2.
func TestOwnerGateway_LegacyMoveBackRecordsTheOwnerAndSlot(t *testing.T) {
	ctx := context.Background()
	r, _, agent := servedVMReconciler(t)
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", true)
	r.config.VM.Gateway.PerOwner = false
	require.NoError(t, r.Reconcile(ctx, agent))
	updateService(t, r, GatewayName("my-agent"), func(legacy *corev1.Service) {
		legacy.Annotations = map[string]string{annOwnerGatewaySlot: "0", annOwnerGatewayServed: "true"}
	})

	markGatewayPodReady(t, r, "my-agent")
	require.NoError(t, r.Reconcile(ctx, agent))

	svc := getService(t, r, GatewayName("my-agent"))
	require.Equal(t, "my-agent", svc.Spec.Selector[LabelPair], "back on its own gateway")
	assert.Equal(t, "0", svc.Annotations[annOwnerGatewaySlot], "the slot it held")
	assert.Equal(t, testOwner, svc.Annotations[annOwnerGatewayOwner], "recorded by the move back, not by a render that skips it from now on")

	deleteAgent(t, r, "my-agent")
	ownerSecondAgent(t, r, "agent-new", "10.96.42.44", false)
	updateService(t, r, GatewayName("agent-new"), func(svc *corev1.Service) { svc.Annotations = map[string]string{} })
	r.config.VM.Gateway.PerOwner = true
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	fresh := getService(t, r, GatewayName("agent-new"))
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.NotEqual(t, "0", fresh.Annotations[annOwnerGatewaySlot], "the moved-back Service of the deleted agent still holds slot 0")
	assert.True(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(2)))
	assert.False(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(0)), "the new agent's listener is not on the port that Service could still forward to")
}

// TEST_SCENARIO: a move back interrupted under an older controller left the Service selecting the owner gateway on the port of slot 0 with no annotations at all. The ordinary sync replaces that selector, so the port is the only record of the slot: it must be written down with the owner before the selector changes, or a new agent of the owner takes slot 0.
func TestOwnerGateway_InterruptedMoveBackRecordsTheOwnerAndSlot(t *testing.T) {
	ctx := context.Background()
	r, _, agent := servedVMReconciler(t)
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", true)
	updateService(t, r, GatewayName("my-agent"), func(svc *corev1.Service) { svc.Annotations = map[string]string{} })
	svc := getService(t, r, GatewayName("my-agent"))
	require.Equal(t, ownerGatewayComponent, svc.Spec.Selector["app.kubernetes.io/component"])
	require.Equal(t, ownerGatewayProxyPort(0), svc.Spec.Ports[0].TargetPort.IntValue())

	r.config.VM.Gateway.PerOwner = false
	require.NoError(t, r.Reconcile(ctx, agent))

	svc = getService(t, r, GatewayName("my-agent"))
	require.Equal(t, "my-agent", svc.Spec.Selector[LabelPair], "the ordinary sync replaced the selector it held")
	assert.Equal(t, "0", svc.Annotations[annOwnerGatewaySlot], "the slot its port mapped")
	assert.Equal(t, testOwner, svc.Annotations[annOwnerGatewayOwner], "and the owner the selector named")

	deleteAgent(t, r, "my-agent")
	ownerSecondAgent(t, r, "agent-new", "10.96.42.44", false)
	updateService(t, r, GatewayName("agent-new"), func(svc *corev1.Service) { svc.Annotations = map[string]string{} })
	r.config.VM.Gateway.PerOwner = true
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	fresh := getService(t, r, GatewayName("agent-new"))
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.NotEqual(t, "0", fresh.Annotations[annOwnerGatewaySlot], "the Service of the deleted agent still maps slot 0")
	assert.True(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(2)))
	assert.False(t, containsListenerOn(t, string(files.Data[ownerGatewayLDSKey]), "agent-new", ownerGatewayProxyPort(0)), "the new agent's listener is not on the port that Service still maps")
}

// TEST_SCENARIO: a share of a fleet that shrinks can be smaller than the number of gateways still mid-roll, so every broken gateway would wait on the others for a corrective template change that never comes. A gateway already mid-roll takes the change in the place it holds.
func TestOwnerGateway_AMidRollGatewayTakesACorrectiveChangeWhenTheFleetShrinks(t *testing.T) {
	ctx := context.Background()
	r, _ := setupReconciler(t, agentCR())
	r.config.VM = config.VMConfig{Gateway: config.VMGateway{PerOwner: true}, Runner: config.VMRunnerSpec{Rollout: config.VMRunnerRollout{MaxConcurrent: 1, MaxConcurrentPercent: 50}}}
	owners := []string{"owner-a", "owner-b", "owner-c", "owner-d", "owner-e"}
	for _, owner := range owners {
		_, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(owner, r.config, nil, 1))
		require.NoError(t, err)
	}
	awakeAgentOf(t, r, owners...)
	r.config.EnvoyImage = "envoy:next"
	r.rollOwnerGateways(ctx)

	var broken, idle []string
	for _, owner := range owners {
		dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName("platform", owner), metav1.GetOptions{})
		require.NoError(t, err)
		if dep.Spec.Template.Spec.Containers[0].Image == "envoy:next" {
			broken = append(broken, owner)
		} else {
			idle = append(idle, owner)
		}
	}
	require.Len(t, broken, 3, "half of five rounds up to three, and their pods never became ready")
	for _, owner := range idle {
		require.NoError(t, r.client.AppsV1().Deployments(r.config.Namespace).Delete(ctx, ownerGatewayName("platform", owner), metav1.DeleteOptions{}))
	}
	old := time.Now().Add(-time.Hour)
	for _, owner := range broken {
		dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName("platform", owner), metav1.GetOptions{})
		require.NoError(t, err)
		metav1.SetMetaDataAnnotation(&dep.ObjectMeta, annRunnerRolledAt, old.UTC().Format(time.RFC3339))
		_, err = r.client.AppsV1().Deployments(r.config.Namespace).Update(ctx, dep, metav1.UpdateOptions{})
		require.NoError(t, err)
	}

	r.config.EnvoyImage = "envoy:next-again"
	r.rollOwnerGateways(ctx)

	for _, owner := range broken {
		dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName("platform", owner), metav1.GetOptions{})
		require.NoError(t, err)
		assert.Equal(t, "envoy:next-again", dep.Spec.Template.Spec.Containers[0].Image, "a gateway mid-roll takes the change in the place it holds, where a share of a shrunken fleet would hold all three back")
	}
}

// TEST_SCENARIO: one Secret holds a gateway's files and the credentials its chains sign with, and the resolver container reads one file of it. It is handed a volume of its own that projects that key alone, so a process in that container cannot read a signing key from its filesystem, and the gateway's own volume still carries everything.
func TestOwnerGateway_TheResolverCannotReadTheCredentials(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	ctx, ns := context.Background(), "test-agents"
	require.NoError(t, r.Reconcile(ctx, agent))
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	volumes := map[string]corev1.Volume{}
	for _, volume := range dep.Spec.Template.Spec.Volumes {
		volumes[volume.Name] = volume
	}
	var resolver, gateway []corev1.VolumeMount
	for _, container := range dep.Spec.Template.Spec.Containers {
		switch container.Name {
		case "machine-dns":
			resolver = container.VolumeMounts
		case "envoy":
			gateway = container.VolumeMounts
		}
	}
	require.Len(t, resolver, 1, "the resolver mounts one volume")
	projected := volumes[resolver[0].Name]
	require.NotNil(t, projected.Secret)
	assert.Equal(t, []corev1.KeyToPath{{Key: machineDNSCorefileKey, Path: machineDNSCorefileKey}}, projected.Secret.Items, "that mounts the Corefile alone")
	for _, mount := range gateway {
		if mount.MountPath == envoyBootstrapMount {
			assert.Empty(t, volumes[mount.Name].Secret.Items, "the gateway mounts the whole Secret")
		}
	}
}

// TEST_SCENARIO: the startup rollout sweep is the only reconcile an owner whose agents all sleep gets, and it used to move an old-layout Deployment onto a files Secret nothing had written yet, so the new pod waited on a mount that did not exist while it held the roll budget for every other owner. The sweep renders the gateway now, so the Secret exists before the template that mounts it, and an owner whose combined files are past the limit is refused there too, which leaves its old Deployment and the objects its pod mounts alone.
func TestOwnerGatewaySweep_RendersTheFilesBeforeTheTemplate(t *testing.T) {
	ctx := context.Background()
	name, ns := ownerGatewayName("platform", testOwner), "test-agents"
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Gateway.PerOwner = true
	_, err := r.client.AppsV1().Deployments(ns).Create(ctx, &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns, Labels: map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: testOwner}},
		Spec: appsv1.DeploymentSpec{Template: corev1.PodTemplateSpec{Spec: corev1.PodSpec{Volumes: []corev1.Volume{
			{Name: "config", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: name}}}},
		}}}},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	r.rollOwnerGateways(ctx)

	// TEST_SCENARIO: the files Secret is written first, so the template that mounts it can pull its pod.
	created := false
	for _, action := range r.client.(*fake.Clientset).Actions() {
		verb, resource := action.GetVerb(), action.GetResource().Resource
		if resource == "secrets" && verb == "create" {
			created = true
		}
		if resource == "deployments" && verb == "update" {
			require.True(t, created, "the Deployment moved to a Secret before that Secret existed")
		}
	}
	require.True(t, created, "the sweep wrote the files")
}

// TEST_SCENARIO: an owner whose old ConfigMap and credentials Secret fit their own limits but whose one Secret does not is refused, and the sweep must not move its Deployment onto files it cannot have: its agents keep the pod that serves them until each moves back.
func TestOwnerGatewaySweep_ARefusedOwnerIsNotRolled(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	name, ns := ownerGatewayName("platform", testOwner), "test-agents"
	r.ownerGatewayBudget = 1
	before := len(r.client.(*fake.Clientset).Actions())

	r.rollOwnerGateways(ctx)

	writes := 0
	for _, action := range r.client.(*fake.Clientset).Actions()[before:] {
		verb, resource := action.GetVerb(), action.GetResource().Resource
		if resource == "deployments" && verb == "update" {
			writes++
		}
		if resource == "secrets" && (verb == "update" || verb == "create") {
			writes++
		}
	}
	assert.Zero(t, writes, "a refused owner is rolled onto nothing and written nothing, so its state cannot advance either")
	r.rollOwnerGateways(ctx)
	again := 0
	for _, action := range r.client.(*fake.Clientset).Actions()[before:] {
		verb, resource := action.GetVerb(), action.GetResource().Resource
		if (resource == "deployments" || resource == "secrets") && (verb == "update" || verb == "create") {
			again++
		}
	}
	assert.Zero(t, again, "and a second sweep adds nothing, so refusals do not accumulate")
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.NotEmpty(t, dep.Spec.Template.Spec.Volumes, "and the Deployment that serves its agents is still there")
}

// TEST_SCENARIO: the rollout sweep runs in a goroutine before the agent informer starts, and its cache reads as an owner with no agents until it lists. The sweep used to render on that answer, which rewrites a serving owner's files as an empty set of listeners — the agent's Service still selects that pod. A sweep that cannot read agents yet does nothing at all.
func TestOwnerGatewaySweep_AnUnsyncedCacheIsNotAnEmptyOwner(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	before := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	require.Contains(t, string(before.Data[ownerGatewayLDSKey]), "agent_egress_my-agent")

	r.WithAgentCache(cache.NewGenericLister(cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}), AgentsGVR.GroupResource()))
	r.WithAgentCacheSynced(func() bool { return false })
	r.rollOwnerGateways(ctx)

	after := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	assert.Equal(t, before.Data, after.Data, "a sweep that has not read the owner's agents writes nothing")
	assert.NotEmpty(t, resourcesOf(t, string(after.Data[ownerGatewayLDSKey])), "the serving listener is still in its files")
	svc := getService(t, r, GatewayName("my-agent"))
	assert.Equal(t, "true", svc.Annotations[annOwnerGatewayServed], "and the agent's Service still selects the gateway it serves from")
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	assert.ErrorIs(t, err, errAgentCacheUnsynced, "a render on an unread cache is refused, never written")
}

// TEST_SCENARIO: an owner whose last state could not be read is not an owner with no state. Treating the failed read as a baseline makes every key the pod already has look like an arrival, which rebuilds every listener; the render waits for a successful read instead, and a Secret that is genuinely absent is the only baseline.
func TestOwnerGatewayRepairPlan_AFailedSeedIsRetriedNotGuessed(t *testing.T) {
	ctx := context.Background()
	cfg := bootstrapTestCfg
	key := "platform-conn-cos.aws-credentials"
	existing := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: ownerGatewayName(cfg.ReleaseName, testOwner), Namespace: cfg.Namespace}, Data: map[string][]byte{key: []byte("dummy")}}
	r := &AgentReconciler{config: cfg, client: fake.NewSimpleClientset(existing)}
	client := r.client.(*fake.Clientset)
	failed := false
	client.PrependReactor("get", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
		if failed {
			return false, nil, nil
		}
		failed = true
		return true, nil, k8serrors.NewServiceUnavailable("one transient read failure")
	})

	r.seedOwnerGatewayOffers(ctx, testOwner)
	assert.False(t, r.ownerGatewaySeeded(testOwner), "a read that failed leaves the state unknown")

	r.seedOwnerGatewayOffers(ctx, testOwner)
	assert.True(t, r.ownerGatewaySeeded(testOwner), "the next read answers")
	assert.Empty(t, r.ownerGatewayOwesRepair(testOwner, map[string][]string{"my-agent": {key}}, []string{"my-agent"}), "and a Secret with no recorded arrival owes nothing")
}

// TEST_SCENARIO: the state the Secret carries is the live one: one small entry per member that names a credential, pruned to the members the applied render serves, so an owner that has cycled through many credentials carries nothing about the ones it retired.
func TestOwnerGatewayRepairPlan_TheNoteIsTheLiveStateNotItsHistory(t *testing.T) {
	cos, other := "platform-conn-cos.aws-credentials", "platform-conn-other.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)

	r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": {cos}}, nil, time.Now()).adopt(set)
	r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": {other}}, nil, time.Now()).adopt(set)
	last := r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": {other}}, nil, time.Now())
	assert.NotContains(t, last.regenerated(), cos, "the retired credential is not written back")
	assert.Contains(t, last.regenerated(), "my-agent", "the member that still names one is")
}

// TEST_SCENARIO: the epoch is a fact about one agent's own credential key set, so it reaches that agent's health body and nothing else: the outer listener of a settled sibling keeps the revision it had.
func TestRenderOwnerGateway_AnEpochMovesOnlyItsOwnAgentsRevision(t *testing.T) {
	agents := ownerTestAgents()
	plain, err := renderOwnerGateway(agents, bootstrapTestCfg, nil)
	require.NoError(t, err)
	arrived, err := renderOwnerGateway(agents, bootstrapTestCfg, &ownerGatewayRepairPlan{agents: map[string]*ownerGatewayRepair{"agent-a": {Arrived: 1}}})
	require.NoError(t, err)
	assert.NotEqual(t, plain.Revisions["agent-a"], arrived.Revisions["agent-a"], "the agent whose key set moved answers a revision of this epoch")
	assert.Equal(t, plain.Revisions["agent-b"], arrived.Revisions["agent-b"], "and its sibling answers the one it always did")

	resource := func(doc, name string) string {
		for _, res := range resourcesOf(t, doc) {
			if res["name"] == name {
				raw, err := yaml.Marshal(res)
				require.NoError(t, err)
				return string(raw)
			}
		}
		t.Fatalf("no resource %s", name)
		return ""
	}
	assert.Equal(t, resource(plain.LDS, "agent_egress_agent-b"), resource(arrived.LDS, "agent_egress_agent-b"), "the settled sibling's outer listener is byte-identical")
}

// TEST_SCENARIO: the epoch belongs to the health answer only. A repair moves the internal listener's generation and the health revision stays where it was, so a repair does not re-arm the offer that decided it and the owner settles.
func TestRenderOwnerGateway_ARepairLeavesTheHealthRevisionAlone(t *testing.T) {
	agents := ownerTestAgents()
	before, err := renderOwnerGateway(agents, bootstrapTestCfg, &ownerGatewayRepairPlan{agents: map[string]*ownerGatewayRepair{"agent-a": {Arrived: 1, Repaired: 0}}})
	require.NoError(t, err)
	after, err := renderOwnerGateway(agents, bootstrapTestCfg, &ownerGatewayRepairPlan{agents: map[string]*ownerGatewayRepair{"agent-a": {Arrived: 1, Repaired: 1}}})
	require.NoError(t, err)
	assert.Equal(t, before.Revisions["agent-a"], after.Revisions["agent-a"], "the answer a repair is gated on survives the repair")
	assert.NotEqual(t, before.LDS, after.LDS, "and the internal listener it rebuilds does not")
}

// TEST_SCENARIO: an unchanged restart resumes the debt a settled owner left. The state is the Secret's own annotation, so the first render after a restart reads the same two numbers and writes nothing for a change that never happened.
func TestOwnerGatewayRepairPlan_AnUnchangedRestartResumesTheStateItLeft(t *testing.T) {
	ctx := context.Background()
	cfg := bootstrapTestCfg
	key := "platform-conn-cos.aws-credentials"
	raw, err := json.Marshal(ownerGatewayGenerations{Seq: 1, Agents: map[string]*ownerGatewayRepair{"my-agent": {Arrived: 1, Repaired: 1, Keys: ownerGatewayKeyDigest([]string{key})}}})
	require.NoError(t, err)
	existing := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: ownerGatewayName(cfg.ReleaseName, testOwner), Namespace: cfg.Namespace, Annotations: map[string]string{annOwnerRegenerated: string(raw)}},
		Data:       map[string][]byte{key: []byte("dummy"), ownerGatewayLDSKey: []byte("{}")},
	}
	r := &AgentReconciler{config: cfg, client: fake.NewSimpleClientset(existing)}
	r.seedOwnerGatewayOffers(ctx, testOwner)
	held := map[string][]string{"my-agent": {key}}
	plan := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	assert.Equal(t, 1, plan.arrivedOf("my-agent"), "the epoch it arrived at is the one the Secret records")
	assert.Equal(t, 1, plan.generation("my-agent"), "and so is the rebuild it was given")
	assert.False(t, plan.arrivals, "so the restart sees no arrival")
	assert.Empty(t, r.ownerGatewayOwesRepair(testOwner, held, []string{"my-agent"}), "and owes nothing")
}

// TEST_SCENARIO: an arrival that was published but not yet repaired survives a restart. The debt is two numbers on the Secret, so the restarted controller knows a repair is owed instead of reading the key as a settled baseline — which a key set alone cannot tell it.
func TestOwnerGatewayRepairPlan_ARestartKeepsAPendingRepair(t *testing.T) {
	ctx := context.Background()
	cfg := bootstrapTestCfg
	old, fresh := "platform-conn-old.aws-credentials", "platform-conn-new.aws-credentials"
	raw, err := json.Marshal(ownerGatewayGenerations{Seq: 2, Agents: map[string]*ownerGatewayRepair{"my-agent": {Arrived: 2, Repaired: 1, Keys: ownerGatewayKeyDigest([]string{old, fresh})}}})
	require.NoError(t, err)
	existing := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: ownerGatewayName(cfg.ReleaseName, testOwner), Namespace: cfg.Namespace, Annotations: map[string]string{annOwnerRegenerated: string(raw)}},
		Data:       map[string][]byte{old: []byte("dummy"), fresh: []byte("dummy"), ownerGatewayLDSKey: []byte("{}")},
	}
	r := &AgentReconciler{config: cfg, client: fake.NewSimpleClientset(existing)}
	r.seedOwnerGatewayOffers(ctx, testOwner)
	held := map[string][]string{"my-agent": {old, fresh}}
	assert.Equal(t, []string{"my-agent"}, r.ownerGatewayOwesRepair(testOwner, held, []string{"my-agent"}), "the restarted controller still owes the repair")

	plan := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	assert.Equal(t, 2, plan.arrivedOf("my-agent"), "at the epoch the arrival opened")
	assert.Equal(t, 1, plan.generation("my-agent"), "and the listener still carries the rebuild of the epoch before it")
	assert.False(t, plan.arrivals, "the key set is the one the Secret records, so this render is no new arrival")
}

// TEST_SCENARIO: an owner whose applied Secret carries no credential file is an owner with an empty baseline, not an owner that has never published. Its next key is a real arrival, so the agent granted it is rebuilt after the write that published it. Reading the empty set as "no Secret" is what made the first grant to an owner with no Connections unrecoverable.
func TestOwnerGatewayRepairPlan_TheFirstKeyOnAnEmptyOwnerIsAnArrival(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": {}}, nil, time.Now()).adopt(set)

	first := r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": {cos}}, nil, time.Now())
	assert.True(t, first.arrivals, "so the first key it ever gets is an arrival")
	assert.Equal(t, 1, first.arrivedOf("my-agent"))
	assert.Zero(t, first.generation("my-agent"), "whose own write repairs nothing")
}

// TEST_SCENARIO: revoking every key and granting one back is an arrival too. The empty set is a state the Secret really carried, so the key that returns is not a baseline, and the listener that dropped it is rebuilt for it.
func TestOwnerGatewayRepairPlan_RevokingEveryKeyThenGrantingOneIsAnArrival(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	held := map[string][]string{"my-agent": {cos}}
	r.ownerGatewayRepairPlan(testOwner, held, map[string]string{"my-agent": "rev-1"}, time.Now()).adopt(set)

	r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": {}}, nil, time.Now()).adopt(set)

	returned := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	assert.True(t, returned.arrivals, "so the return is a new arrival, not a settled baseline")
	assert.Equal(t, 2, returned.arrivedOf("my-agent"))
	assert.Zero(t, returned.generation("my-agent"))
}

// TEST_SCENARIO: the repair state lives in an annotation, so a write that changes only that annotation must still reach the cluster: skipping it would adopt in memory a state the Secret never carried, and a restart would read the older one.
func TestOwnerGateway_AnAnnotationOnlyChangeIsWritten(t *testing.T) {
	ctx := context.Background()
	cfg := bootstrapTestCfg
	name := ownerGatewayName(cfg.ReleaseName, testOwner)
	r := &AgentReconciler{config: cfg, client: fake.NewSimpleClientset(&corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: cfg.Namespace, Annotations: map[string]string{annOwnerRegenerated: "old"}},
		Data:       map[string][]byte{ownerGatewayLDSKey: []byte("{}")},
	})}
	desired := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: cfg.Namespace, Annotations: map[string]string{annOwnerRegenerated: "new"}},
		Data:       map[string][]byte{ownerGatewayLDSKey: []byte("{}")},
	}
	require.NoError(t, r.applyOwnerGatewayFiles(ctx, desired))
	stored, err := r.client.CoreV1().Secrets(cfg.Namespace).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "new", stored.Annotations[annOwnerRegenerated], "the annotation-only change reached the cluster")
}

// TEST_SCENARIO: the receipt is only evidence about the arrival when the revision it answers is the one rendered at that arrival. The revision encodes the arrival epoch, and the epoch the controller recorded beside it is what says so; when the two disagree — the revision in memory is not the one this arrival was rendered at — the debt stays rather than being spent on an answer about an older rendering.
func TestOwnerGatewayRepairPlan_AReceiptMustBeForTheArrivalsOwnEpoch(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	held := map[string][]string{"my-agent": {cos}}

	start := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	start.adopt(set)
	// TEST_SCENARIO: the revision the pod answered was rendered at epoch 0, before this arrival; the agent's own key set then moved to epoch 1 and that write was applied, so no new arrival is detected. Only the epoch recorded beside the revision stands between this answer and the debt.
	r.ownerGatewayRevisions.Store("my-agent", "rev-old-epoch")
	r.ownerGatewayEpochs.Store("my-agent", 0)
	r.ownerGatewayAnswered.Store("my-agent", "rev-old-epoch")
	set.mu.Lock()
	set.agents["my-agent"].Arrived = 1
	set.mu.Unlock()

	plan := r.ownerGatewayRepairPlan(testOwner, held, map[string]string{"my-agent": "rev-old-epoch"}, time.Now())
	require.False(t, plan.arrivals, "the key set has not moved, so this is no arrival")
	require.Equal(t, "rev-old-epoch", r.ownerGatewayRevisionOf("my-agent"), "and the pod did answer the revision in memory")
	assert.Zero(t, plan.generation("my-agent"), "but that revision was not rendered at this arrival, so the debt stays")
	assert.True(t, plan.agents["my-agent"].Repaired < plan.agents["my-agent"].Arrived)
}

// TEST_SCENARIO: grants a Connection to the test agent through the dynamic client, so the reconciler reads it as it would any other grant.
func grantConnectionToAgent(t *testing.T, r *AgentReconciler, connection string) *apiv1.Agent {
	t.Helper()
	return grantConnectionTo(t, r, "my-agent", connection)
}

// TEST_SCENARIO: the same grant, to whichever agent the test names.
func grantConnectionTo(t *testing.T, r *AgentReconciler, agent, connection string) *apiv1.Agent {
	t.Helper()
	live, err := r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Get(context.Background(), agent, metav1.GetOptions{})
	require.NoError(t, err)
	granted, err := FromCacheObject[apiv1.Agent](live)
	require.NoError(t, err)
	granted.Spec.GrantedConnectionIDs = append(granted.Spec.GrantedConnectionIDs, connection)
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(granted)
	require.NoError(t, err)
	_, err = r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Update(context.Background(), &unstructured.Unstructured{Object: raw}, metav1.UpdateOptions{})
	require.NoError(t, err)
	return granted
}

// TEST_SCENARIO: an agent whose key set leaves the render keeps no state in it. A partial refusal applies one agent's files and discards another's; the plan is built from the retained membership, so the discarded agent takes no arrival epoch and writes no repair entry into the Secret, which is work that was never rendered there.
func TestOwnerGateway_APartialRefusalForgetsTheDiscardedMember(t *testing.T) {
	r, _, _ := servedVMReconciler(t)
	held := map[string][]string{
		"my-agent": {"platform-conn-cos.aws-credentials"},
		"agent-b":  {"platform-conn-two.aws-credentials"},
	}
	set := r.ownerGatewayOffersFor(testOwner)
	all := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	all.adopt(set)
	require.Contains(t, all.agents, "agent-b")

	// TEST_SCENARIO: the next render serves only one of them, so the other's files are discarded and its state goes with them.
	served := memberKeys(held, []string{"my-agent"})
	refused := r.ownerGatewayRepairPlan(testOwner, served, nil, time.Now())
	assert.NotContains(t, refused.agents, "agent-b", "an agent whose files were discarded holds no state in the render that discarded them")
	assert.Empty(t, refused.arrivedOf("agent-b"))
	assert.False(t, refused.arrivals)
}

// TEST_SCENARIO: a key set that moves and comes back is only a change if the agent's own set is what is compared. Two agents share one owner Secret; the owner-wide union of keys is unchanged when a key moves between them, so an implementation that hashed that union would rebuild neither, and both listeners would stay built on the pathname that moved.
func TestOwnerGatewayRepairPlan_AKeyMovingBetweenAgentsIsAnArrivalForBoth(t *testing.T) {
	shared, other := "platform-conn-shared.aws-credentials", "platform-conn-other.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	before := map[string][]string{"my-agent": {shared}, "agent-b": {other}}
	initial := r.ownerGatewayRepairPlan(testOwner, before, nil, time.Now())
	initial.adopt(set)

	// TEST_SCENARIO: the same two keys are published, so the owner's own key union does not move, and each agent's set does.
	after := map[string][]string{"my-agent": {other}, "agent-b": {shared}}
	moved := r.ownerGatewayRepairPlan(testOwner, after, nil, time.Now())
	assert.Greater(t, moved.arrivedOf("my-agent"), initial.arrivedOf("my-agent"), "the agent lost one key and gained another")
	assert.Greater(t, moved.arrivedOf("agent-b"), initial.arrivedOf("agent-b"), "and so did its sibling, even though the Secret's key set is the same")
	assert.NotEqual(t, moved.arrivedOf("my-agent"), moved.arrivedOf("agent-b"), "each arrival takes its own epoch")
}

// TEST_SCENARIO: a member whose grant is gone takes its state with it, so the annotation stays bounded by the members the owner actually serves. The departed entry is the one thing an absent member must not leave behind.
func TestOwnerGateway_AStatePrunesTheMembersItNoLongerServes(t *testing.T) {
	r, _, _ := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	cos := "platform-conn-cos.aws-credentials"
	both := map[string][]string{"my-agent": {cos}, "agent-b": {cos}}
	r.ownerGatewayRepairPlan(testOwner, both, nil, time.Now()).adopt(set)

	gone := r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": {cos}}, nil, time.Now())
	assert.NotContains(t, gone.agents, "agent-b", "a member the owner no longer serves is not carried forward")
	var state ownerGatewayGenerations
	require.NoError(t, json.Unmarshal([]byte(gone.regenerated()), &state))
	assert.NotContains(t, state.Agents, "agent-b")
}

// TEST_SCENARIO: the whole render asks for a receipt before it decides, so a debt is looked at while the pod that owes it is still the only one. The plan is built with whatever that probe returned, which is nothing when the probe could not be made, so no debt is settled on evidence this render did not gather.
func TestOwnerGateway_ARenderTakesItsReceiptFromTheProbe(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = "test-agents"
	_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	// TEST_SCENARIO: the agent owes a repair, and the pod answers its revision, so the render settles it in the write it makes.
	set := r.ownerGatewayOffersFor(testOwner)
	set.mu.Lock()
	set.agents["my-agent"].Repaired = 0
	set.mu.Unlock()
	require.Equal(t, []string{"my-agent"}, r.ownerGatewayOwesRepair(testOwner, map[string][]string{"my-agent": {"platform-conn-cos.aws-credentials"}}, []string{"my-agent"}))

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Empty(t, r.ownerGatewayOwesRepair(testOwner, map[string][]string{"my-agent": {"platform-conn-cos.aws-credentials"}}, []string{"my-agent"}), "the render took the receipt and spent the debt")

	// TEST_SCENARIO: a pod that does not answer leaves the same debt owed, since no receipt was taken.
	set.mu.Lock()
	set.agents["my-agent"].Repaired = 0
	set.mu.Unlock()
	r.ownerProbeClient = &http.Client{Transport: &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("refused") }}}
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, []string{"my-agent"}, r.ownerGatewayOwesRepair(testOwner, map[string][]string{"my-agent": {"platform-conn-cos.aws-credentials"}}, []string{"my-agent"}), "an unanswered debt stays owed")
}

// TEST_SCENARIO: an owner whose Secret carries no repair state yet is a baseline, not a set of arrivals. That is every owner on the upgrade from the single-volume layout, and its pods roll onto fresh mounts anyway, so rebuilding every listener would drain streams for a change that has not happened. The next render records the baseline, and only a key set that moves after that is an arrival.
func TestOwnerGateway_AFreshOwnerStartsFromItsBaseline(t *testing.T) {
	ctx := context.Background()
	cfg := bootstrapTestCfg
	key, second := "platform-conn-cos.aws-credentials", "platform-conn-two.aws-credentials"
	existing := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: ownerGatewayName(cfg.ReleaseName, testOwner), Namespace: cfg.Namespace},
		Data:       map[string][]byte{key: []byte("dummy"), ownerGatewayLDSKey: []byte("{}")},
	}
	r := &AgentReconciler{config: cfg, client: fake.NewSimpleClientset(existing)}
	r.seedOwnerGatewayOffers(ctx, testOwner)
	held := map[string][]string{"my-agent": {key}}

	// TEST_SCENARIO: a Secret with a key and no state is an upgrade, so its agent takes no arrival.
	baseline := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	assert.False(t, baseline.arrivals, "an owner with no recorded state is a baseline, so its existing key is no arrival")
	assert.Zero(t, baseline.arrivedOf("my-agent"), "and its epoch stays zero")
	assert.Zero(t, baseline.generation("my-agent"), "so nothing is rebuilt for it")
	assert.Empty(t, r.ownerGatewayOwesRepair(testOwner, held, []string{"my-agent"}))
	baseline.adopt(r.ownerGatewayOffersFor(testOwner))

	// TEST_SCENARIO: once that baseline is written, a key set that moves is an arrival again.
	held["my-agent"] = []string{key, second}
	moved := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())
	assert.True(t, moved.arrivals, "a key set that moves after the baseline is an arrival")
	assert.Equal(t, 1, moved.arrivedOf("my-agent"))
}

// TEST_SCENARIO: the repair state goes into an annotation beside a Secret that is already near its own budget, and Kubernetes bounds every annotation of an object at 256 KiB independently of the data. Storing each member's credential file names would grow with the grant and pass the data check while the object becomes unwritable; a fixed digest does not.
func TestOwnerGateway_TheRepairStateStaysASmallAnnotation(t *testing.T) {
	cos := "platform-conn-cos.aws-credentials"
	r, _, _ := servedVMReconciler(t)
	held := map[string][]string{"my-agent": {cos}}
	plan := r.ownerGatewayRepairPlan(testOwner, held, nil, time.Now())

	var many []string
	for i := range 3000 {
		many = append(many, fmt.Sprintf("platform-conn-%04d.aws-credentials", i))
	}
	wide := r.ownerGatewayRepairPlan(testOwner, map[string][]string{"my-agent": many}, nil, time.Now())

	assert.Less(t, len(wide.regenerated()), 2048, "3000 credential files must not put their names in the annotation")
	assert.Less(t, len(wide.regenerated()), len(fmt.Sprintf("%q", many))/100, "the state does not scale with the names it describes")
	assert.NotEmpty(t, plan.regenerated())
}

// TEST_SCENARIO: a gateway that answers its current revision is not therefore ready when it still owes a repair: the answer proves the pod read the files, not that it rebuilt the provider it could not build. Reporting ready would hide the one state where traffic is unsigned on a gateway that looks healthy.
func TestOwnerGateway_PendingRepairIsNotReady(t *testing.T) {
	ctx := context.Background()
	r, _, agent := servedVMReconciler(t)
	set := r.ownerGatewayOffersFor(testOwner)
	s := signingSecret("platform-conn-cos", "cos", "s3.example.cloud")
	s.Namespace = "test-agents"
	_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, &s, metav1.CreateOptions{})
	require.NoError(t, err)
	grantConnectionToAgent(t, r, "cos")
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	svc := getService(t, r, GatewayName("my-agent"))
	require.Equal(t, "true", svc.Annotations[annOwnerGatewayServed], "the agent is served by its owner gateway")
	// TEST_SCENARIO: the arrival that grant made is repaid, and the gateway is ready for the agent.
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	ready, reason, msg := r.gatewayReadiness(ctx, agent)
	require.True(t, ready, "a settled gateway is ready: %s %s", reason, msg)

	// TEST_SCENARIO: the same current listener, with an unpaid arrival on it.
	set.mu.Lock()
	set.agents["my-agent"].Arrived = set.agents["my-agent"].Repaired + 1
	set.mu.Unlock()
	ready, reason, msg = r.gatewayReadiness(ctx, agent)
	assert.False(t, ready, "a gateway still owing a repair for this agent is not ready for it")
	assert.Equal(t, apiv1.ReasonOwnerGatewayListenerStale, reason)
	assert.Contains(t, msg, "credentials")
}

// TEST_SCENARIO: one awake, served agent for each of these owners, which is what keeps their gateways at one replica when a sweep renders them: a gateway whose owner has no agent left is one no roll should hold a place for.
func awakeAgentOf(t *testing.T, r *AgentReconciler, owners ...string) {
	t.Helper()
	ctx := context.Background()
	for i, owner := range owners {
		name := "agent-" + owner
		agent := vmAgentCR()
		agent.Name, agent.Labels = name, map[string]string{envoyOwnerLabel: owner}
		u, err := agentToUnstructured(agent)
		require.NoError(t, err)
		_, err = r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Create(ctx, u, metav1.CreateOptions{})
		require.NoError(t, err)
		_, err = r.client.CoreV1().Services("test-agents").Create(ctx, &corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Name: GatewayName(name), Namespace: "test-agents", Labels: map[string]string{LabelRole: RoleGateway, LabelAgent: name},
				Annotations: map[string]string{annOwnerGatewayServed: "true", annDesiredUp: "true"}},
			Spec: corev1.ServiceSpec{ClusterIP: fmt.Sprintf("10.96.0.%d", 10+i), Ports: []corev1.ServicePort{{Port: 10000}}},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
}

// TEST_SCENARIO: a second vm agent of the same owner, with the Service its gateway serves from, so an owner render has two members to keep or discard.
func ownerSecondAgent(t *testing.T, r *AgentReconciler, name, clusterIP string, served bool) {
	t.Helper()
	ctx := context.Background()
	second := vmAgentCR()
	second.Name, second.Labels = name, map[string]string{envoyOwnerLabel: testOwner}
	u, err := agentToUnstructured(second)
	require.NoError(t, err)
	_, err = r.dynamic.Resource(AgentsGVR).Namespace("test-agents").Create(ctx, u, metav1.CreateOptions{})
	require.NoError(t, err)
	annotations := map[string]string{annOwnerGatewaySlot: "1"}
	if served {
		annotations[annOwnerGatewayServed] = "true"
	}
	_, err = r.client.CoreV1().Services("test-agents").Create(ctx, &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: GatewayName(name), Namespace: "test-agents", Labels: map[string]string{LabelRole: RoleGateway, LabelAgent: name}, Annotations: annotations},
		Spec:       corev1.ServiceSpec{ClusterIP: clusterIP, Ports: []corev1.ServicePort{{Port: 10000}}},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
}

// TEST_SCENARIO: two signing Connections of one owner, each naming its own host, so both agents project a credential file of their own.
func ownerTwoSigningSecrets(t *testing.T, r *AgentReconciler) {
	t.Helper()
	ctx := context.Background()
	for name, host := range map[string]string{"platform-conn-cos": "s3.example.cloud", "platform-conn-two": "two.example.cloud"} {
		s := signingSecret(name, strings.TrimPrefix(name, "platform-conn-"), host)
		s.Namespace = "test-agents"
		_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, &s, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	grantConnectionToAgent(t, r, "cos")
	grantConnectionTo(t, r, "agent-b", "two")
}

// TEST_SCENARIO: the retained-membership filter is a rule of the render itself, not of the planner it feeds. Two agents of one owner both name credentials; when the owner is refused one of them, the applied Secret carries neither that agent's file nor any state for it. The check drives production `ensureOwnerGateway` at two budgets, not the planner directly.
func TestOwnerGateway_ARefusedMemberLeavesNoStateInTheRender(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	// TEST_SCENARIO: agent-b has not moved onto the owner gateway yet, which is what lets a refusal discard it and keep the served agent.
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", false)
	ownerTwoSigningSecrets(t, r)

	// TEST_SCENARIO: both fit, so both are rendered and both hold state.
	r.ownerGatewayBudget = 0
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	require.Contains(t, files.Data, "platform-conn-two.aws-credentials", "both agents are rendered to begin with")
	var before ownerGatewayGenerations
	require.NoError(t, json.Unmarshal([]byte(files.Annotations[annOwnerRegenerated]), &before))
	require.Contains(t, before.Agents, "agent-b")

	// TEST_SCENARIO: then only one fits, so the production render discards the other's files.
	r.ownerGatewayBudget = secretSize(files) - 512
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	files = getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	require.NotContains(t, files.Data, "platform-conn-two.aws-credentials", "the refused agent's credential is not written")
	require.Contains(t, files.Data, "platform-conn-cos.aws-credentials", "the served agent's is")
	var after ownerGatewayGenerations
	require.NoError(t, json.Unmarshal([]byte(files.Annotations[annOwnerRegenerated]), &after))
	assert.NotContains(t, after.Agents, "agent-b", "a member whose files the render discarded holds no state in it")
	assert.Contains(t, after.Agents, "my-agent")
}

// TEST_SCENARIO: the render probes the members that owe a repair and no others, which is a rule of `ensureOwnerGateway` and not of the helper it calls. One agent has settled and its sibling owes, and the render must ask only the owing agent's port.
func TestOwnerGateway_ARenderProbesOnlyTheOwingAgent(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", true)
	ownerTwoSigningSecrets(t, r)
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)

	// TEST_SCENARIO: my-agent's arrival is repaid, and agent-b's is not.
	set := r.ownerGatewayOffersFor(testOwner)
	set.mu.Lock()
	set.agents["my-agent"].Repaired = set.agents["my-agent"].Arrived
	set.agents["agent-b"].Repaired = set.agents["agent-b"].Arrived - 1
	set.mu.Unlock()
	held := map[string][]string{
		"my-agent": {"platform-conn-cos.aws-credentials"},
		"agent-b":  {"platform-conn-two.aws-credentials"},
	}
	require.Equal(t, []string{"agent-b"}, r.ownerGatewayOwesRepair(testOwner, held, []string{"my-agent", "agent-b"}))

	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		asked = append(asked, req.Host)
		_, _ = w.Write([]byte(""))
	}))
	t.Cleanup(srv.Close)
	r.ownerProbeClient = &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}}}
	two := signingSecret("platform-conn-two", "two", "s3.example.cloud")
	two.Namespace, two.Labels = "test-agents", map[string]string{envoyOwnerLabel: testOwner}
	require.NotEmpty(t, memberCredentialKeys(ownerGatewayMember{slot: 1, secrets: []corev1.Secret{two}}, testOwner))

	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, []string{"10.42.0.9:" + strconv.Itoa(ownerGatewayProxyPort(1))}, asked, "the render asks the owing agent's port and not its settled sibling's")
}

// TEST_SCENARIO: a pod that drops probes costs a render one probe timeout, not one per owing member: a first wake renders twice before its own gateway is applied, and probing its owing siblings one after another took it past its wake deadline. An answer that does come within that deadline is still the receipt, and a member whose probe hung stays owed.
func TestOwnerGateway_ARenderProbesItsOwingMembersTogether(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", true)
	ownerTwoSigningSecrets(t, r)
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	held := map[string][]string{
		"my-agent": {"platform-conn-cos.aws-credentials"},
		"agent-b":  {"platform-conn-two.aws-credentials"},
	}
	owe := func() {
		t.Helper()
		set := r.ownerGatewayOffersFor(testOwner)
		set.mu.Lock()
		set.agents["my-agent"].Repaired = 0
		set.agents["agent-b"].Repaired = 0
		set.mu.Unlock()
		require.Equal(t, []string{"agent-b", "my-agent"}, r.ownerGatewayOwesRepair(testOwner, held, []string{"agent-b", "my-agent"}))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(r.ownerGatewayRevisionOf("my-agent")))
	}))
	t.Cleanup(srv.Close)
	probeHangs := func(answering int) {
		r.ownerProbeClient = &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if strings.HasSuffix(addr, ":"+strconv.Itoa(answering)) {
				return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
			}
			<-ctx.Done()
			return nil, ctx.Err()
		}}}
	}

	owe()
	probeHangs(-1)
	start := time.Now()
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Less(t, time.Since(start), 3*time.Second, "two hanging probes share one 2 s deadline")
	assert.Equal(t, []string{"agent-b", "my-agent"}, r.ownerGatewayOwesRepair(testOwner, held, []string{"agent-b", "my-agent"}), "an unanswered debt stays owed")

	// TEST_SCENARIO: my-agent's port answers while agent-b's hangs, so only my-agent's debt is settled.
	owe()
	probeHangs(ownerGatewayProxyPort(0))
	_, err = r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.Equal(t, []string{"agent-b"}, r.ownerGatewayOwesRepair(testOwner, held, []string{"agent-b", "my-agent"}))
}

// TEST_SCENARIO: the DELETE calls one step sends, on the typed and the dynamic client together, as resource/name.
func deletesSent(t *testing.T, r *AgentReconciler, step func()) []string {
	t.Helper()
	client := r.client.(*fake.Clientset)
	dynamic := r.dynamic.(interface {
		Actions() []k8stesting.Action
		ClearActions()
	})
	client.ClearActions()
	dynamic.ClearActions()
	step()
	var sent []string
	for _, action := range append(client.Actions(), dynamic.Actions()...) {
		if del, ok := action.(k8stesting.DeleteAction); ok {
			sent = append(sent, del.GetResource().Resource+"/"+del.GetName())
		}
	}
	return sent
}

// TEST_SCENARIO: a moved agent's own gateway deletes stop once two passes a quiet period apart have found nothing, rather than running on every reconcile. A leaf Secret that cert-manager writes back after the delete, from an issuance already in flight, is found by the next pass however late it comes, and that starts the count again. A delete that fails is sent again, and a reconcile that puts the own gateway back (the owner gateway turned off) lets the next move remove it again, so a skipped delete never leaves a gateway that was written after it.
func TestOwnerGateway_AMovedAgentsOwnGatewayDeletesStopOnceQuiet(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, agent := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	reconcile := func() { require.NoError(t, r.Reconcile(ctx, agent)) }
	ownGateway := "statefulsets/" + GatewayName("my-agent")

	// TEST_SCENARIO: a controller restart forgets the mark, so the deletes run again until two passes a quiet period apart find nothing.
	r.ownGatewayGone.Delete("my-agent")
	assert.Len(t, filterPrefix(deletesSent(t, r, reconcile), "my-agent"), 8, "the first reconcile sends all eight")
	assert.Empty(t, filterPrefix(deletesSent(t, r, reconcile), "my-agent"), "inside the quiet period they are not sent again")

	_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: EnvoyLeafSecretName("my-agent"), Namespace: ns}}, metav1.CreateOptions{})
	require.NoError(t, err, "cert-manager writes the leaf back from an issuance in flight")
	// TEST_SCENARIO: the next reconcile comes long after the quiet period, as a drift resync does, and still finds the late leaf.
	now = now.Add(5 * time.Minute)
	assert.Contains(t, deletesSent(t, r, reconcile), "secrets/"+EnvoyLeafSecretName("my-agent"))
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, EnvoyLeafSecretName("my-agent"), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "the late leaf is removed")

	assert.Len(t, filterPrefix(deletesSent(t, r, reconcile), "my-agent"), 8, "the first pass that finds nothing starts the quiet period")
	now = now.Add(gatewayDeletesQuiet - time.Second)
	assert.Empty(t, filterPrefix(deletesSent(t, r, reconcile), "my-agent"), "inside the quiet period nothing is sent")
	now = now.Add(time.Second)
	assert.Len(t, filterPrefix(deletesSent(t, r, reconcile), "my-agent"), 8, "a pass at its end confirms it")
	assert.Empty(t, filterPrefix(deletesSent(t, r, reconcile), "my-agent"), "after that nothing is sent")

	// TEST_SCENARIO: a queued issuance reading a stale cache writes the leaf after the deletes stopped; the confirming pass after the recheck interval removes it, and the pass after that sends nothing again.
	_, err = r.client.CoreV1().Secrets(ns).Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: EnvoyLeafSecretName("my-agent"), Namespace: ns}}, metav1.CreateOptions{})
	require.NoError(t, err)
	now = now.Add(gatewayDeletesRecheck - time.Second)
	assert.Empty(t, filterPrefix(deletesSent(t, r, reconcile), "my-agent"), "inside the recheck interval nothing is sent")
	now = now.Add(time.Second)
	assert.Contains(t, deletesSent(t, r, reconcile), "secrets/"+EnvoyLeafSecretName("my-agent"), "the recheck finds the late leaf")
	_, err = r.client.CoreV1().Secrets(ns).Get(ctx, EnvoyLeafSecretName("my-agent"), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))

	r.ownGatewayGone.Delete("my-agent")
	failed := false
	r.client.(*fake.Clientset).PrependReactor("delete", "statefulsets", func(k8stesting.Action) (bool, runtime.Object, error) {
		if failed {
			return false, nil, nil
		}
		failed = true
		return true, nil, errors.New("apiserver unavailable")
	})
	reconcile()
	now = now.Add(gatewayDeletesQuiet)
	assert.Contains(t, deletesSent(t, r, reconcile), ownGateway, "a delete that failed is sent again")

	now = now.Add(gatewayDeletesQuiet)
	r.config.VM.Gateway.PerOwner = false
	reconcile()
	_, err = r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "with the owner gateway off the own gateway is written again")
	r.config.VM.Gateway.PerOwner = true
	assert.Contains(t, deletesSent(t, r, reconcile), ownGateway, "and the next move removes it again")
	_, err = r.client.AppsV1().StatefulSets(ns).Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
}

// TEST_SCENARIO: a refused owner with no agent on its owner gateway has that gateway deleted, and the deletes stop once two passes a quiet period apart have found nothing. An owner admitted again gets its gateway written, and refused again with nobody on it, has it deleted again, so the mark never hides a gateway written after it.
func TestOwnerGateway_ARefusedOwnersGatewayDeletesStopOnceQuiet(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	now := time.Now()
	r.clock = func() time.Time { return now }
	deployment := "deployments/" + ownerGatewayName("platform", testOwner)
	render := func() {
		_, err := r.ensureOwnerGateway(ctx, testOwner)
		require.NoError(t, err)
	}
	moveBack := func() {
		moveBackGatewayService(t, r, "my-agent", testOwner)
	}
	moveBack()
	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}), "the fake client has no garbage collector to remove the Deployment's pod")

	r.ownerGatewayBudget = 1
	assert.Len(t, deletesSent(t, r, render), 8, "the refusal removes the owner gateway")
	require.False(t, r.ownerGatewayOn(testOwner))
	assert.Len(t, deletesSent(t, r, render), 8, "the first pass that finds nothing starts the quiet period")
	now = now.Add(gatewayDeletesQuiet - time.Second)
	assert.Empty(t, deletesSent(t, r, render), "inside the quiet period nothing is sent")
	now = now.Add(time.Second)
	assert.Len(t, deletesSent(t, r, render), 8, "a pass at its end confirms it")
	assert.Empty(t, deletesSent(t, r, render), "after that nothing is sent")

	r.ownerGatewayBudget = 0
	render()
	require.True(t, r.ownerGatewayOn(testOwner))
	_, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	require.NoError(t, err, "an admitted owner gets its gateway written again")

	moveBack()
	r.ownerGatewayBudget = 1
	assert.Contains(t, deletesSent(t, r, render), deployment, "refused again, the gateway written since is deleted")
	_, err = r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName("platform", testOwner), metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err))
}

// TEST_SCENARIO: a connection whose token is refreshed rewrites its Secret with a new version but the same size, which cannot change whether the owner fits one Secret, so the refusal holds; a value of another length can, so it is decided again.
func TestOwnerGateway_ARefusalSurvivesATokenRewriteOfTheSameLength(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	// TEST_SCENARIO: agent-b has not moved onto the owner gateway yet, which is what lets a refusal discard it and keep the served agent.
	ownerSecondAgent(t, r, "agent-b", "10.96.42.43", false)
	ownerTwoSigningSecrets(t, r)
	render := func() {
		_, err := r.ensureOwnerGateway(ctx, testOwner)
		require.NoError(t, err)
	}
	r.ownerGatewayBudget = 0
	render()
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	r.ownerGatewayBudget = secretSize(files) + ownerGatewayHeadroom - 1
	render()
	require.False(t, r.ownerGatewayOn(testOwner), "both agents together are past the budget")
	wide := r.ownerGatewayWideRenders.Load()

	rewrite := func(value string) {
		s := getSecret(t, r, "platform-conn-two")
		s.Data["secret_access_key"] = []byte(value)
		s.ResourceVersion += "1"
		_, err := r.client.CoreV1().Secrets(ns).Update(ctx, s, metav1.UpdateOptions{})
		require.NoError(t, err)
	}
	rewrite("not-a-real-secreT")
	render()
	assert.Equal(t, wide, r.ownerGatewayWideRenders.Load(), "a rewrite of the same length keeps the refusal")

	rewrite("a-longer-not-a-real-secret")
	render()
	assert.Equal(t, wide+1, r.ownerGatewayWideRenders.Load(), "a value of another length decides the refusal again")
}

// TEST_SCENARIO: a refused wide render is discarded, so its plan must not requeue the agents it named. zz-agent is not on the owner gateway and its listener never answers, so only the wide render's plan owes it an offer. Its repair debt is probed at the listener recheck interval whichever render is kept, so only the plan's requeues, which never fall on that interval, are counted; it sorts after my-agent, so the credential refresh, which requeues the first member, does not name it either.
func TestOwnerGateway_ARefusedWideRenderRequeuesNoAgent(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	ownerSecondAgent(t, r, "zz-agent", "10.96.42.43", false)
	for name, host := range map[string]string{"platform-conn-cos": "s3.example.cloud", "platform-conn-two": "two.example.cloud"} {
		s := signingSecret(name, strings.TrimPrefix(name, "platform-conn-"), host)
		s.Namespace = ns
		_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &s, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	grantConnectionToAgent(t, r, "cos")
	grantConnectionTo(t, r, "zz-agent", "two")
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	r.clock = func() time.Time { return now }
	var requeued []string
	r.requeue = func(name string, after time.Duration) {
		if after != ownerListenerRecheck {
			requeued = append(requeued, name)
		}
	}
	render := func() {
		_, err := r.ensureOwnerGateway(ctx, testOwner)
		require.NoError(t, err)
	}

	r.ownerGatewayBudget = 0
	render()
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	now = now.Add(time.Minute)
	requeued = nil
	render()
	require.Contains(t, requeued, "zz-agent", "an admitted owner's plan requeues zz-agent for the offer its listener has not answered")

	now = now.Add(time.Minute)
	requeued = nil
	r.ownerGatewayBudget = secretSize(files) + ownerGatewayHeadroom - 1
	render()
	require.False(t, r.ownerGatewayOn(testOwner))
	assert.NotContains(t, requeued, "zz-agent", "the refused render's plan is discarded with it")
}

// TEST_SCENARIO: a refused owner renders only the agents still on its owner gateway, so an agent off it is never waited on for that gateway: neither the credential sync's follow-up nor a repair probe requeues it, even when it still carries a debt from before the refusal. aa-agent sorts first, so it was the carrier the follow-up picked, and its debt made every render probe a listener the refused owner never renders, on the 2-second recheck.
func TestOwnerGateway_ARefusedOwnerNeverWaitsOnAnAgentOffItsGateway(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	ownerSecondAgent(t, r, "aa-agent", "10.96.42.43", false)
	for name, host := range map[string]string{"platform-conn-cos": "s3.example.cloud", "platform-conn-two": "two.example.cloud"} {
		s := signingSecret(name, strings.TrimPrefix(name, "platform-conn-"), host)
		s.Namespace = ns
		_, err := r.client.CoreV1().Secrets(ns).Create(ctx, &s, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	grantConnectionToAgent(t, r, "cos")
	grantConnectionTo(t, r, "aa-agent", "two")
	now := time.Date(2026, 12, 2, 13, 45, 0, 0, time.UTC)
	r.clock = func() time.Time { return now }
	var requeued []string
	r.requeue = func(name string, after time.Duration) {
		requeued = append(requeued, fmt.Sprintf("%s after %s", name, after))
	}
	render := func() {
		_, err := r.ensureOwnerGateway(ctx, testOwner)
		require.NoError(t, err)
	}
	probe := r.ownerProbeClient.Transport.(*http.Transport)
	dial, probed := probe.DialContext, map[string]int{}
	probe.DisableKeepAlives = true
	probe.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		probed[addr]++
		return dial(ctx, network, addr)
	}
	aaListener := net.JoinHostPort("10.42.0.9", strconv.Itoa(ownerGatewayProxyPort(1)))

	r.ownerGatewayBudget = 0
	render()
	files := getSecret(t, r, ownerGatewayFilesName("platform", testOwner))
	r.ownerGatewayBudget = secretSize(files) + ownerGatewayHeadroom - 1
	set := r.ownerGatewayOffersFor(testOwner)
	owe := func() {
		set.mu.Lock()
		set.agents["aa-agent"] = &ownerGatewayRepair{Arrived: 2, Repaired: 1, Keys: ownerGatewayKeyDigest([]string{"platform-conn-two.aws-credentials"})}
		set.mu.Unlock()
	}
	owe()
	now = now.Add(time.Minute)
	requeued = nil
	clear(probed)
	render()
	require.False(t, r.ownerGatewayOn(testOwner))
	require.Positive(t, probed[aaListener], "the wide render this pass tries serves aa-agent, so its debt is probed")
	for _, q := range requeued {
		assert.NotContains(t, q, "aa-agent", "the refusing pass probed aa-agent for the wide render it then discarded, and requeues it for nothing")
	}
	assert.Contains(t, requeued, "my-agent after 5s", "the refusal changes the owner's credentials, and the sync's follow-up goes to an agent the gateway still renders")

	owe()
	requeued = nil
	clear(probed)
	for range 5 {
		now = now.Add(3 * time.Second)
		render()
	}
	for _, q := range requeued {
		assert.NotContains(t, q, "aa-agent", "the refused owner does not render aa-agent, so nothing on it is awaited")
	}
	assert.Zero(t, probed[aaListener], "while the refusal holds, aa-agent's listener is never asked for")

	// TEST_SCENARIO: an agent the refused owner still serves keeps its recheck: with a second pod no receipt is taken, so its debt is asked again.
	surging := ownerGatewayPod("10.42.0.10")
	surging.Name = "owner-gw-2"
	_, err := r.client.CoreV1().Pods(ns).Create(ctx, surging, metav1.CreateOptions{})
	require.NoError(t, err)
	set.mu.Lock()
	set.agents["my-agent"].Arrived = set.agents["my-agent"].Repaired + 1
	set.mu.Unlock()
	requeued = nil
	now = now.Add(3 * time.Second)
	render()
	assert.Contains(t, requeued, fmt.Sprintf("my-agent after %s", ownerListenerRecheck))
}

// TEST_SCENARIO: reconciling an unchanged gateway Service reads it once and writes nothing; when a concurrent write races between read and update, the conflict retry re-reads and recomputes from the newer live Service rather than applying a decision made against the older version.
func TestOwnerGateway_ReconcileGatewayServiceSingleGetAndConflictRecompute(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	client := r.client.(*fake.Clientset)
	desired := BuildGatewayService("my-agent", r.config, metav1.OwnerReference{})

	client.ClearActions()
	live, err := r.reconcileGatewayService(ctx, desired, testOwner)
	require.NoError(t, err)
	assert.Equal(t, "true", live.Annotations[annOwnerGatewayServed])
	assert.Equal(t, 1, countActions(client.Actions(), "get", "services"), "unchanged served gateway Service makes one live GET")
	assert.Zero(t, countActions(client.Actions(), "update", "services"), "unchanged served gateway Service writes nothing")

	gw := GatewayName("my-agent")
	_, err = r.client.AppsV1().StatefulSets(ns).Create(ctx, &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{Name: gw, Namespace: ns},
		Status:     appsv1.StatefulSetStatus{UpdateRevision: "rev-1"},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	_, err = r.client.CoreV1().Pods(ns).Create(ctx, &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: gw + "-0", Namespace: ns, Labels: map[string]string{"controller-revision-hash": "rev-1"}},
		Status:     corev1.PodStatus{Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	conflicted := false
	client.PrependReactor("update", "services", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if conflicted {
			return false, nil, nil
		}
		conflicted = true
		stored, err := client.Tracker().Get(corev1.SchemeGroupVersion.WithResource("services"), ns, gw)
		require.NoError(t, err)
		concurrent := stored.(*corev1.Service).DeepCopy()
		concurrent.ResourceVersion = "2"
		concurrent.Annotations["concurrent-writer"] = "kept"
		concurrent.Annotations[annOwnerGatewaySlot] = "4"
		require.NoError(t, client.Tracker().Update(corev1.SchemeGroupVersion.WithResource("services"), concurrent, ns))
		return true, nil, k8serrors.NewConflict(corev1.Resource("services"), gw, errors.New("concurrent update"))
	})

	r.config.VM.Gateway.PerOwner = false
	moved, err := r.reconcileGatewayService(ctx, desired, testOwner)
	require.NoError(t, err)
	assert.True(t, conflicted, "conflict path was exercised")
	assert.Equal(t, "my-agent", moved.Spec.Selector[LabelPair], "moved back to own gateway")
	assert.Empty(t, moved.Annotations[annOwnerGatewayServed])
	assert.Empty(t, moved.Annotations[annDesiredUp])
	assert.Equal(t, testOwner, moved.Annotations[annOwnerGatewayOwner])
	assert.Equal(t, "4", moved.Annotations[annOwnerGatewaySlot], "recomputed from the newer live Service")
	assert.Equal(t, "kept", moved.Annotations["concurrent-writer"], "preserved the concurrent annotation")
}

// TEST_SCENARIO: a Service already served by an owner gateway must not be rerouted onto an unready per-agent gateway when reconciled with an empty owner label and PerOwner disabled; reconcileGatewayService refuses the write and leaves the Service untouched.
func TestOwnerGateway_ReconcileGatewayServiceRefusesEmptyOwnerWhenServed(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	client := r.client.(*fake.Clientset)
	r.config.VM.Gateway.PerOwner = false

	before := getService(t, r, GatewayName("my-agent")).DeepCopy()
	require.Equal(t, "true", before.Annotations[annOwnerGatewayServed])
	require.Equal(t, ownerGatewayComponent, before.Spec.Selector["app.kubernetes.io/component"])

	client.ClearActions()
	live, err := r.reconcileGatewayService(ctx, BuildGatewayService("my-agent", r.config, metav1.OwnerReference{}), "")
	require.Error(t, err)
	assert.Nil(t, live)
	assert.Equal(t, 1, countActions(client.Actions(), "get", "services"))
	assert.Zero(t, countActions(client.Actions(), "update", "services"), "served Service must not be updated when owner is empty")

	after := getService(t, r, GatewayName("my-agent"))
	assert.Equal(t, before, after, "served Service stays untouched")
}

func filterPrefix(sent []string, agent string) []string {
	var out []string
	for _, s := range sent {
		if _, name, _ := strings.Cut(s, "/"); strings.HasPrefix(name, agent) {
			out = append(out, s)
		}
	}
	return out
}

// TEST_SCENARIO: a moved agent's own gateway removes its NetworkPolicies only once its pod is gone. While the pod is still terminating the policies stay and the agent is asked again soon; the first pass after the pod is gone removes them.
func TestOwnerGateway_AMovedAgentsOwnGatewayPoliciesGoAfterItsPod(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	var requeued []string
	r.requeue = func(name string, after time.Duration) {
		if after == gatewayPodGoneRecheck {
			requeued = append(requeued, name)
		}
	}
	policies := []string{"my-agent-gateway-policy", "my-agent-gateway-ingress", "my-agent-gateway-egress"}
	for _, name := range policies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Create(ctx, &networkingv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns}}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	now := metav1.Now()
	_, err := r.client.CoreV1().Pods(ns).Create(ctx, &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: GatewayName("my-agent") + "-0", Namespace: ns, DeletionTimestamp: &now}}, metav1.CreateOptions{})
	require.NoError(t, err)
	r.ownGatewayGone.Delete("my-agent")

	r.deleteOwnGateway(ctx, "my-agent")
	for _, name := range policies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, name, metav1.GetOptions{})
		assert.NoError(t, err, "%s stays while the gateway pod is terminating", name)
	}
	assert.Equal(t, []string{"my-agent"}, requeued)

	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, GatewayName("my-agent")+"-0", metav1.DeleteOptions{}))
	r.deleteOwnGateway(ctx, "my-agent")
	for _, name := range policies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, name, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s goes once the pod is gone", name)
	}
}

// TEST_SCENARIO: an owner gateway's removal deletes its NetworkPolicies only once no pod of it, and no ReplicaSet that could start one, is left, and every other delete is confirmed, and reports itself incomplete until then.
func TestOwnerGateway_RemovalDeletesPoliciesAfterThePods(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	name := ownerGatewayName(r.config.ReleaseName, testOwner)
	policies := []string{name + "-gateway-policy", name + "-ingress", name + "-gateway-egress"}
	for _, policy := range policies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Create(ctx, &networkingv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Name: policy, Namespace: ns}}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	policiesLeft := func() (left int) {
		for _, policy := range policies {
			if _, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, policy, metav1.GetOptions{}); err == nil {
				left++
			}
		}
		return left
	}

	failing := true
	r.client.(*fake.Clientset).PrependReactor("delete", "deployments", func(k8stesting.Action) (bool, runtime.Object, error) {
		if failing {
			return true, nil, errors.New("apiserver unavailable")
		}
		return false, nil, nil
	})
	_, complete := r.deleteOwnerGateway(ctx, testOwner)
	assert.False(t, complete)
	assert.Equal(t, 3, policiesLeft(), "a failed Deployment delete keeps the policies")

	failing = false
	terminating, deleted := ownerGatewayPod("10.0.0.9"), metav1.Now()
	terminating.DeletionTimestamp = &deleted
	_, err := r.client.CoreV1().Pods(ns).Create(ctx, terminating, metav1.CreateOptions{})
	require.NoError(t, err)
	_, complete = r.deleteOwnerGateway(ctx, testOwner)
	assert.False(t, complete, "a pod is still terminating")
	assert.Equal(t, 3, policiesLeft(), "the policies stay while a pod is left")

	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	_, err = r.client.AppsV1().ReplicaSets(ns).Create(ctx, &appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "owner-gw", Namespace: ns, Labels: terminating.Labels}}, metav1.CreateOptions{})
	require.NoError(t, err)
	_, complete = r.deleteOwnerGateway(ctx, testOwner)
	assert.False(t, complete, "the ReplicaSet the garbage collector has not removed yet can still start a pod")
	assert.Equal(t, 3, policiesLeft())

	require.NoError(t, r.client.AppsV1().ReplicaSets(ns).Delete(ctx, "owner-gw", metav1.DeleteOptions{}))
	secretFails := true
	r.client.(*fake.Clientset).PrependReactor("delete", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
		if secretFails {
			return true, nil, errors.New("apiserver unavailable")
		}
		return false, nil, nil
	})
	_, complete = r.deleteOwnerGateway(ctx, testOwner)
	assert.False(t, complete)
	assert.Equal(t, 3, policiesLeft(), "a failed delete keeps the policies, which name the owner for the next pass")

	secretFails = false
	_, complete = r.deleteOwnerGateway(ctx, testOwner)
	assert.True(t, complete)
	assert.Zero(t, policiesLeft(), "the policies go once no pod is left")
}

// TEST_SCENARIO: the owner's last agent is deleted while its owner gateway teardown waits for the pod, and nothing in memory survives a restart: the NetworkPolicies, left without a Deployment, name the owner to the rollout sweep, which keeps them while the pod terminates, removes them once it is gone, and never writes the gateway back.
func TestOwnerGateway_TheRolloutSweepFinishesATeardownFromItsPolicies(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	r.config.VM.Gateway.PerOwner = true
	deleteAgent(t, r, "my-agent")
	name := ownerGatewayName(r.config.ReleaseName, testOwner)
	policies := []string{name + "-gateway-policy", name + "-ingress", name + "-gateway-egress"}
	for _, policy := range policies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Create(ctx, &networkingv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Name: policy, Namespace: ns, Labels: ownerGatewayLabels(r.config.ReleaseName, testOwner)}}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	terminating, deleted := ownerGatewayPod("10.0.0.9"), metav1.Now()
	terminating.DeletionTimestamp = &deleted
	_, err := r.client.CoreV1().Pods(ns).Create(ctx, terminating, metav1.CreateOptions{})
	require.NoError(t, err)

	r.rollOwnerGateways(ctx)
	for _, policy := range policies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, policy, metav1.GetOptions{})
		assert.NoError(t, err, "%s stays while the pod terminates", policy)
	}

	require.NoError(t, r.client.CoreV1().Pods(ns).Delete(ctx, "owner-gw-1", metav1.DeleteOptions{}))
	r.rollOwnerGateways(ctx)
	for _, policy := range policies {
		_, err := r.client.NetworkingV1().NetworkPolicies(ns).Get(ctx, policy, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s goes once the pod is gone", policy)
	}
	_, err = r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	assert.True(t, k8serrors.IsNotFound(err), "the sweep never writes the gateway back")
}

// TEST_SCENARIO: an owner gateway carried an ingress policy and an egress policy until they were merged into one, so the merged policy must select the owner gateway's pods alone, keep both rule sets, and carry the policy types that enforce both.
func TestTheMergedOwnerGatewayPolicyCarriesBothDirections(t *testing.T) {
	np := buildOwnerGatewayPolicy(testOwner, testConfig, nil)
	name := ownerGatewayName(testConfig.ReleaseName, testOwner)

	assert.Equal(t, name+"-gateway-policy", np.Name)
	assert.Equal(t, map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: testOwner}, np.Spec.PodSelector.MatchLabels)
	assert.Equal(t, []networkingv1.PolicyType{networkingv1.PolicyTypeIngress, networkingv1.PolicyTypeEgress}, np.Spec.PolicyTypes)
	assert.NotEmpty(t, np.Spec.Ingress, "the owner's runner, the controller's probe and the mesh probe are still admitted")
	assert.NotEmpty(t, np.Spec.Egress, "the destinations the owner gateway dials")
}

// TEST_SCENARIO: an owner gateway still carries the two NetworkPolicies it had before the merge. The merged one must be created before either legacy one goes: a legacy policy removed first leaves the owner gateway pod unisolated in its direction.
func TestTheMergedOwnerGatewayPolicyIsCreatedBeforeTheLegacyOnesGo(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	client := r.client.(*fake.Clientset)
	name, merged := ownerGatewayName(r.config.ReleaseName, testOwner), ownerGatewayName(r.config.ReleaseName, testOwner)+"-gateway-policy"
	require.NoError(t, client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, merged, metav1.DeleteOptions{}))
	for _, legacy := range []string{name + "-ingress", name + "-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(ns).Create(ctx, &networkingv1.NetworkPolicy{
			ObjectMeta: metav1.ObjectMeta{Name: legacy, Namespace: ns},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}

	client.ClearActions()
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	assert.True(t, createdBeforeTheNetworkPolicyDeletes(t, client, merged), "the merged policy is created")
	for _, legacy := range []string{name + "-ingress", name + "-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(ns).Get(ctx, legacy, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s is removed once the merged policy is applied", legacy)
	}
}

// TEST_SCENARIO: the legacy pair is all an owner gateway has until the merged policy lands, so an apply that fails must leave both in place rather than remove them.
func TestAFailedOwnerGatewayPolicyLeavesTheLegacyOnesInPlace(t *testing.T) {
	ctx, ns := context.Background(), "test-agents"
	r, _, _ := servedVMReconciler(t)
	client := r.client.(*fake.Clientset)
	name := ownerGatewayName(r.config.ReleaseName, testOwner)
	require.NoError(t, client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, name+"-gateway-policy", metav1.DeleteOptions{}))
	for _, legacy := range []string{name + "-ingress", name + "-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(ns).Create(ctx, &networkingv1.NetworkPolicy{
			ObjectMeta: metav1.ObjectMeta{Name: legacy, Namespace: ns},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	client.PrependReactor("create", "networkpolicies", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("apiserver unavailable")
	})

	client.ClearActions()
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	assert.Error(t, err)
	for _, action := range client.Actions() {
		if del, ok := action.(k8stesting.DeleteAction); ok {
			assert.NotEqual(t, "networkpolicies", del.GetResource().Resource, "no legacy policy is deleted after a failed apply")
		}
	}
	for _, legacy := range []string{name + "-ingress", name + "-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(ns).Get(ctx, legacy, metav1.GetOptions{})
		assert.NoError(t, err, "%s stays", legacy)
	}
}

// TEST_SCENARIO: an owner gateway reconciled while it carries no legacy policy must send no delete at all, so a settled owner costs no write for the migration that already ran.
func TestASettledOwnerGatewayReconcileDeletesNoLegacyPolicy(t *testing.T) {
	ctx := context.Background()
	r, _, _ := servedVMReconciler(t)
	client := r.client.(*fake.Clientset)

	client.ClearActions()
	_, err := r.ensureOwnerGateway(ctx, testOwner)
	require.NoError(t, err)
	for _, action := range client.Actions() {
		if del, ok := action.(k8stesting.DeleteAction); ok {
			assert.NotEqual(t, "networkpolicies", del.GetResource().Resource, "a settled pass sends no NetworkPolicy delete")
		}
	}
}
