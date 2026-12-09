package reconciler

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

// TEST_SCENARIO: a machine's traffic leaves from the owner's VM runner, so its gateway admits that runner on the proxy port — and only that owner's runner, because a guest that escapes into another owner's runner must not reach this gateway.
func TestGatewayIngressAdmitsTheOwnersRunnerForAVMAgent(t *testing.T) {
	np := BuildGatewayNetworkPolicy("my-instance", testOwner, testConfig, configMapOwnerRef(testOwnerCM))

	require.Len(t, np.Spec.Ingress, 2)
	from := np.Spec.Ingress[0].From
	require.Len(t, from, 1, "the owner's runner alone: no pod carries the agent role any more")
	assert.Equal(t, vmRunnerSelector(testOwner), from[0].PodSelector.MatchLabels)
	assert.Equal(t, testOwner, from[0].PodSelector.MatchLabels[envoyOwnerLabel])
}

// TEST_SCENARIO: a machine reaches its gateway without proxy settings on the proxy port, which the runner is already admitted on, and on the machine resolver, only through the owner's runner.
func TestGatewayIngressAdmitsTheMachinesTransparentPortsFromItsRunnerOnly(t *testing.T) {
	np := BuildGatewayNetworkPolicy("my-instance", testOwner, testConfig, configMapOwnerRef(testOwnerCM))

	machine := np.Spec.Ingress[1]
	require.Len(t, machine.From, 1)
	assert.Equal(t, vmRunnerSelector(testOwner), machine.From[0].PodSelector.MatchLabels)
	var got []string
	for _, p := range machine.Ports {
		got = append(got, fmt.Sprintf("%s/%d", *p.Protocol, p.Port.IntVal))
	}
	assert.ElementsMatch(t, []string{"UDP/10053", "TCP/10053"}, got)

}

func gatewayEgressFor(t *testing.T, extra []string) *networkingv1.NetworkPolicy {
	t.Helper()
	cfg := *testConfig
	cfg.APIServerInstanceLabel = "platform"
	cfg.ObjectStoreHost, cfg.ObjectStorePort = "platform-seaweedfs.default.svc.cluster.local", 8333
	cfg.TelemetryCollectorHost, cfg.TelemetryCollectorPort = "platform-clickstack-collector.default.svc.cluster.local", 4318
	cfg.GatewayEgress.ExtraCIDRs = extra
	cfg.GatewayEgress.ClusterDNS.Namespace = "kube-system"
	cfg.GatewayEgress.ClusterDNS.PodLabels = map[string]string{"k8s-app": "kube-dns"}
	return BuildGatewayNetworkPolicy("my-instance", testOwner, &cfg, configMapOwnerRef(testOwnerCM))
}

func ipBlocks(np *networkingv1.NetworkPolicy) map[string][]string {
	out := map[string][]string{}
	for _, rule := range np.Spec.Egress {
		for _, peer := range rule.To {
			if peer.IPBlock != nil {
				out[peer.IPBlock.CIDR] = peer.IPBlock.Except
			}
		}
	}
	return out
}

func TestGatewayEgressSelectsOnlyThePairedGateway(t *testing.T) {
	np := gatewayEgressFor(t, nil)
	assert.Equal(t, "my-instance-gateway-policy", np.Name)
	assert.Equal(t, map[string]string{LabelPair: "my-instance", LabelRole: RoleGateway}, np.Spec.PodSelector.MatchLabels)
	assert.Equal(t, []networkingv1.PolicyType{networkingv1.PolicyTypeIngress, networkingv1.PolicyTypeEgress}, np.Spec.PolicyTypes)
}

func TestGatewayEgressReachesThePublicInternetButNoPrivateRange(t *testing.T) {
	blocks := ipBlocks(gatewayEgressFor(t, nil))
	require.Len(t, blocks, 2, "only the two public blocks without operator ranges")
	assert.ElementsMatch(t, []string{"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16"}, blocks["0.0.0.0/0"])
	// UNIT_BOUNDARY_DESCRIPTION: a NAT64 install translates a private IPv4 destination into 64:ff9b:: with that address in its last bytes, and the packet leaves as IPv6, so those forms are closed here too. Only the translated private ranges are: the whole prefix would cut off every public IPv4-only service the gateway must still reach.
	assert.ElementsMatch(t, []string{
		"::1/128", "fc00::/7", "fe80::/10",
		"64:ff9b::/104", "64:ff9b::a00:0/104", "64:ff9b::6440:0/106", "64:ff9b::7f00:0/104",
		"64:ff9b::a9fe:0/112", "64:ff9b::ac10:0/108", "64:ff9b::c0a8:0/112",
	}, blocks["::/0"])
}

