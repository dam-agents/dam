package reconciler

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

// TEST_OVERVIEW: a vm Agent's machine reaches the network through its gateway without proxy settings. The gateway resolves every name to itself and never upstream, accepts TLS on a transparent port that feeds the same egress-checked chains a CONNECT does, and routes plain HTTP by Host on the proxy listener; the Service, the gateway's ingress policy and the runner's egress policy open exactly those ports; and container Agents get none of it.

func bootstrapListeners(t *testing.T, doc map[string]any) map[string]map[string]any {
	t.Helper()
	sr, _ := doc["static_resources"].(map[string]any)
	raw, _ := sr["listeners"].([]any)
	out := map[string]map[string]any{}
	for _, l := range raw {
		if m, ok := l.(map[string]any); ok {
			out[m["name"].(string)] = m
		}
	}
	return out
}

// TEST_SCENARIO: raw TLS arriving at the proxy port must land in the internal listener a CONNECT is unwrapped into, while a CONNECT or a plain HTTP request keeps the proxy's own chain; where every chain that dials a host of the agent's choosing — credential chains and the SNI-miss chain that holds a never-approved host — runs its egress check before dialing. The telemetry collector's chain is the one without a check, and it reaches only the platform's own collector. A listener that dialed anything itself would be a way around approval.
func TestTransparentTLSFeedsTheEgressCheckedChainsOnlyForAMachine(t *testing.T) {
	cfg := *bootstrapTestCfg
	cfg.TelemetryCollectorHost = "platform-clickstack-collector.platform.svc.cluster.local"
	cfg.TelemetryCollectorPort = 4318
	vm, err := renderEnvoyBootstrap("inst-1", "", &cfg, []envoyHostChain{credentialedChain("platform-conn-github", "github.com")}, true)
	require.NoError(t, err)
	listeners := bootstrapListeners(t, mustParseBootstrap(t, vm))
	require.Len(t, listeners, 2, "TLS without CONNECT arrives on the proxy listener, not on a listener of its own")
	outer := listeners["agent_egress"]
	inspectors := outer["listener_filters"].([]any)
	require.Len(t, inspectors, 1)
	assert.Equal(t, "envoy.filters.listener.tls_inspector", inspectors[0].(map[string]any)["name"])

	outerChains := outer["filter_chains"].([]any)
	require.Len(t, outerChains, 2)
	tlsChain := outerChains[0].(map[string]any)
	assert.Equal(t, map[string]any{"transport_protocol": "tls"}, tlsChain["filter_chain_match"])
	filters := tlsChain["filters"].([]any)
	require.Len(t, filters, 1, "nothing may run before the internal listener's own egress checks")
	proxy := filters[0].(map[string]any)["typed_config"].(map[string]any)
	assert.Equal(t, "tls_inspect_internal", proxy["cluster"])
	proxyChain := outerChains[1].(map[string]any)
	assert.Nil(t, proxyChain["filter_chain_match"], "everything that is not TLS keeps the proxy's own chain")
	assert.Equal(t, "envoy.filters.network.http_connection_manager", proxyChain["filters"].([]any)[0].(map[string]any)["name"])

	internal := listeners["tls_inspect_internal"]
	unchecked := 0
	for _, c := range internal["filter_chains"].([]any) {
		chain := c.(map[string]any)
		first := chain["filters"].([]any)[0].(map[string]any)
		if chain["name"] == "terminate_otel_collector" {
			unchecked++
			match := chain["filter_chain_match"].(map[string]any)["server_names"].([]any)
			assert.Equal(t, []any{cfg.TelemetryCollectorHost}, match, "the unchecked chain reaches the platform's collector and nothing else")
			continue
		}
		if first["name"] == "envoy.filters.network.http_connection_manager" {
			httpFilters := first["typed_config"].(map[string]any)["http_filters"].([]any)
			assert.Equal(t, "envoy.filters.http.ext_authz", httpFilters[0].(map[string]any)["name"],
				"a terminating chain checks egress before injecting or dialing")
			continue
		}
		assert.Equal(t, "envoy.filters.network.ext_authz", first["name"],
			"the SNI-miss chain checks egress before it passes anything through")
	}
	assert.Equal(t, 1, unchecked, "the collector chain is the only one without an egress check")

	container, err := renderEnvoyBootstrap("inst-1", "", bootstrapTestCfg, nil, false)
	require.NoError(t, err)
	containerOuter := bootstrapListeners(t, mustParseBootstrap(t, container))["agent_egress"]
	assert.Nil(t, containerOuter["listener_filters"], "a container agent's proxy listener is unchanged")
	assert.Len(t, containerOuter["filter_chains"].([]any), 1)
}

