package reconciler

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	"sigs.k8s.io/yaml"
)

// TEST_OVERVIEW: an owner gateway runs one Envoy for every vm Agent of an owner. Each agent gets its own listeners and clusters, named after it, on its own proxy port. Envoy rejects a whole file when two resources share a name, so a collision would take every agent of the owner down. The harness boundary between the agents of one owner is the guard each agent's listener routes the harness to.

func ownerTestAgents() []ownerGatewayAgent {
	gh := withHostSDS(ownerSecret("platform-conn-gh", "connection", "gh"), "api.github.com")
	gh.Annotations[envoyInjectionHostsAnn] = `[{"host":"api.github.com","headerName":"Authorization"}]`
	chains := func() []envoyHostChain { return chainsFromSecrets([]corev1.Secret{gh}, []string{"l7.example"}) }
	return []ownerGatewayAgent{
		{Name: "agent-a", ProxyPort: 20000, Chains: chains()},
		{Name: "agent-b", ProxyPort: 20002, Chains: chains()},
	}
}

func resourcesOf(t *testing.T, doc string) []map[string]any {
	t.Helper()
	var parsed struct {
		Resources []map[string]any `json:"resources"`
	}
	require.NoError(t, yaml.Unmarshal([]byte(doc), &parsed))
	return parsed.Resources
}

func collectStrings(v any, key string, out map[string]int) {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			if s, ok := val.(string); ok && k == key {
				out[s]++
			}
			collectStrings(val, key, out)
		}
	case []any:
		for _, val := range x {
			collectStrings(val, key, out)
		}
	}
}

// TEST_SCENARIO: two agents with the same Connection render the same chains, so only the agent suffix keeps their listeners, clusters and stat prefixes apart. No listener name, cluster name or stat prefix may appear twice in the owner's files, or Envoy refuses them all.
func TestRenderOwnerGateway_NamesNeverCollide(t *testing.T) {
	cfg := telemetryTestCfg()
	got, err := renderOwnerGateway(ownerTestAgents(), cfg, nil)
	require.NoError(t, err)

	listenerNames, clusterNames, statPrefixes := map[string]int{}, map[string]int{}, map[string]int{}
	for _, l := range resourcesOf(t, got.LDS) {
		listenerNames[l["name"].(string)]++
		collectStrings(l, "stat_prefix", statPrefixes)
	}
	for _, c := range resourcesOf(t, got.CDS) {
		clusterNames[c["name"].(string)]++
	}
	for _, c := range bootstrapClusters(t, mustParseBootstrap(t, got.Bootstrap)) {
		clusterNames[c["name"].(string)]++
	}
	for _, m := range []map[string]int{listenerNames, clusterNames, statPrefixes} {
		for name, n := range m {
			assert.Equal(t, 1, n, "%s appears %d times", name, n)
		}
	}
	assert.Contains(t, listenerNames, "agent_egress_agent-a")
	assert.Contains(t, listenerNames, "agent_egress_agent-b")
	assert.Contains(t, clusterNames, "ext_authz_cluster_agent-b")
	assert.Len(t, got.Revisions, 2)
	assert.NotEqual(t, got.Revisions["agent-a"], got.Revisions["agent-b"])
}

// TEST_SCENARIO: every agent's ext_authz checks and spend records name the agent for the api-server, so no agent's filters may name another agent's cluster or authority, though all of them dial the release's one ext-authz Service.
func TestRenderOwnerGateway_EachListenerNamesOnlyItsOwnAgent(t *testing.T) {
	got, err := renderOwnerGateway(ownerTestAgents(), bootstrapTestCfg, nil)
	require.NoError(t, err)
	for _, l := range resourcesOf(t, got.LDS) {
		name := l["name"].(string)
		own, other := "agent-a", "agent-b"
		if strings.HasSuffix(name, "agent-b") {
			own, other = other, own
		}
		raw, _ := yaml.Marshal(l)
		assert.NotContains(t, string(raw), other, "listener %s names the sibling", name)
		assert.Contains(t, string(raw), own)
	}
}