// TEST_SCENARIO: an install opens an IPv6 range for its own services. The cloud metadata endpoints stay closed in it, and they stay closed in the form a NAT64 install reaches them by.
func TestGatewayEgressOpenedIPv6RangeStillClosesTheMetadataEndpoints(t *testing.T) {
	blocks := ipBlocks(gatewayEgressFor(t, []string{"::/0"}))
	assert.ElementsMatch(t, []string{"fd00:ec2::254/128", "64:ff9b::a9fe:a9fe/128", "64:ff9b::6464:64c8/128"}, blocks["::/0"])
}

func TestGatewayEgressAdmitsThePlatformPodsItDialsOnTheirPortsOnly(t *testing.T) {
	np := gatewayEgressFor(t, nil)
	ports := map[string][]int32{}
	for _, rule := range np.Spec.Egress {
		for _, peer := range rule.To {
			if peer.PodSelector == nil {
				continue
			}
			key := fmt.Sprint(peer.NamespaceSelector.MatchLabels["kubernetes.io/metadata.name"], "/", peer.PodSelector.MatchLabels)
			for _, p := range rule.Ports {
				ports[key] = append(ports[key], p.Port.IntVal)
			}
		}
	}
	assert.Equal(t, map[string][]int32{
		"default/map[app.kubernetes.io/component:apiserver app.kubernetes.io/instance:platform]":            {4002, 4001, 15008},
		"default/map[gateway.networking.k8s.io/gateway-name:apiserver-waypoint]":                            {15008},
		"default/map[app.kubernetes.io/component:seaweedfs app.kubernetes.io/instance:platform]":            {8333, 15008},
		"default/map[app.kubernetes.io/component:clickstack-collector app.kubernetes.io/instance:platform]": {4318, 15008},
		"kube-system/map[k8s-app:kube-dns]":                                                                 {53, 53},
	}, ports)
}

func TestGatewayEgressAdmitsOperatorPeersOnTheirPortsAndHBONEOnlyInMesh(t *testing.T) {
	cfg := *testConfig
	peer := config.GatewayEgressPeer{Namespace: "gpu", PodLabels: map[string]string{"app": "llm"}, Ports: []int32{8000}}
	tcp := corev1.ProtocolTCP
	port, hbone := intstr.FromInt(8000), intstr.FromInt(hbonePort)
	to := []networkingv1.NetworkPolicyPeer{{
		NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": "gpu"}},
		PodSelector:       &metav1.LabelSelector{MatchLabels: map[string]string{"app": "llm"}},
	}}
	cfg.GatewayEgress.Peers = []config.GatewayEgressPeer{peer}
	np := BuildGatewayNetworkPolicy("my-instance", testOwner, &cfg, configMapOwnerRef(testOwnerCM))
	assert.Contains(t, np.Spec.Egress, networkingv1.NetworkPolicyEgressRule{To: to, Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &port}}})
	peer.Mesh = true
	cfg.GatewayEgress.Peers = []config.GatewayEgressPeer{peer}
	assert.Contains(t, BuildGatewayNetworkPolicy("my-instance", testOwner, &cfg, configMapOwnerRef(testOwnerCM)).Spec.Egress,
		networkingv1.NetworkPolicyEgressRule{To: to, Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &port}, {Protocol: &tcp, Port: &hbone}}})
	cfg.GatewayEgress.Peers = nil
	assert.Len(t, BuildGatewayNetworkPolicy("my-instance", testOwner, &cfg, configMapOwnerRef(testOwnerCM)).Spec.Egress, len(np.Spec.Egress)-1, "no peer adds no rule")
}

func TestGatewayEgressOpensOperatorRangesButNeverTheMetadataEndpoint(t *testing.T) {
	blocks := ipBlocks(gatewayEgressFor(t, []string{"10.20.0.0/16", "169.254.0.0/16", "fd00::/8", "169.254.169.254/32"}))
	assert.Empty(t, blocks["10.20.0.0/16"])
	assert.Equal(t, []string{"169.254.169.254/32"}, blocks["169.254.0.0/16"])
	assert.Equal(t, []string{"fd00:ec2::254/128"}, blocks["fd00::/8"])
	assert.NotContains(t, blocks, "169.254.169.254/32", "a range that is only the metadata endpoint is dropped")
}

// TEST_SCENARIO: a gateway's ingress and egress rules are one NetworkPolicy now, and NetworkPolicy rules only ever add up, so the merge must leave every caller and every destination exactly as the two policies it replaces did: the same rules in both directions, with the policy types that enforce both, whether an owner names the gateway or not.
func TestTheMergedGatewayPolicyCarriesBothDirections(t *testing.T) {
	np := BuildGatewayNetworkPolicy("my-instance", testOwner, testConfig, configMapOwnerRef(testOwnerCM))

	assert.Equal(t, "my-instance-gateway-policy", np.Name)
	assert.Equal(t, []networkingv1.PolicyType{networkingv1.PolicyTypeIngress, networkingv1.PolicyTypeEgress}, np.Spec.PolicyTypes)
	assert.Len(t, np.Spec.Ingress, 2, "the owner's runner on the proxy port and on the machine resolver")
	assert.NotEmpty(t, np.Spec.Egress, "the destinations the gateway dials")

	tcp, envoyPort := corev1.ProtocolTCP, intstr.FromInt(testConfig.EnvoyPort)
	assert.Equal(t, []networkingv1.NetworkPolicyIngressRule{{Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &envoyPort}}}},
		BuildGatewayNetworkPolicy("my-instance", "", testConfig, configMapOwnerRef(testOwnerCM)).Spec.Ingress,
		"a gateway no owner names admits every source on the proxy port alone")
}

