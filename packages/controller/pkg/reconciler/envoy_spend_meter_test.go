package reconciler

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
)

// TEST_OVERVIEW: the spend meter runs on a model provider's chain, and it decides what counts against an owner's limit. A request it does not recognize is metered, because a provider adds endpoints and a limit must see them; only a request that cannot be billed is left out.

func spendMeterScript(t *testing.T, peers ...corev1.Secret) string {
	t.Helper()
	doc := renderWithChoices(t, gatewayChoices{}, append([]corev1.Secret{providerSecret(t)}, peers...)...)
	for _, f := range httpFiltersForHost(t, doc, "llm.example.com") {
		if f["name"] == spendMeterFilterName {
			return f["typed_config"].(map[string]any)["default_source_code"].(map[string]any)["inline_string"].(string)
		}
	}
	require.FailNow(t, "no spend meter on the provider's chain")
	return ""
}

func nonModelPeerSecret() corev1.Secret {
	s := withHostSDS(ownerSecret("platform-conn-files", "connection", "conn-files"), "llm.example.com")
	s.Annotations[envoyInjectionHostsAnn] = `[{"host":"llm.example.com","headerName":"X-Api-Key","pathPattern":"/files/*"}]`
	return s
}

// TEST_SCENARIO: a provider's new endpoint, or a batch submission, is not a path the meter knows, and a limit that never saw such a call would let it past. So an unrecognized request is billable, and its record says the path was not recognized.
func TestSpendMeter_BillsARequestItDoesNotRecognize(t *testing.T) {
	script := spendMeterScript(t)

	assert.Contains(t, script, `local UNRECOGNIZED = "unrecognized"`)
	assert.Contains(t, script, `  local dialect = dialect_of(path) or UNRECOGNIZED`)
	assert.Contains(t, script, `  md:set(NS, "billable", true)`)
}

// TEST_SCENARIO: a read asks the provider for nothing it charges for, and a token count is free, so neither is billed nor refused at a limit.
func TestSpendMeter_LeavesFreeRequestsOut(t *testing.T) {
	script := spendMeterScript(t)

	assert.Contains(t, script, `local FREE_TAILS = {"/count_tokens", "/input_tokens", "/count-tokens", "/cancel"}`)
	assert.Contains(t, script, `  if method == "GET" or method == "HEAD" or method == "OPTIONS" or method == "DELETE" then return true end`)
	assert.Contains(t, script, `    md:set(NS, "billable", false)`)
	require.Contains(t, script, "if costless(method, path) or")
	assert.Less(t, strings.Index(script, "if costless(method, path) or"), strings.Index(script, "dialect_of(path) or UNRECOGNIZED"),
		"a free request is recognised before its path is taken for an unrecognized one")
}

// TEST_SCENARIO: a host can carry a second Connection beside the model one, and a request addressed to it went out with that Connection's credential. It is no model spend, so nothing here bills it and no limit in this chain refuses it.
func TestSpendMeter_ExemptsAKnownNonModelConnection(t *testing.T) {
	script := spendMeterScript(t, nonModelPeerSecret())

	assert.Contains(t, script, `local OTHER_CONNECTIONS = {["conn-files"] = true}`)
	assert.Contains(t, script, `local CONNECTIONS = {["conn-litellm"] = "ibm-litellm"}`)
	assert.Contains(t, script, `      not_a_model_call = true`)
	assert.Contains(t, script, `  if costless(method, path) or not_a_model_call then`)
}

// TEST_SCENARIO: a request addressed to the model Connection is metered under that Connection's providers, as before.
func TestSpendMeter_MetersAModelConnectionAddress(t *testing.T) {
	script := spendMeterScript(t, nonModelPeerSecret())

	assert.NotContains(t, script, `["conn-litellm"] = true`, "the model Connection is never exempt")
	assert.Contains(t, script, `    if CONNECTIONS[conn] ~= nil then
      providers = CONNECTIONS[conn]`)
}

// TEST_SCENARIO: an address can name a Connection this chain does not hold: a stale one, another host's, or a made-up one. Such a request must not pass as another Connection's traffic, so the address is dropped before the exemption is decided, and the request is billable and checked against the limit like any unaddressed one.
func TestSpendMeter_MetersAnUnknownAddress(t *testing.T) {
	script := spendMeterScript(t, nonModelPeerSecret())

	forget := `  if conn ~= nil and CONNECTIONS[conn] == nil and not OTHER_CONNECTIONS[conn] then conn = nil end`
	require.Contains(t, script, forget)
	assert.Less(t, strings.Index(script, forget), strings.Index(script, `      not_a_model_call = true`))
	assert.Contains(t, script, `  md:set(NS, "billable", true)`)
}

// TEST_SCENARIO: an unaddressed request takes the chain's one metered Connection, and one on a host with several keeps the chain's providers, as before.
func TestSpendMeter_MetersAnUnaddressedRequest(t *testing.T) {
	script := spendMeterScript(t)

	assert.Contains(t, script, `local DEFAULT_CONN = "conn-litellm"`)
	assert.Contains(t, script, `local OTHER_CONNECTIONS = {}`)
	assert.Contains(t, script, `  elseif DEFAULT_CONN ~= "" then`)
	assert.Contains(t, script, `  local providers = CHAIN_PROVIDERS`)
}

// TEST_SCENARIO: every gateway sends its checks and its spend records to the release's one ext-authz Service, and the api-server tells Agents apart by the gRPC authority alone. So the HTTP check, the L4 check and the spend-record stream of a metered gateway each name the gateway's own Agent, and the cluster they share dials the release's Service; a consumer that named the shared host would have the api-server refuse it as no Agent.
func TestSpendMeter_EveryExtAuthzCallNamesItsAgent(t *testing.T) {
	doc := renderWithChoices(t, gatewayChoices{}, providerSecret(t))

	uses := map[string]string{}
	var walk func(v any, path string)
	walk = func(v any, path string) {
		switch x := v.(type) {
		case map[string]any:
			if g, ok := x["envoy_grpc"].(map[string]any); ok && strings.HasPrefix(g["cluster_name"].(string), "ext_authz_cluster") {
				uses[path] = g["authority"].(string)
			}
			name, _ := x["name"].(string)
			for k, val := range x {
				walk(val, path+"/"+name+k)
			}
		case []any:
			for _, val := range x {
				walk(val, path)
			}
		}
	}
	walk(doc, "")

	kinds := map[string]bool{}
	for path, authority := range uses {
		assert.Equal(t, bootstrapTestCfg.ExtAuthzHostFor("inst-1"), authority, "%s does not name its Agent", path)
		for _, kind := range []string{"envoy.filters.http.ext_authz", "envoy.filters.network.ext_authz", "envoy.access_loggers.http_grpc"} {
			if strings.Contains(path, kind) {
				kinds[kind] = true
			}
		}
	}
	assert.Len(t, kinds, 3, "a check or the spend-record stream was not found: %v", uses)

	for _, c := range doc["static_resources"].(map[string]any)["clusters"].([]any) {
		if c.(map[string]any)["name"] == "ext_authz_cluster" {
			assert.Equal(t, bootstrapTestCfg.ExtAuthzHost(), pinnedClusterHost(t, c.(map[string]any)))
			return
		}
	}
	require.FailNow(t, "no ext_authz_cluster")
}