// TEST_SCENARIO: a name no public resolver could answer does not exist, so a cluster inside the machine falls back to its own search list for `<service>.<namespace>.svc` instead of dialing the gateway; every name that could be public still resolves to the gateway. The patterns are read out of the Corefile as CoreDNS reads them, so a quoting slip that turns them into something else fails here.
func TestTheMachineResolverDeniesNamesThatCannotBePublic(t *testing.T) {
	corefile := machineDNSCorefile(bootstrapTestCfg)
	var patterns []*regexp.Regexp
	for _, line := range strings.Split(corefile, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && fields[0] == "match" {
			patterns = append(patterns, regexp.MustCompile(strings.Trim(fields[1], `"`)))
		}
	}
	require.NotEmpty(t, patterns)
	denied := func(name string) bool {
		for _, p := range patterns {
			if p.MatchString(name) {
				return true
			}
		}
		return false
	}
	for _, name := range []string{"agent-1.agents.svc.", "api.platform.svc.cluster.local.", "postgres.", "localhost.", "printer.local.", "db.internal.", "x.test.", "router.home.arpa."} {
		assert.True(t, denied(name), "%s must not exist", name)
	}
	for _, name := range []string{"github.com.", "api.anthropic.com.", "my-svc.com.", "svc.example.com.", "local.example.org.", "homexarpa.com.", "internal.company.io."} {
		assert.False(t, denied(name), "%s must still resolve to the gateway", name)
	}
	assert.Contains(t, corefile, "rcode NXDOMAIN\n        fallthrough", "without fallthrough every other name fails instead of reaching the A template")
}

