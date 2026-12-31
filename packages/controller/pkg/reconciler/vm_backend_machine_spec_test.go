// TEST_OVERVIEW: the machine spec the controller sends the runner carries everything the guest needs as a platform agent: the template image, the harness config, the pull Secrets in pod order, the egress allowlist, the persisted mounts, the trusted CAs and the disk size.
package reconciler

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// TEST_SCENARIO: every owner's Agents, their runners and their credentials share one namespace, so an imagePullSecretRef can name a Secret another owner holds. A Secret with no owner label is the install's own — the chart renders one per harness template — and one carrying the Agent's owner label is what the api-server writes for a private-registry credential; both are used first. A Secret carrying another owner's label is not: the machine fetches with the install's default instead, and a stop still reaches the runner.
func TestAVMAgentUsesOnlyItsOwnersPullSecret(t *testing.T) {
	for _, tc := range []struct {
		name    string
		labels  map[string]string
		refused bool
	}{
		{"install declared, no owner label", nil, false},
		{"the Agent's owner label", map[string]string{envoyOwnerLabel: testOwner}, false},
		{"another owner's label", map[string]string{envoyOwnerLabel: "owner-2"}, true},
		{"an empty owner label", map[string]string{envoyOwnerLabel: ""}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			agent := vmAgentCR()
			agent.Spec.ImagePullSecretRef = "agent-pull"
			r, node, _ := setupVMReconciler(t, agent)
			r.config.AgentBase.ImagePullSecrets = []string{"install-pull"}
			for _, pull := range []struct {
				name   string
				labels map[string]string
				auth   string
			}{
				{"agent-pull", tc.labels, "YWdlbnQ="},
				{"install-pull", nil, "ZGVmYXVsdA=="},
			} {
				body := `{"auths":{"registry.example.com":{"auth":"` + pull.auth + `"}}}`
				_, err := r.client.CoreV1().Secrets("test-agents").Create(context.Background(), &corev1.Secret{
					ObjectMeta: metav1.ObjectMeta{Name: pull.name, Namespace: "test-agents", Labels: pull.labels},
					Type:       corev1.SecretTypeDockerConfigJson,
					Data:       map[string][]byte{corev1.DockerConfigJsonKey: []byte(body)},
				}, metav1.CreateOptions{})
				require.NoError(t, err)
			}

			require.NoError(t, r.Reconcile(context.Background(), agent))

			spec := node.spec("my-agent")
			for k, v := range spec.Env {
				assert.NotContains(t, v, "YWdlbnQ=", "the credential is not in the guest's environment (%s)", k)
			}
			if !tc.refused {
				require.Len(t, spec.PullAuths, 2)
				assert.Contains(t, spec.PullAuths[0], "YWdlbnQ=", "the Agent's own Secret is tried first")
				assert.Contains(t, spec.PullAuths[1], "ZGVmYXVsdA==")
				return
			}
			require.Len(t, spec.PullAuths, 1, "only the install's default reaches the runner")
			assert.Contains(t, spec.PullAuths[0], "ZGVmYXVsdA==")
			assert.NotContains(t, spec.PullAuths[0], "YWdlbnQ=")

			agent.Annotations[annStopRequested] = time.Now().UTC().Format(time.RFC3339)
			require.NoError(t, r.Reconcile(context.Background(), agent))
			assert.False(t, node.spec("my-agent").Running, "a Secret left out does not keep the machine from stopping")
		})
	}
}