// TEST_SCENARIO: every gateway dials the release's one ext-authz Service, so an owner's members share one address and each keeps its own cluster name. The Agent reaches the api-server in the gRPC authority of the check, which names the agent's own ext-authz Service.
func TestRenderOwnerGateway_ExtAuthzDialsTheReleaseService(t *testing.T) {
	require.Equal(t, "agent-a", ownerTestAgents()[0].Name)
	require.Equal(t, "agent-b", ownerTestAgents()[1].Name)
	got, err := renderOwnerGateway(ownerTestAgents(), bootstrapTestCfg, nil)
	require.NoError(t, err)

	clusters := 0
	for _, c := range resourcesOf(t, got.CDS) {
		name, _ := c["name"].(string)
		if !strings.HasPrefix(name, "ext_authz_cluster") {
			continue
		}
		clusters++
		assert.Equal(t, bootstrapTestCfg.ExtAuthzHost(), pinnedClusterHost(t, c), "cluster %s does not dial the release's ext-authz Service", name)
	}
	assert.Equal(t, 2, clusters, "one ext-authz cluster per member")

	authorities := map[string]int{}
	for _, l := range resourcesOf(t, got.LDS) {
		collectStrings(l, "authority", authorities)
	}
	for authority := range authorities {
		assert.Contains(t, []string{bootstrapTestCfg.ExtAuthzHostFor("agent-a"), bootstrapTestCfg.ExtAuthzHostFor("agent-b")}, authority, "a check names no Agent, or dials the agent's own host")
	}
	assert.Len(t, authorities, 2, "the checks of both members were not all found")
}

func guardRoutes(t *testing.T, lds, agent string) []any {
	t.Helper()
	for _, l := range resourcesOf(t, lds) {
		if l["name"] != "harness_guard_"+agent {
			continue
		}
		hcm := l["filter_chains"].([]any)[0].(map[string]any)["filters"].([]any)[0].(map[string]any)["typed_config"].(map[string]any)
		assert.Equal(t, "REJECT_REQUEST", hcm["path_with_escaped_slashes_action"])
		assert.Equal(t, true, hcm["normalize_path"])
		return hcm["route_config"].(map[string]any)["virtual_hosts"].([]any)[0].(map[string]any)["routes"].([]any)
	}
	t.Fatalf("no harness guard for %s", agent)
	return nil
}

func guardAdmits(routes []any, path string) bool {
	for _, r := range routes {
		route := r.(map[string]any)
		if strings.HasPrefix(path, route["match"].(map[string]any)["prefix"].(string)) {
			return route["route"] != nil
		}
	}
	return false
}

// TEST_SCENARIO: the mesh sees one principal for every agent of the owner, so the guard is what keeps an agent off a sibling's harness paths. Its own path reaches the harness stamped with its name; a sibling's path, a path that only starts like its own, and any other path are refused at the gateway.
func TestRenderOwnerGateway_HarnessGuardRefusesSiblingPath(t *testing.T) {
	got, err := renderOwnerGateway(ownerTestAgents(), bootstrapTestCfg, nil)
	require.NoError(t, err)
	routes := guardRoutes(t, got.LDS, "agent-a")
	assert.True(t, guardAdmits(routes, "/api/agents/agent-a/runtime/trpc"))
	assert.False(t, guardAdmits(routes, "/api/agents/agent-b/runtime/trpc"))
	assert.False(t, guardAdmits(routes, "/api/agents/agent-a-evil/x"))
	assert.False(t, guardAdmits(routes, "/api/agents/"))
	assert.False(t, guardAdmits(routes, "/healthz"))
	stamp := routes[0].(map[string]any)["request_headers_to_add"].([]any)[0].(map[string]any)["header"].(map[string]any)
	assert.Equal(t, harnessGuardHeader, stamp["key"])
	assert.Equal(t, "agent-a", stamp["value"])
}

// TEST_SCENARIO: a guest can name the harness by another spelling, an IP or a short name, which skips the guard's route. Such a request must never carry the guard's stamp, so every route that can reach the harness outside the guard strips the header the agent's harness policy requires, and both harness routes on the agent listener lead into the guard.
func TestRenderOwnerGateway_OnlyTheGuardStampsTheAgent(t *testing.T) {
	got, err := renderOwnerGateway(ownerTestAgents(), bootstrapTestCfg, nil)
	require.NoError(t, err)
	for _, l := range resourcesOf(t, got.LDS) {
		name := l["name"].(string)
		raw, _ := yaml.Marshal(l)
		if strings.HasPrefix(name, "harness_guard_") {
			continue
		}
		var routeConfigs []map[string]any
		var walk func(v any)
		walk = func(v any) {
			switch x := v.(type) {
			case map[string]any:
				if _, ok := x["virtual_hosts"]; ok {
					routeConfigs = append(routeConfigs, x)
				}
				for _, val := range x {
					walk(val)
				}
			case []any:
				for _, val := range x {
					walk(val)
				}
			}
		}
		walk(l)
		for _, rc := range routeConfigs {
			if rc["name"] == "forward_otel_collector" {
				continue
			}
			rcRaw, _ := yaml.Marshal(rc)
			assert.Contains(t, string(rcRaw), harnessGuardHeader, "route config %v in %s must strip the guard header", rc["name"], name)
		}
		if strings.HasPrefix(name, "agent_egress_") {
			agent := strings.TrimPrefix(name, "agent_egress_")
			assert.Equal(t, 2, strings.Count(string(raw), "cluster: harness_guard_"+agent))
			assert.NotContains(t, string(raw), "harness_passthrough")
		}
	}
}