// TEST_SCENARIO: the machine resolver is what closes DNS exfiltration. It must answer every A with the gateway's address from the controller, refuse every type that could carry an answer back, and hold no plugin that forwards, recurses or logs — so a name the agent looks up never leaves the gateway and is never written anywhere.
func TestTheMachineResolverAnswersLocallyAndForwardsNothing(t *testing.T) {
	corefile := machineDNSCorefile(bootstrapTestCfg)
	for _, plugin := range []string{"forward", "proxy", "grpc", "etcd", "kubernetes", "file", "log", "dnstap", "hosts"} {
		for _, line := range strings.Split(corefile, "\n") {
			if fields := strings.Fields(line); len(fields) > 0 {
				assert.NotEqual(t, plugin, fields[0], "the resolver carries the %q plugin", plugin)
			}
		}
	}
	assert.Contains(t, corefile, "template IN A {")
	assert.Contains(t, corefile, "IN A {$"+machineDNSGatewayIPEnv+"}")
	assert.Contains(t, corefile, "template ANY ANY {\n        rcode REFUSED")

	cm, err := BuildEnvoyBootstrapConfigMap("inst-1", "", bootstrapTestCfg, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	require.NoError(t, err)
	assert.Equal(t, corefile, cm.Data[machineDNSCorefileKey], "every Agent is a machine, so every gateway resolves for one")
}

// TEST_SCENARIO: the resolver runs beside Envoy only in a machine's gateway, answers with the address it was handed, and keeps a single capability. It states no uid, so OpenShift's restricted policy can assign one from the namespace range; a stated uid would fit no SCC the gateway may use. CoreDNS's binary carries the bind capability as a file capability, which the kernel refuses to exec outside the bounding set — dropping it too leaves a gateway pod that never starts.
func TestTheResolverSidecarRunsOnlyInAMachinesGateway(t *testing.T) {
	ss := BuildGatewayStatefulSet("my-instance", testOwner, false, "172.30.1.2", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	containers := ss.Spec.Template.Spec.Containers
	require.Len(t, containers, 2)
	dns := containers[1]
	assert.Equal(t, "machine-dns", dns.Name)
	assert.Equal(t, testConfig.MachineDNSImage, dns.Image)
	assert.Equal(t, []corev1.EnvVar{{Name: machineDNSGatewayIPEnv, Value: "172.30.1.2"}}, dns.Env)
	assert.Equal(t, []corev1.Capability{"ALL"}, dns.SecurityContext.Capabilities.Drop)
	assert.Equal(t, []corev1.Capability{"NET_BIND_SERVICE"}, dns.SecurityContext.Capabilities.Add)
	assert.True(t, *dns.SecurityContext.RunAsNonRoot)
	assert.Nil(t, dns.SecurityContext.RunAsUser)
	assert.Nil(t, dns.SecurityContext.RunAsGroup)
	assert.True(t, *dns.SecurityContext.ReadOnlyRootFilesystem)
	assert.False(t, *dns.SecurityContext.AllowPrivilegeEscalation, "a process that cannot gain privilege cannot leave its own")
	assert.Equal(t, corev1.SeccompProfileTypeRuntimeDefault, dns.SecurityContext.SeccompProfile.Type)

	container := BuildGatewayStatefulSet("my-instance", testOwner, false, "", testConfig, configMapOwnerRef(testOwnerCM), nil, nil, gatewayChoices{})
	assert.Len(t, container.Spec.Template.Spec.Containers, 1)
}

// TEST_SCENARIO: once every name resolves to the gateway, a machine connects to it on the ordinary ports. 443 and 80 both reach the proxy listener, which hands TLS to the internal listener and routes plain HTTP by Host, and 53 the resolver over UDP and TCP.
func TestAMachinesGatewayServiceCarriesTheOrdinaryPorts(t *testing.T) {
	svc := BuildGatewayService("my-instance", testConfig, configMapOwnerRef(testOwnerCM))
	got := map[string]string{}
	for _, p := range svc.Spec.Ports {
		got[string(p.Protocol)+"/"+itoa(p.Port)] = p.TargetPort.String()
	}
	assert.Equal(t, map[string]string{
		"/" + itoa(int32(testConfig.EnvoyPort)): itoa(int32(testConfig.EnvoyPort)),
		"TCP/80":                                itoa(int32(testConfig.EnvoyPort)),
		"TCP/443":                               itoa(int32(testConfig.EnvoyPort)),
		"UDP/53":                                itoa(gatewayMachineDNSPort),
		"TCP/53":                                itoa(gatewayMachineDNSPort),
	}, got)

}

// TEST_SCENARIO: an existing gateway Service is never recreated, because its ClusterIP is what a machine's allowlist and resolver name. A gateway that predates transparent egress gains the ports in place, keeping its address, and one already carrying them is left untouched.
func TestAnExistingGatewayServiceGainsThePortsInPlace(t *testing.T) {
	old := BuildGatewayService("my-instance", testConfig, configMapOwnerRef(testOwnerCM))
	old.Spec.ClusterIP = "172.30.9.9"
	client := fake.NewSimpleClientset(old)

	r := NewAgentReconciler(client, nil, newFakeMetadata(client, nil), testConfig)
	desired := BuildGatewayService("my-instance", testConfig, configMapOwnerRef(testOwnerCM))
	live, err := r.reconcileGatewayService(context.Background(), desired, "")
	require.NoError(t, err)
	assert.Equal(t, "172.30.9.9", live.Spec.ClusterIP)
	assert.Len(t, live.Spec.Ports, 5)

	stored, err := client.CoreV1().Services(testConfig.Namespace).Get(context.Background(), old.Name, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Len(t, stored.Spec.Ports, 5)
	assert.True(t, sameServicePorts(stored.Spec.Ports, desired.Spec.Ports))

	client.ClearActions()
	_, err = r.reconcileGatewayService(context.Background(), desired, "")
	require.NoError(t, err)
	assert.Equal(t, 1, countActions(client.Actions(), "get", "services"), "unchanged gateway Service reconcile makes one live GET")
	assert.Zero(t, countActions(client.Actions(), "update", ""), "a Service already carrying the ports must not be rewritten")
}

func itoa(n int32) string { return strconv.Itoa(int(n)) }

// TEST_SCENARIO: one owner resolver serves every vm Agent of the owner, each on its own port, and each port must answer with that agent's own gateway address, never a sibling's, with no forward or log plugin in any block. CoreDNS must reread the file on its own, so an agent added or removed never restarts the resolver.
func TestTheOwnerResolverAnswersEachPortWithItsOwnAgent(t *testing.T) {
	corefile := ownerResolverCorefile([]ownerResolverBlock{{Port: 20003, ClusterIP: "10.43.0.2"}, {Port: 20001, ClusterIP: "10.43.0.1"}})
	blocks := strings.Split(strings.TrimSpace(corefile), "\n}\n")
	require.Len(t, blocks, 2)
	assert.True(t, strings.HasPrefix(blocks[0], ".:20001 {"))
	assert.Contains(t, blocks[0], "IN A 10.43.0.1\"")
	assert.NotContains(t, blocks[0], "10.43.0.2")
	assert.True(t, strings.HasPrefix(blocks[1], ".:20003 {"))
	assert.Contains(t, blocks[1], "IN A 10.43.0.2\"")
	assert.NotContains(t, blocks[1], "10.43.0.1")
	for _, block := range blocks {
		assert.Contains(t, block, "reload 2s")
		assert.Contains(t, block, "rcode REFUSED")
		for _, line := range strings.Split(block, "\n") {
			if fields := strings.Fields(line); len(fields) > 0 {
				assert.NotContains(t, []string{"forward", "proxy", "log", "dnstap", "file", "hosts"}, fields[0])
			}
		}
	}
	empty := ownerResolverCorefile(nil)
	assert.Contains(t, empty, "rcode REFUSED")
	assert.NotContains(t, empty, "IN A")
}

// TEST_SCENARIO: an Agent names the api-server Service of its own install over HTTPS, so the machine resolver answers that one name with the gateway's address — and keeps refusing every other cluster-internal name, so nothing in the machine can reach a Service by asking for it.
func TestTheMachineResolverAnswersTheInstallsOwnService(t *testing.T) {
	corefile := machineDNSCorefile(bootstrapTestCfg)
	host := bootstrapTestCfg.APIServerHost()

	quoted := regexp.QuoteMeta(host)
	assert.Contains(t, corefile, `match "^`+quoted+`\.$"`)
	assert.Less(t,
		strings.Index(corefile, `match "^`+quoted+`\.$"`),
		strings.Index(corefile, "rcode NXDOMAIN"),
		"the answer comes before the rule that refuses cluster names")

	ownerCorefile := ownerResolverCorefile([]ownerResolverBlock{{Port: 20001, ClusterIP: "10.43.0.1", ClusterService: host}})
	assert.Contains(t, ownerCorefile, `match "^`+quoted+`\.$"`)
	assert.Contains(t, ownerCorefile, "IN A 10.43.0.1")
}