// TEST_SCENARIO: a vm agent wakes: the node gets a running machine with the install's vCPUs, sized from the install's machine memory where the runner has no memory limit, and its mounts, wired to its gateway alone and carrying the restart revision; the cluster gets an agent Service that selects the owner's runner and maps the agent port onto the one this machine publishes there, and no agent StatefulSet; the Agent reads not-ready until the guest answers, and since no pod event will come the reconciler watches the machine itself.
func TestVMBackendRunsAMachineOnTheSandboxNode(t *testing.T) {
	agent := vmAgentCR()
	r, node, requeued := setupVMReconciler(t, agent)
	ctx := context.Background()
	require.NoError(t, r.Reconcile(ctx, agent))

	spec := node.spec("my-agent")
	assert.True(t, spec.Running)
	assert.Equal(t, "quay.io/example/claude-code-vm:1", spec.Image)
	assert.Empty(t, spec.PullAuths)
	assert.Equal(t, 4, spec.CPUs)
	assert.Equal(t, 2048, spec.MemoryMiB)
	assert.Equal(t, 100, spec.StorageGiB, "a new machine is created at the owner's pool")
	assert.Equal(t, "MITM-CA", spec.CACert)
	assert.Equal(t, []string{"10.96.42.42/32"}, spec.AllowCIDRs)
	assert.Equal(t, "10.96.42.42", spec.GuestResolver, "guest DNS is relayed to the paired gateway's resolver")
	assert.Equal(t, "http://10.96.42.42:10000", spec.Env["HTTPS_PROXY"])
	assert.Equal(t, "1", spec.Env["IS_SANDBOX"])
	assert.Equal(t, "localhost,127.0.0.1,::1,"+vmGuestLocalCIDRs, spec.Env["NO_PROXY"], "a guest reaches its own network directly; only the gateway is worth proxying")
	assert.Equal(t, spec.Env["NO_PROXY"], spec.Env["no_proxy"], "clients reading either casing see the same list")
	assert.Equal(t, "7", spec.Revision, "the restart verb's roll revision reaches the machine")
	assert.Equal(t, "my-agent", spec.Env["PLATFORM_AGENT_ID"])

	_, err := r.client.AppsV1().StatefulSets("test-agents").Get(ctx, "my-agent", metav1.GetOptions{})
	assert.True(t, err != nil, "no agent StatefulSet for a vm agent")
	_, err = r.client.AppsV1().StatefulSets("test-agents").Get(ctx, GatewayName("my-agent"), metav1.GetOptions{})
	require.NoError(t, err, "the paired gateway is unchanged")

	svc := getService(t, r, "my-agent")
	assert.Equal(t, "agent", svc.Labels["agent-platform.ai/role"])
	assert.Equal(t, vmRunnerSelector(testOwner), svc.Spec.Selector, "the agent Service selects the owner's runner")
	assert.NotEqual(t, corev1.ClusterIPNone, svc.Spec.ClusterIP, "a headless Service would hand back the pod address without remapping the port")
	assert.Equal(t, intstr.FromInt(31000), svc.Spec.Ports[0].TargetPort, "the agent port maps onto the one this machine publishes on the runner")

	cond := readyCondition(t, r, "my-agent")
	require.NotNil(t, cond)
	assert.Equal(t, metav1.ConditionFalse, cond.Status)
	assert.True(t, r.watchingMachine("my-agent"), "a machine whose creation is still in flight is watched — its guest can answer before that call returns")
	assert.Equal(t, []time.Duration{vmHealthPoll}, requeued.all(), "and the Agent is not reconciled again until something changes")

	markGatewayReady(t, r)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: true})
	require.Eventually(t, func() bool { return !r.watchingMachine("my-agent") }, 5*time.Second, time.Millisecond,
		"the guest answering ends the watch")
	ready := len(requeued.all())
	require.NoError(t, r.Reconcile(ctx, agent))
	assert.Equal(t, metav1.ConditionTrue, readyCondition(t, r, "my-agent").Status)
	assert.True(t, r.watchingMachine("my-agent"), "a ready machine is watched: nothing else notices its guest going quiet")
	assert.Len(t, requeued.all(), ready, "and its reconcile schedules no poll: the watch is what puts the Agent back")
	waits := node.waitingReads()
	require.Eventually(t, func() bool { return node.waitingReads() > waits+2 }, 5*time.Second, time.Millisecond,
		"the watch keeps reading the machine")
	assert.Len(t, requeued.all(), ready, "a status that did not move requeues nothing, however often it is read")
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Port: 31000, Ready: false})
	require.Eventually(t, func() bool { return slices.Contains(requeued.all(), time.Duration(0)) }, 5*time.Second, time.Millisecond,
		"a settled agent is reconciled only when its machine's status moves")
}

// TEST_SCENARIO: a vm machine boots one image for every harness, so the Agent's spec.harness reaches the guest as PLATFORM_HARNESS to pick which one runs. The owner's secretRef is applied after it and may override it, as it may any env in the owner's own sandbox. An Agent with no harness sets nothing, leaving the image's default.
func TestAVMAgentsHarnessReachesTheGuest(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.Harness = "codex"
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.Equal(t, "codex", node.spec("my-agent").Env["PLATFORM_HARNESS"])

	agent.Spec.SecretRef = "mine"
	_, err := r.client.CoreV1().Secrets("test-agents").Create(context.Background(), &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "mine", Namespace: "test-agents", Labels: map[string]string{envoyOwnerLabel: testOwner}},
		Data:       map[string][]byte{"PLATFORM_HARNESS": []byte("pi")},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.Equal(t, "pi", node.spec("my-agent").Env["PLATFORM_HARNESS"])

	bare := vmAgentCR()
	r, node, _ = setupVMReconciler(t, bare)
	require.NoError(t, r.Reconcile(context.Background(), bare))
	assert.NotContains(t, node.spec("my-agent").Env, "PLATFORM_HARNESS")
}

// TEST_SCENARIO: the guest's runtime offers the browser panel only on an Agent that requires named connections, so the machine is told which with PLATFORM_REQUIRE_CONNECTION_ADDRESS. It is set after the owner's secretRef is applied, unlike PLATFORM_HARNESS, so the owner's own secret cannot claim the panel for an Agent that does not require named connections.
func TestAVMAgentIsToldWhetherItRequiresNamedConnections(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.SecretRef = "mine"
	r, node, _ := setupVMReconciler(t, agent)
	_, err := r.client.CoreV1().Secrets("test-agents").Create(context.Background(), &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "mine", Namespace: "test-agents", Labels: map[string]string{envoyOwnerLabel: testOwner}},
		Data:       map[string][]byte{"PLATFORM_REQUIRE_CONNECTION_ADDRESS": []byte("true")},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.Equal(t, "false", node.spec("my-agent").Env["PLATFORM_REQUIRE_CONNECTION_ADDRESS"])

	addressed := vmAgentCR()
	addressed.Spec.RequireConnectionAddress = true
	r, node, _ = setupVMReconciler(t, addressed)
	require.NoError(t, r.Reconcile(context.Background(), addressed))
	assert.Equal(t, "true", node.spec("my-agent").Env["PLATFORM_REQUIRE_CONNECTION_ADDRESS"])
}