// TEST_SCENARIO: an agent's gateway still carries the two NetworkPolicies it had before the merge. The merged one must be created before either legacy one goes: a legacy policy removed first leaves the gateway pod unisolated in its direction, and with both gone any pod could reach it.
func TestTheMergedGatewayPolicyIsCreatedBeforeTheLegacyOnesGo(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	for _, legacy := range []string{"my-agent-gateway-ingress", "my-agent-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Create(ctx, &networkingv1.NetworkPolicy{
			ObjectMeta: metav1.ObjectMeta{Name: legacy, Namespace: r.config.Namespace},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}

	client.ClearActions()
	require.NoError(t, r.Reconcile(ctx, agent))
	merged := createdBeforeTheNetworkPolicyDeletes(t, client, "my-agent-gateway-policy")
	assert.True(t, merged, "the merged policy is created")
	for _, legacy := range []string{"my-agent-gateway-ingress", "my-agent-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Get(ctx, legacy, metav1.GetOptions{})
		assert.True(t, k8serrors.IsNotFound(err), "%s is removed once the merged policy is applied", legacy)
	}
}

// TEST_SCENARIO: the legacy pair is all a gateway has until the merged policy lands, so an apply that fails must leave both in place rather than remove them.
func TestAFailedGatewayPolicyLeavesTheLegacyOnesInPlace(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	for _, legacy := range []string{"my-agent-gateway-ingress", "my-agent-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Create(ctx, &networkingv1.NetworkPolicy{
			ObjectMeta: metav1.ObjectMeta{Name: legacy, Namespace: r.config.Namespace},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	client.PrependReactor("create", "networkpolicies", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("apiserver unavailable")
	})

	client.ClearActions()
	assert.Error(t, r.Reconcile(ctx, agent))
	for _, action := range client.Actions() {
		if del, ok := action.(k8stesting.DeleteAction); ok {
			assert.NotEqual(t, "networkpolicies", del.GetResource().Resource, "no legacy policy is deleted after a failed apply")
		}
	}
	for _, legacy := range []string{"my-agent-gateway-ingress", "my-agent-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Get(ctx, legacy, metav1.GetOptions{})
		assert.NoError(t, err, "%s stays", legacy)
	}
}

// TEST_SCENARIO: the merged policy was written, but the server no longer has it when the legacy pair is about to go — deleted behind a cache that still shows it. Only a merged policy confirmed live lets the legacy pair go.
func TestAnUnconfirmedGatewayPolicyLeavesTheLegacyOnesInPlace(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	client := r.client.(*fake.Clientset)
	for _, legacy := range []string{"my-agent-gateway-ingress", "my-agent-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Create(ctx, &networkingv1.NetworkPolicy{
			ObjectMeta: metav1.ObjectMeta{Name: legacy, Namespace: r.config.Namespace},
		}, metav1.CreateOptions{})
		require.NoError(t, err)
	}
	client.PrependReactor("get", "networkpolicies", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.(k8stesting.GetAction).GetName() == "my-agent-gateway-policy" {
			return true, nil, k8serrors.NewNotFound(networkingv1.Resource("networkpolicies"), "my-agent-gateway-policy")
		}
		return false, nil, nil
	})

	require.NoError(t, r.Reconcile(ctx, agent))
	for _, legacy := range []string{"my-agent-gateway-ingress", "my-agent-gateway-egress"} {
		_, err := client.NetworkingV1().NetworkPolicies(r.config.Namespace).Get(ctx, legacy, metav1.GetOptions{})
		assert.NoError(t, err, "%s stays while the merged policy is not confirmed live", legacy)
	}
}

// TEST_SCENARIO: a gateway reconciled while it carries no legacy policy must send no delete at all, so a settled agent costs no write for the migration that already ran.
func TestASettledGatewayReconcileDeletesNoLegacyPolicy(t *testing.T) {
	ctx := context.Background()
	agent := vmAgentCR()
	r, _, _ := setupVMReconciler(t, agent)
	require.NoError(t, r.Reconcile(ctx, agent))
	client := r.client.(*fake.Clientset)

	client.ClearActions()
	require.NoError(t, r.Reconcile(ctx, agent))
	for _, action := range client.Actions() {
		if del, ok := action.(k8stesting.DeleteAction); ok {
			assert.NotEqual(t, "networkpolicies", del.GetResource().Resource, "a settled pass sends no NetworkPolicy delete")
		}
	}
}