// TEST_SCENARIO: an owner gateway serves several agents in one Envoy, told apart only by the listener port. Each agent's OTLP route lives on its own listener, so its export carries its own attribution stamp and never a sibling's, and the route names stay apart so the access-log filter of one agent never matches another's route.
func TestRenderOwnerGateway_EachAgentsOTLPRouteStampsItself(t *testing.T) {
	got, err := renderOwnerGateway(ownerTestAgents(), telemetryTestCfg(), nil)
	require.NoError(t, err)
	seen := map[string]bool{}
	for _, l := range resourcesOf(t, got.LDS) {
		name := l["name"].(string)
		agent, ok := strings.CutPrefix(name, "agent_egress_")
		if !ok {
			continue
		}
		hcm := l["filter_chains"].([]any)[len(l["filter_chains"].([]any))-1].(map[string]any)["filters"].([]any)[0].(map[string]any)["typed_config"].(map[string]any)
		rc := hcm["route_config"].(map[string]any)
		var otlp map[string]any
		for _, r := range rc["virtual_hosts"].([]any)[0].(map[string]any)["routes"].([]any) {
			if r.(map[string]any)["match"].(map[string]any)["prefix"] == "/__platform_otlp/" {
				otlp = r.(map[string]any)
			}
		}
		require.NotNil(t, otlp, name)
		assert.Equal(t, "gateway_otlp_"+agent, otlp["name"])
		assert.Equal(t, "otel_collector", otlp["route"].(map[string]any)["cluster"], "the collector cluster is the owner's shared one")
		assert.Equal(t, []any{map[string]any{
			"header":        map[string]any{"key": "x-platform-agent-id", "value": agent},
			"append_action": "OVERWRITE_IF_EXISTS_OR_ADD",
		}}, rc["request_headers_to_add"])
		seen[agent] = true
	}
	assert.Equal(t, map[string]bool{"agent-a": true, "agent-b": true}, seen)
}

// TEST_SCENARIO: the readiness probe compares the body of an agent's health path with the revision rendered for it, so the listener must answer that path with exactly that revision, and a change to one agent's chains must change only that agent's revision.
func TestRenderOwnerGateway_HealthPathServesTheRevision(t *testing.T) {
	agents := ownerTestAgents()
	before, err := renderOwnerGateway(agents, bootstrapTestCfg, nil)
	require.NoError(t, err)
	assert.Contains(t, before.LDS, `"inline_string":"`+before.Revisions["agent-a"]+`"`)
	agents[1].Chains = agents[1].Chains[:1]
	after, err := renderOwnerGateway(agents, bootstrapTestCfg, nil)
	require.NoError(t, err)
	assert.Equal(t, before.Revisions["agent-a"], after.Revisions["agent-a"])
	assert.NotEqual(t, before.Revisions["agent-b"], after.Revisions["agent-b"])
}

// TEST_SCENARIO: every agent of an owner shares one Secret of at most 1 MiB, and an owner past it is refused, so the bootstrap, listener and cluster files are compact JSON, which Envoy reads as YAML: block YAML's indentation made the listener file almost a third larger and refused owners with fewer agents.
func TestRenderOwnerGateway_FilesAreCompactJSON(t *testing.T) {
	got, err := renderOwnerGateway(ownerTestAgents(), telemetryTestCfg(), nil)
	require.NoError(t, err)
	for name, file := range map[string]string{ownerGatewayBootstrap: got.Bootstrap, ownerGatewayLDSKey: got.LDS, ownerGatewayCDSKey: got.CDS} {
		assert.True(t, json.Valid([]byte(file)), name)
		assert.NotContains(t, file, "\n", name)
	}
	assert.Len(t, resourcesOf(t, got.LDS), 6, "the YAML reader the tests share reads the same listeners")
}

// TEST_SCENARIO: the owner's files and its credentials are one Secret mounted once, its credential keys prefixed by the Secret they came from, so the SDS file each chain reads is that flat name beside the listener file that names it, in the one directory the pod mounts.
func TestRenderOwnerGateway_CredentialsReadFromTheOwnerSecret(t *testing.T) {
	got, err := renderOwnerGateway(ownerTestAgents(), bootstrapTestCfg, nil)
	require.NoError(t, err)
	assert.Contains(t, got.LDS, `"path":"`+ownerGatewayCredentialRoot+"/platform-conn-gh."+sdsFileKeyForHost("api.github.com")+`"`)
	assert.NotContains(t, got.LDS, "/cred-")
	assert.Contains(t, got.LDS, "tls_certificate_sds_secret_configs")
	assert.NotContains(t, got.LDS, "/tls.key")
}