// TEST_SCENARIO: an Environment's guest boots with no harness, and learns that it is one from PLATFORM_ENVIRONMENT_OF, naming its owning Agent. It is set after the owner's secretRef like PLATFORM_REQUIRE_CONNECTION_ADDRESS, so an ordinary Agent's own secret cannot make its runtime start as an Environment, nor an Environment's secret make it start a harness.
func TestAVMAgentIsToldWhetherItIsAnEnvironment(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.SecretRef = "mine"
	r, node, _ := setupVMReconciler(t, agent)
	_, err := r.client.CoreV1().Secrets("test-agents").Create(context.Background(), &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "mine", Namespace: "test-agents", Labels: map[string]string{envoyOwnerLabel: testOwner}},
		Data:       map[string][]byte{"PLATFORM_ENVIRONMENT_OF": []byte("agent-forged")},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.NotContains(t, node.spec("my-agent").Env, "PLATFORM_ENVIRONMENT_OF")

	env := vmAgentCR()
	env.Spec.EnvironmentOf = "agent-0123456789abcdef"
	r, node, _ = setupVMReconciler(t, env)
	require.NoError(t, r.Reconcile(context.Background(), env))
	assert.Equal(t, "agent-0123456789abcdef", node.spec("my-agent").Env["PLATFORM_ENVIRONMENT_OF"])
}

// TEST_SCENARIO: a Restricted Agent's machine lists only the models it may use, so it is told that it is restricted. The value comes from the mark, never from the owner's secret, and an Agent without the mark is told nothing.
func TestAVMAgentIsToldWhetherItIsRestricted(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.SecretRef = "mine"
	r, node, _ := setupVMReconciler(t, agent)
	_, err := r.client.CoreV1().Secrets("test-agents").Create(context.Background(), &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "mine", Namespace: "test-agents", Labels: map[string]string{envoyOwnerLabel: testOwner}},
		Data:       map[string][]byte{"PLATFORM_RESTRICTED": []byte("true")},
	}, metav1.CreateOptions{})
	require.NoError(t, err)
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.NotContains(t, node.spec("my-agent").Env, "PLATFORM_RESTRICTED")

	marked := vmAgentCR()
	if marked.Annotations == nil {
		marked.Annotations = map[string]string{}
	}
	marked.Annotations[apiv1.AnnRestricted] = "true"
	r, node, _ = setupVMReconciler(t, marked)
	require.NoError(t, r.Reconcile(context.Background(), marked))
	assert.Equal(t, "true", node.spec("my-agent").Env["PLATFORM_RESTRICTED"])
}

// TEST_SCENARIO: on a laptop the runner runs on the host, outside the cluster, and serves every owner. The guest reaches its gateway through a NodePort the cluster's VM forwards to the host's loopback, at the address smolvm gives the host, and at nothing else — so the machine carries that port instead of an allowlist, since allowing the host address would open every loopback port. The agent's Service has no runner pod to select and names the host and the machine's published port in its own EndpointSlice, and a delete reaches the host runner with no runner Deployment to look for.
func TestAHostRunnerReachesTheGatewayOnItsOwnLoopback(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.HostAddress = "192.168.5.2"
	ctx := context.Background()
	for _, sec := range []*corev1.Secret{runnerSecret(), runnerTLSSecret()} {
		sec.Name = strings.Replace(sec.Name, runnerSuffix(testOwner), "host", 1)
		_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, sec, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	r.client.(*fake.Clientset).PrependReactor("update", "services", func(action k8stesting.Action) (bool, runtime.Object, error) {
		svc := action.(k8stesting.UpdateAction).GetObject().(*corev1.Service)
		if svc.Spec.Type == corev1.ServiceTypeNodePort && svc.Spec.Ports[0].NodePort == 0 {
			svc.Spec.Ports[0].NodePort = 30123
		}
		return false, svc, nil
	})

	require.NoError(t, r.Reconcile(ctx, agent))

	spec := node.spec("my-agent")
	assert.Empty(t, spec.AllowCIDRs)
	assert.Equal(t, 30123, spec.GatewayHostPort)
	assert.Empty(t, spec.GuestResolver, "a runner outside the cluster cannot reach the gateway's resolver, so guest DNS stays relayed nowhere")
	assert.Equal(t, "http://100.96.0.1:30123", spec.Env["HTTPS_PROXY"])
	svc, err := r.client.CoreV1().Services("test-agents").Get(ctx, "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	assert.Nil(t, svc.Spec.Selector, "no runner pod to select")
	slice, err := r.client.DiscoveryV1().EndpointSlices("test-agents").Get(ctx, "my-agent", metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "my-agent", slice.Labels[discoveryv1.LabelServiceName])
	assert.Equal(t, []string{"192.168.5.2"}, slice.Endpoints[0].Addresses)
	assert.Equal(t, int32(31000), *slice.Ports[0].Port)
	assert.Equal(t, intstr.FromInt(31000), svc.Spec.Ports[0].TargetPort)

	r.client.(*fake.Clientset).ClearActions()
	require.NoError(t, r.Reconcile(ctx, agent))
	for _, a := range r.client.(*fake.Clientset).Actions() {
		if a.GetResource().Resource == "endpointslices" {
			assert.NotEqual(t, "update", a.GetVerb(), "unchanged host runner EndpointSlice is not rewritten")
		}
	}

	r.Delete(ctx, "my-agent", AgentOwner(agent.Labels), deleteAgentCR(t, r, "my-agent"))
	assert.Equal(t, []string{"my-agent"}, node.deleted)
}

// TEST_SCENARIO: the host runner serves every owner, so the api-server can show a laptop's pools only if the controller writes a usage Secret for it too. There is one runner, so there is one Secret, holding the host address, the runners' CA and a usage capability, and it names no owner: each owner's reconcile writes the same Secret, and an owner label would flip between them.
func TestTheHostRunnerGetsOneUsageSecretNamingNoOwner(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	r.config.VM.Runner.HostAddress = "192.168.5.2"
	// TEST_SCENARIO: one Mac runs one host runner per install, so the port is the install's, and the URL the api-server reads names it.
	r.config.VM.Runner.HostPort = 4611
	ctx := context.Background()
	for _, sec := range []*corev1.Secret{runnerSecret(), runnerTLSSecret()} {
		sec.Name = strings.Replace(sec.Name, runnerSuffix(testOwner), "host", 1)
		_, err := r.client.CoreV1().Secrets("test-agents").Create(ctx, sec, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	r.client.(*fake.Clientset).PrependReactor("update", "services", func(action k8stesting.Action) (bool, runtime.Object, error) {
		svc := action.(k8stesting.UpdateAction).GetObject().(*corev1.Service)
		if svc.Spec.Type == corev1.ServiceTypeNodePort && svc.Spec.Ports[0].NodePort == 0 {
			svc.Spec.Ports[0].NodePort = 30123
		}
		return false, svc, nil
	})

	require.NoError(t, r.Reconcile(ctx, agent))

	secrets := r.client.CoreV1().Secrets("test-agents")
	usage, err := secrets.Get(ctx, r.runnerUsageName(""), metav1.GetOptions{})
	require.NoError(t, err)
	token, err := secrets.Get(ctx, r.runnerName(""), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "true", usage.Labels[vmRunnerUsageLabel])
	_, owned := usage.Labels[envoyOwnerLabel]
	assert.False(t, owned, "one Secret serves every owner, so it names none")
	assert.Equal(t, "https://192.168.5.2:4611", string(usage.Data["url"]), "the URL names the host runner's own port, not the runner pod's")
	assert.Equal(t, vmrunner.MintUsageCapability(string(token.Data["token"])), string(usage.Data["capability"]))
}

// TEST_SCENARIO: the disk carries a size that does not parse; the reconcile fails instead of booting the guest on the 1 GiB floor, which would look healthy and run out of disk later.
func TestVMBackendRefusesADiskSizeItCannotParse(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.StorageSize = "5GG"
	r, node, _ := setupVMReconciler(t, agent)

	err := r.Reconcile(context.Background(), agent)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "5GG")
	assert.Empty(t, node.specs, "no machine is created from a spec the controller could not size")
}

// TEST_SCENARIO: an existing machine with a smaller disk is sent the owner's whole storage pool directly on reconcile, without probing the runner's status first.
func TestAnExistingMachineTakesTheOwnersPoolWithoutProbing(t *testing.T) {
	agent := vmAgentCR()
	r, node, _ := setupVMReconciler(t, agent)
	node.set("my-agent", vmrunner.MachineStatus{State: vmrunner.StateRunning, Ready: true, Port: 31000, DiskGiB: 10})
	require.NoError(t, r.Reconcile(context.Background(), agent))
	assert.Equal(t, 100, node.spec("my-agent").StorageGiB, "the owner's pool, runner.storage")
	assert.Zero(t, node.statusReads, "no status probe is needed before sizing the disk to the pool")
}

// TEST_SCENARIO: the api-server reaches an owner's runner with what the usage Secret holds: the runner's URL, the CA its certificate chains to, a usage capability and a ticket key. It must never hold the token, which drives every route of the machine API, nor the runner's TLS key.
func TestTheUsageSecretHoldsACapabilityAndNeverTheToken(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	ctx := context.Background()
	require.NoError(t, r.Reconcile(ctx, agent))

	secrets := r.client.CoreV1().Secrets(r.config.Namespace)
	usage, err := secrets.Get(ctx, r.runnerUsageName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	token, err := secrets.Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "true", usage.Labels[vmRunnerUsageLabel])
	assert.Equal(t, testOwner, usage.Labels[envoyOwnerLabel])
	assert.Equal(t, vmrunner.MintUsageCapability(string(token.Data["token"])), string(usage.Data["capability"]))
	assert.Equal(t, fmt.Sprintf("https://%s:%d", r.runnerHost(testOwner), vmRunnerPort), string(usage.Data["url"]))
	assert.Equal(t, vmrunner.MintTicketKey(string(token.Data["token"])), string(usage.Data["ticketKey"]))
	assert.ElementsMatch(t, []string{"url", "ca.crt", "capability", "ticketKey"}, slices.Collect(maps.Keys(usage.Data)))
	for _, v := range usage.Data {
		assert.NotContains(t, string(v), string(token.Data["token"]))
	}
}

// TEST_SCENARIO: the controller remembers what it last wrote to the usage Secret without keeping any of the credential: the token by its Secret's identity and version. A reconcile with the same token writes nothing, and a token written again — a new version — puts its new capability and its new ticket key in the usage Secret, and nothing remembered holds the capability.
func TestARotatedTokenRewritesTheUsageCapability(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	ctx := context.Background()
	require.NoError(t, r.Reconcile(ctx, agent))
	secrets := r.client.CoreV1().Secrets(r.config.Namespace)
	r.client.(*fake.Clientset).ClearActions()
	require.NoError(t, r.Reconcile(ctx, agent))
	for _, a := range r.client.(*fake.Clientset).Actions() {
		if a.GetResource().Resource == "secrets" && (a.GetVerb() == "update" || a.GetVerb() == "create") {
			t.Fatalf("an unchanged token rewrote a Secret: %v", a)
		}
	}

	token, err := secrets.Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	token.Data["token"], token.ResourceVersion = []byte("rotated-token"), "2"
	_, err = secrets.Update(ctx, token, metav1.UpdateOptions{})
	require.NoError(t, err)
	r.runnerMu.Lock()
	delete(r.runners, testOwner)
	r.runnerMu.Unlock()
	// UNIT_BOUNDARY_DESCRIPTION: the fake runner accepts only the first token, so the machine's ensure is refused after the usage Secret was written.
	_ = r.Reconcile(ctx, agent)

	usage, err := secrets.Get(ctx, r.runnerUsageName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, vmrunner.MintUsageCapability("rotated-token"), string(usage.Data["capability"]))
	assert.Equal(t, vmrunner.MintTicketKey("rotated-token"), string(usage.Data["ticketKey"]))
	last, ok := r.usageSecrets.Load(testOwner)
	require.True(t, ok)
	assert.NotContains(t, fmt.Sprintf("%+v", last), string(usage.Data["capability"]), "what is remembered holds no capability")
	assert.NotContains(t, fmt.Sprintf("%+v", last), "rotated-token", "what is remembered holds no token")
}

// TEST_SCENARIO: a usage Secret an older controller wrote holds no ticket key, and a runner whose agents all sleep is never built again by a reconcile, the idle rule having taken it to zero. A controller started anew writes the ticket key from the sweep, so the api-server can sign the owner's link tickets and list the runner's links; a second sweep over the unchanged runner writes nothing.
func TestTheSweepWritesTheTicketKeyAnOlderControllerLeftOut(t *testing.T) {
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	ctx := context.Background()
	require.NoError(t, r.Reconcile(ctx, agent))
	secrets := r.client.CoreV1().Secrets(r.config.Namespace)
	usage, err := secrets.Get(ctx, r.runnerUsageName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	delete(usage.Data, "ticketKey")
	_, err = secrets.Update(ctx, usage, metav1.UpdateOptions{})
	require.NoError(t, err)
	// UNIT_BOUNDARY_DESCRIPTION: the runner's token and TLS Secrets carry its labels in a cluster, which the fixtures do not, and the sweep's one List finds them by those.
	for _, name := range []string{r.runnerName(testOwner), r.runnerTLSName(testOwner)} {
		sec := getSecret(t, r, name)
		sec.Labels = vmRunnerLabels(testOwner, r.config.ReleaseName)
		_, err = secrets.Update(ctx, sec, metav1.UpdateOptions{})
		require.NoError(t, err)
	}
	r.usageSecrets.Delete(testOwner)
	scaleRunnerToZero(t, r)

	r.ReconcileOrphanMachines(ctx)

	usage, err = secrets.Get(ctx, r.runnerUsageName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	token, err := secrets.Get(ctx, r.runnerName(testOwner), metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, vmrunner.MintTicketKey(string(token.Data["token"])), string(usage.Data["ticketKey"]))
	assert.True(t, runnerDeploymentExists(t, r, testOwner), "the owner still has an agent, so the runner stays")

	r.client.(*fake.Clientset).ClearActions()
	r.ReconcileOrphanMachines(ctx)
	for _, a := range r.client.(*fake.Clientset).Actions() {
		if a.GetResource().Resource == "secrets" && a.GetVerb() != "list" {
			t.Fatalf("a sweep over an unchanged runner touched a Secret: %v", a)
		}
	}
}

// TEST_SCENARIO: a usage Secret written before the runner's labels is still the runner's, by the label the api-server selects it by. A write that changes its data stamps the rest of the runner's labels with it, so the platform's capability never sits in a Secret a secretRef would accept.
func TestTheUsageSecretTakesTheRunnersLabelsWithItsData(t *testing.T) {
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	ctx := context.Background()
	secrets := r.client.CoreV1().Secrets(r.config.Namespace)
	name := r.runnerUsageName(testOwner)
	_, err := secrets.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: r.config.Namespace, Labels: map[string]string{
			envoyOwnerLabel:    testOwner,
			vmRunnerUsageLabel: "true",
		}},
		Data: map[string][]byte{"capability": []byte("stale")},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	labels := vmRunnerLabels(testOwner, r.config.ReleaseName)
	labels[vmRunnerUsageLabel] = "true"
	require.NoError(t, r.writeRunnerUsageSecret(ctx, name, r.config.Namespace, labels, map[string][]byte{
		"url":        []byte("https://runner:31000"),
		"ca.crt":     []byte("ca"),
		"capability": []byte("cap"),
	}, nil))

	again, err := secrets.Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, vmRunnerComponent, again.Labels["app.kubernetes.io/component"])
	assert.Equal(t, "cap", string(again.Data["capability"]))
}

// TEST_SCENARIO: a Secret that a person created under the usage Secret's name is theirs: the controller neither takes its data nor stamps it with the runner's labels, and it reports the name it could not take.
func TestAUsageNameAnotherSecretHoldsIsLeftAlone(t *testing.T) {
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	ctx := context.Background()
	secrets := r.client.CoreV1().Secrets(r.config.Namespace)
	name := r.runnerUsageName(testOwner)
	_, err := secrets.Create(ctx, &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: r.config.Namespace, Labels: map[string]string{envoyOwnerLabel: testOwner}},
		Data:       map[string][]byte{"mine": []byte("keep")},
	}, metav1.CreateOptions{})
	require.NoError(t, err)

	labels := vmRunnerLabels(testOwner, r.config.ReleaseName)
	labels[vmRunnerUsageLabel] = "true"
	require.Error(t, r.writeRunnerUsageSecret(ctx, name, r.config.Namespace, labels, map[string][]byte{"capability": []byte("cap")}, nil))

	again, err := secrets.Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, "keep", string(again.Data["mine"]))
	assert.Empty(t, again.Labels["app.kubernetes.io/component"])
}