// TEST_SCENARIO: a credential file that reaches a pod after the listener naming it was loaded leaves a provider that never reads it, and nothing but a replaced listener builds that provider again. The generation is carried by the internal listener alone, the one whose chains hold the credentials providers, and only for the agent it was decided for: another agent's file is byte-identical, and every listener this agent does not own is untouched.
func TestRenderOwnerGateway_AGenerationReplacesOnlyTheInternalListener(t *testing.T) {
	agents := ownerTestAgents()
	plain, err := renderOwnerGateway(agents, bootstrapTestCfg, &ownerGatewayRepairPlan{version: ownerGatewayTemplateRev + "-repair-1"})
	require.NoError(t, err)
	regenerated, err := renderOwnerGateway(agents, bootstrapTestCfg, &ownerGatewayRepairPlan{
		version: ownerGatewayTemplateRev + "-repair-1",
		agents:  map[string]*ownerGatewayRepair{"agent-a": {Repaired: 1}},
	})
	require.NoError(t, err)
	require.NotEqual(t, plain.LDS, regenerated.LDS)

	generationOf := func(listener map[string]any) string {
		metadata, _ := listener["metadata"].(map[string]any)
		filter, _ := metadata["filter_metadata"].(map[string]any)
		platform, _ := filter["platform"].(map[string]any)
		value, _ := platform["repair_generation"].(string)
		return value
	}
	seen := map[string]string{}
	for _, listener := range resourcesOf(t, regenerated.LDS) {
		name, _ := listener["name"].(string)
		seen[name] = generationOf(listener)
	}
	assert.Equal(t, "1", seen["tls_inspect_internal_agent-a"], "the agent's terminating chains are rebuilt, and its providers with them")
	assert.Empty(t, seen["tls_inspect_internal_agent-b"], "no other agent is touched")
	assert.Len(t, seen, 6)
	assert.Empty(t, seen["agent_egress_agent-a"], "the listener a request arrives on is not replaced, so its connections are not drained")

	// TEST_SCENARIO: another agent's listeners and every cluster are byte-identical, so one agent's recovery costs no other agent its connections.
	listenerNamed := func(doc, name string) string {
		for _, listener := range resourcesOf(t, doc) {
			if listener["name"] == name {
				raw, _ := yaml.Marshal(listener)
				return string(raw)
			}
		}
		return ""
	}
	for _, name := range []string{"agent_egress_agent-b", "harness_guard_agent-b", "tls_inspect_internal_agent-b"} {
		require.NotEmpty(t, listenerNamed(plain.LDS, name), name)
		assert.Equal(t, listenerNamed(plain.LDS, name), listenerNamed(regenerated.LDS, name), name+" is byte-identical")
	}
	assert.Equal(t, plain.CDS, regenerated.CDS, "no cluster moves")
	assert.NotContains(t, plain.LDS, "repair_generation", "an ordinary render carries no generation")
}

// TEST_SCENARIO: every agent of an owner shares one Envoy, one loopback and one pod address, so a dial through a sibling's forward proxy arrives at the pod's loopback or its own address and would enter that listener as a machine does. The chains of an agent's outer listener therefore admit only connections from outside the pod, while the internal listeners, which the pod's own routes reach, and the health listener, which the kubelet probes, keep admitting them.
func TestRenderOwnerGateway_OuterListenerAdmitsOnlyExternalSources(t *testing.T) {
	got, err := renderOwnerGateway(ownerTestAgents(), bootstrapTestCfg, nil)
	require.NoError(t, err)
	outerChains := 0
	for _, l := range resourcesOf(t, got.LDS) {
		name := l["name"].(string)
		raw, _ := yaml.Marshal(l)
		if !strings.HasPrefix(name, "agent_egress_") {
			assert.NotContains(t, string(raw), "source_type", "%s is reached from inside the pod", name)
			continue
		}
		for i, c := range l["filter_chains"].([]any) {
			match, _ := c.(map[string]any)["filter_chain_match"].(map[string]any)
			assert.Equal(t, "EXTERNAL", match["source_type"], "chain %d of %s", i, name)
			if i == 0 {
				assert.Equal(t, "tls", match["transport_protocol"], "the transparent-TLS match keeps its own key")
			}
			outerChains++
		}
	}
	assert.Equal(t, 4, outerChains, "the transparent-TLS chain and the proxy chain of each of the two agents")
	assert.NotContains(t, got.Bootstrap, "source_type", "the kubelet probes the shared health listener from the node")
}

// TEST_SCENARIO: a per-agent gateway is the only workload of its pod, so its listener has no sibling to keep out and its render stays byte for byte what it was.
func TestRenderEnvoyBootstrap_AgentGatewayCarriesNoSourceType(t *testing.T) {
	got, err := renderEnvoyBootstrap("agent-a", "", bootstrapTestCfg, nil, true)
	require.NoError(t, err)
	assert.NotContains(t, got, "source_type")
}