// TEST_SCENARIO: a Secret may appear under the usage Secret's name between the controller's read and its create. When that Secret does not carry the runner's marker, the controller refuses it and leaves the digest uncached so later reconciles keep checking; when it carries the marker and matches, the controller caches the digest and proceeds, and when it carries stale data or misses runner labels, the controller repairs it before caching.
func TestAUsageSecretAppearingBeforeCreateIsCheckedBeforeCaching(t *testing.T) {
	ctx := context.Background()
	token := &corev1.Secret{Data: map[string][]byte{"token": []byte("tok")}}
	tls := &corev1.Secret{Data: map[string][]byte{"ca.crt": []byte("ca")}}
	injectRace := func(t *testing.T, cs *fake.Clientset, winner *corev1.Secret) *bool {
		t.Helper()
		raced := false
		cs.PrependReactor("create", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
			if raced {
				return false, nil, nil
			}
			sec, ok := action.(k8stesting.CreateAction).GetObject().(*corev1.Secret)
			if !ok || sec.Name != winner.Name {
				return false, nil, nil
			}
			raced = true
			require.NoError(t, cs.Tracker().Add(winner))
			return false, nil, nil
		})
		return &raced
	}

	t.Run("not owned by the runner", func(t *testing.T) {
		r, _, _ := setupVMReconciler(t, vmAgentCR())
		name := r.runnerUsageName(testOwner)
		raced := injectRace(t, r.client.(*fake.Clientset), &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: r.config.Namespace, Labels: map[string]string{envoyOwnerLabel: testOwner}},
			Data:       map[string][]byte{"mine": []byte("keep")},
		})

		require.Error(t, r.applyRunnerUsageSecret(ctx, testOwner, token, tls, nil))
		assert.True(t, *raced)
		_, cached := r.usageSecrets.Load(testOwner)
		assert.False(t, cached, "a foreign Secret must not be cached as written")
		require.Error(t, r.applyRunnerUsageSecret(ctx, testOwner, token, tls, nil), "later reconciles must keep checking instead of hitting the cache")

		again, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Equal(t, "keep", string(again.Data["mine"]))
		assert.Empty(t, again.Labels["app.kubernetes.io/component"])
	})

	t.Run("owned and matching", func(t *testing.T) {
		r, _, _ := setupVMReconciler(t, vmAgentCR())
		name := r.runnerUsageName(testOwner)
		labels := vmRunnerLabels(testOwner, r.config.ReleaseName)
		labels[vmRunnerUsageLabel] = "true"
		raced := injectRace(t, r.client.(*fake.Clientset), &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: r.config.Namespace, Labels: labels},
			Data: map[string][]byte{
				"url":        fmt.Appendf(nil, "https://%s:%d", r.runnerHost(testOwner), r.runnerPort()),
				"ca.crt":     []byte("ca"),
				"capability": []byte(vmrunner.MintUsageCapability("tok")),
			},
		})

		require.NoError(t, r.applyRunnerUsageSecret(ctx, testOwner, token, tls, nil))
		assert.True(t, *raced)
		_, cached := r.usageSecrets.Load(testOwner)
		assert.True(t, cached)
	})

	t.Run("owned with stale data and missing runner labels", func(t *testing.T) {
		r, _, _ := setupVMReconciler(t, vmAgentCR())
		name := r.runnerUsageName(testOwner)
		raced := injectRace(t, r.client.(*fake.Clientset), &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: r.config.Namespace, Labels: map[string]string{
				envoyOwnerLabel:    testOwner,
				vmRunnerUsageLabel: "true",
			}},
			Data: map[string][]byte{"capability": []byte("stale")},
		})

		require.NoError(t, r.applyRunnerUsageSecret(ctx, testOwner, token, tls, nil))
		assert.True(t, *raced)
		_, cached := r.usageSecrets.Load(testOwner)
		assert.True(t, cached)

		again, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
		require.NoError(t, err)
		assert.Equal(t, vmRunnerComponent, again.Labels["app.kubernetes.io/component"])
		assert.Equal(t, vmrunner.MintUsageCapability("tok"), string(again.Data["capability"]))
	})

	t.Run("terminating winner", func(t *testing.T) {
		r, _, _ := setupVMReconciler(t, vmAgentCR())
		name := r.runnerUsageName(testOwner)
		labels := vmRunnerLabels(testOwner, r.config.ReleaseName)
		labels[vmRunnerUsageLabel] = "true"
		now := metav1.Now()
		raced := injectRace(t, r.client.(*fake.Clientset), &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:              name,
				Namespace:         r.config.Namespace,
				Labels:            labels,
				DeletionTimestamp: &now,
			},
			Data: map[string][]byte{
				"url":        fmt.Appendf(nil, "https://%s:%d", r.runnerHost(testOwner), r.runnerPort()),
				"ca.crt":     []byte("ca"),
				"capability": []byte(vmrunner.MintUsageCapability("tok")),
			},
		})

		err := r.applyRunnerUsageSecret(ctx, testOwner, token, tls, nil)
		assert.True(t, *raced)
		require.ErrorIs(t, err, errRunnerTerminating)
		_, cached := r.usageSecrets.Load(testOwner)
		assert.False(t, cached, "a terminating usage Secret must not be cached")
	})

	t.Run("already terminating on read", func(t *testing.T) {
		r, _, _ := setupVMReconciler(t, vmAgentCR())
		name := r.runnerUsageName(testOwner)
		labels := vmRunnerLabels(testOwner, r.config.ReleaseName)
		labels[vmRunnerUsageLabel] = "true"
		now := metav1.Now()
		_, err := r.client.CoreV1().Secrets(r.config.Namespace).Create(ctx, &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:              name,
				Namespace:         r.config.Namespace,
				Labels:            labels,
				DeletionTimestamp: &now,
			},
			Data: map[string][]byte{
				"url":        fmt.Appendf(nil, "https://%s:%d", r.runnerHost(testOwner), r.runnerPort()),
				"ca.crt":     []byte("ca"),
				"capability": []byte(vmrunner.MintUsageCapability("tok")),
			},
		}, metav1.CreateOptions{})
		require.NoError(t, err)

		err = r.applyRunnerUsageSecret(ctx, testOwner, token, tls, nil)
		require.ErrorIs(t, err, errRunnerTerminating)
		_, cached := r.usageSecrets.Load(testOwner)
		assert.False(t, cached, "a terminating usage Secret must not be cached")
	})
}

// TEST_SCENARIO: a runner token Secret that appears between the controller's read and its create while already being deleted must not be adopted; the controller reports errRunnerTerminating so the next reconcile creates a fresh token once deletion completes.
func TestARunnerTokenSecretTerminatingBeforeCreateIsNotAdopted(t *testing.T) {
	ctx := context.Background()
	r, _, _ := setupVMReconciler(t, vmAgentCR())
	name := r.runnerName(testOwner)
	require.NoError(t, r.client.CoreV1().Secrets(r.config.Namespace).Delete(ctx, name, metav1.DeleteOptions{}))
	cs := r.client.(*fake.Clientset)
	now := metav1.Now()
	raced := false
	cs.PrependReactor("create", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if raced {
			return false, nil, nil
		}
		sec, ok := action.(k8stesting.CreateAction).GetObject().(*corev1.Secret)
		if !ok || sec.Name != name {
			return false, nil, nil
		}
		raced = true
		require.NoError(t, cs.Tracker().Add(&corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:              name,
				Namespace:         r.config.Namespace,
				Labels:            vmRunnerLabels(testOwner, r.config.ReleaseName),
				DeletionTimestamp: &now,
			},
			Data: map[string][]byte{"token": []byte("dying")},
		}))
		return false, nil, nil
	})

	_, err := r.ensureRunnerToken(ctx, testOwner, nil)
	assert.True(t, raced)
	require.ErrorIs(t, err, errRunnerTerminating)
}

// TEST_SCENARIO: the default template's mounts — HOME persisted, /tmp not — are what every shipped template and starter kit declares, and they are exactly what a machine already does: HOME on the disk, everything else discarded with the root at the next stop. So the common case reconciles with nothing to decide.
func TestVMBackendAcceptsTheDefaultMounts(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.Mounts = []apiv1.Mount{
		{Path: "/home/agent", Persist: true},
		{Path: "/tmp", Persist: false},
	}
	r, node, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(context.Background(), agent))

	assert.Equal(t, 100, node.spec("my-agent").StorageGiB)
}

// TEST_SCENARIO: a machine keeps HOME and nothing else, so a mount asking to persist a path outside it cannot be honoured. Dropping it silently is the failure this backend exists to stop being possible — the agent would run, look healthy, and lose that path the first time it stopped — so the reconcile fails and says where the path would have to move.
func TestVMBackendRefusesAPersistedMountOutsideHome(t *testing.T) {
	agent := vmAgentCR()
	agent.Spec.Mounts = []apiv1.Mount{
		{Path: "/home/agent", Persist: true},
		{Path: "/data", Persist: true},
	}
	r, node, _ := setupVMReconciler(t, agent)

	err := r.Reconcile(context.Background(), agent)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "/data")
	assert.Empty(t, node.specs, "no machine is created that would discard a path its Agent asked to keep")
}

// TEST_SCENARIO: when the owner's storage pool cannot be read, a mount's own size wins over the Agent's storageSize in the fallback, so a spec that asks for 50Gi there must not quietly get the chart's default here. The machine has one disk, so the largest thing any persisted mount asks for is what it is sized to — the one field of Mount this backend could still drop without saying so.
func TestTheMachineDiskIsNoSmallerThanAnyMountAsksFor(t *testing.T) {
	disk := func(configure func(*apiv1.AgentSpec)) int {
		agent := vmAgentCR()
		configure(&agent.Spec)
		r, node, _ := setupVMReconciler(t, agent)
		_, err := r.client.CoreV1().PersistentVolumeClaims("test-agents").Create(context.Background(), &corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Name: r.runnerName(testOwner), Namespace: "test-agents", Labels: vmRunnerLabels(testOwner, r.config.ReleaseName)},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
		r.config.VM.Runner.Storage = ""
		require.NoError(t, r.Reconcile(context.Background(), agent))
		return node.spec("my-agent").StorageGiB
	}

	assert.Equal(t, 50, disk(func(spec *apiv1.AgentSpec) {
		spec.Mounts = []apiv1.Mount{{Path: "/home/agent", Persist: true, Size: "50Gi"}}
	}), "the mount's own size raises the disk rather than being dropped")

	assert.Equal(t, 50, disk(func(spec *apiv1.AgentSpec) {
		spec.StorageSize = "20Gi"
		spec.Mounts = []apiv1.Mount{{Path: "/home/agent", Persist: true, Size: "50Gi"}}
	}), "a mount that asks for more than storageSize wins, as it does on the container backend")

	assert.Equal(t, 20, disk(func(spec *apiv1.AgentSpec) {
		spec.StorageSize = "20Gi"
		spec.Mounts = []apiv1.Mount{{Path: "/home/agent", Persist: true, Size: "5Gi"}}
	}), "a mount asking for less never shrinks the disk below what the Agent itself declared")

	assert.Equal(t, 50, disk(func(spec *apiv1.AgentSpec) {
		spec.Mounts = []apiv1.Mount{
			{Path: "/home/agent", Persist: true, Size: "50Gi"},
			{Path: "/home/agent/work", Persist: true, Size: "30Gi"},
		}
	}), "nested mounts share the one disk, so it is the largest of them and not their sum")

	assert.Equal(t, 10, disk(func(spec *apiv1.AgentSpec) {
		spec.Mounts = []apiv1.Mount{
			{Path: "/home/agent", Persist: true, Size: "4Gi"},
			{Path: "/home/agent/work", Persist: true, Size: "4Gi"},
		}
	}), "the Agent's storage size, not 4+4")

	assert.Equal(t, 10, disk(func(spec *apiv1.AgentSpec) {
		spec.Mounts = []apiv1.Mount{
			{Path: "/home/agent", Persist: true},
			{Path: "/tmp", Persist: false, Size: "80Gi"},
		}
	}), "a size on a path the machine never keeps buys nothing, since nothing is written there across a stop")
}

// TEST_SCENARIO: a machine's ca.crt is its gateway's MITM CA followed by the install's extra CAs, each a whole PEM block even when the gateway CA lacks a trailing newline; without extras it is the gateway CA unchanged.
func TestMachineTrustedCAsAppendsTheExtraCAs(t *testing.T) {
	assert.Equal(t, "MITM-CA", machineTrustedCAs("MITM-CA", testConfig))

	cfg := *testConfig
	cfg.ExtraTrustedCAs = "-----BEGIN CERTIFICATE-----\nextra\n-----END CERTIFICATE-----\n"
	assert.Equal(t, "-----BEGIN CERTIFICATE-----\nmitm\n-----END CERTIFICATE-----\n"+cfg.ExtraTrustedCAs,
		machineTrustedCAs("-----BEGIN CERTIFICATE-----\nmitm\n-----END CERTIFICATE-----", &cfg))
}
