// TEST_OVERVIEW: the gateway of a Restricted Agent decrypts every host, so the egress check reads each request whole. The suite renders the gateway's Envoy config and holds what that needs: the chain that passed an unknown host through undecrypted is gone, a chain that terminates any server name with a certificate fetched on demand takes its place, its check gets the server name and the start of the body, its handshake has a deadline, and the Agent's mark rolls the gateway. An Agent that is not restricted renders what it rendered before.
package reconciler

import (
	"os"
	"testing"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func restrictedAgent() *apiv1.Agent {
	return &apiv1.Agent{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{apiv1.AnnRestricted: "true"}}}
}

func chainNames(t *testing.T, doc map[string]any) []string {
	t.Helper()
	var names []string
	for _, fc := range internalFilterChains(t, doc) {
		names = append(names, fc["name"].(string))
	}
	return names
}

// TEST_SCENARIO: a Restricted Agent's gateway has no chain that forwards a host undecrypted, so no request of the agent leaves without the check reading it; the chain that terminates any host stands in its place, after the chains of its Connections, which still carry their credentials.
func TestDecryptAny_ReplacesThePassThroughChain(t *testing.T) {
	doc := renderWithChoices(t, gatewayChoicesOf(restrictedAgent()), githubSecret())

	names := chainNames(t, doc)
	assert.NotContains(t, names, "l4_authz_passthrough")
	assert.Equal(t, "terminate_any", names[len(names)-1])
	assert.NotEmpty(t, httpFiltersForHost(t, doc, "api.github.com"))

	ordinary := chainNames(t, renderWithChoices(t, gatewayChoicesOf(&apiv1.Agent{}), githubSecret()))
	assert.Contains(t, ordinary, "l4_authz_passthrough")
	assert.NotContains(t, ordinary, "terminate_any")
}

// TEST_SCENARIO: the chain gets its certificate per server name from the api-server at the address that names this Agent, with both kinds of session resumption off, which Envoy demands of the selector, and a handshake deadline, since a certificate the api-server refuses is never answered. A handshake without a server name asks for a name the api-server refuses.
func TestDecryptAny_FetchesItsCertificateOnDemand(t *testing.T) {
	doc := renderWithChoices(t, gatewayChoicesOf(restrictedAgent()))
	chain := filterChainNamed(t, doc, "terminate_any")

	assert.Nil(t, chain["filter_chain_match"])
	assert.Equal(t, decryptAnyHandshakeTimeout, chain["transport_socket_connect_timeout"])
	tls := chain["transport_socket"].(map[string]any)["typed_config"].(map[string]any)
	assert.Equal(t, true, tls["disable_stateless_session_resumption"])
	assert.Equal(t, true, tls["disable_stateful_session_resumption"])
	selector := tls["common_tls_context"].(map[string]any)["custom_tls_certificate_selector"].(map[string]any)
	assert.Equal(t, "envoy.tls.certificate_selectors.on_demand_secret", selector["name"])
	cfg := selector["typed_config"].(map[string]any)
	grpc := cfg["config_source"].(map[string]any)["api_config_source"].(map[string]any)["grpc_services"].([]any)[0].(map[string]any)["envoy_grpc"].(map[string]any)
	assert.Equal(t, "certificate_cluster", grpc["cluster_name"])
	assert.Equal(t, bootstrapTestCfg.ExtAuthzHostFor("inst-1"), grpc["authority"])
	mapper := cfg["certificate_mapper"].(map[string]any)
	assert.Equal(t, "envoy.tls.certificate_mappers.sni", mapper["name"])
	assert.Equal(t, decryptAnyNoServerName, mapper["typed_config"].(map[string]any)["default_value"])
	assert.NotContains(t, decryptAnyNoServerName, ".")

	var clusters []string
	for _, c := range doc["static_resources"].(map[string]any)["clusters"].([]any) {
		clusters = append(clusters, c.(map[string]any)["name"].(string))
	}
	assert.Contains(t, clusters, "certificate_cluster")
}

// TEST_SCENARIO: the check on the chain reads the server name, so a Host header that names another host is refused, and the start of the body with a mark when there was more, so the check itself refuses an outside request it cannot show whole and a large upload to a host inside the organization still passes. The check never sees a request's trailers, so the chain removes them all. The request then goes to the forward proxy over verified TLS.
func TestDecryptAny_ChecksEachRequestWithItsBody(t *testing.T) {
	doc := renderWithChoices(t, gatewayChoicesOf(restrictedAgent()))
	hcm := filterChainNamed(t, doc, "terminate_any")["filters"].([]any)[0].(map[string]any)["typed_config"].(map[string]any)

	filters := hcm["http_filters"].([]any)
	require.Len(t, filters, 4)
	extAuthz := filters[0].(map[string]any)
	assert.Equal(t, "envoy.filters.http.ext_authz", extAuthz["name"])
	cfg := extAuthz["typed_config"].(map[string]any)
	assert.Equal(t, true, cfg["include_tls_session"])
	assert.Equal(t, false, cfg["failure_mode_allow"])
	assert.Equal(t, true, cfg["encode_raw_headers"])
	assert.Equal(t, map[string]any{
		"max_request_bytes":     float64(64 << 10),
		"allow_partial_message": true,
		"pack_as_bytes":         true,
	}, cfg["with_request_body"])
	trailers := filters[1].(map[string]any)
	assert.Equal(t, "envoy.filters.http.header_mutation", trailers["name"])
	assert.Equal(t, []any{map[string]any{"remove_on_match": map[string]any{"key_matcher": map[string]any{"safe_regex": map[string]any{"regex": ".*"}}}}},
		trailers["typed_config"].(map[string]any)["mutations"].(map[string]any)["request_trailers_mutations"])
	assert.Equal(t, "envoy.filters.http.dynamic_forward_proxy", filters[2].(map[string]any)["name"])
	route := hcm["route_config"].(map[string]any)["virtual_hosts"].([]any)[0].(map[string]any)["routes"].([]any)[0].(map[string]any)["route"].(map[string]any)
	assert.Equal(t, "dynamic_forward_proxy_https", route["cluster"])
}

// TEST_SCENARIO: the mark changes what the gateway renders, so it is part of the gateway's revision: a gateway rendered before the controller knew the mark is rolled onto the decrypting chain.
func TestDecryptAny_MovesTheGatewayRevision(t *testing.T) {
	assert.NotEqual(t,
		envoyGatewayRev(bootstrapTestCfg, nil, nil, gatewayChoicesOf(&apiv1.Agent{})),
		envoyGatewayRev(bootstrapTestCfg, nil, nil, gatewayChoicesOf(restrictedAgent())),
	)
}

// TEST_SCENARIO: writes the rendered config of a Restricted Agent's gateway where DECRYPT_ANY_BOOTSTRAP_OUT names, for a run of Envoy's own validation against it. Skipped without the variable.
func TestDecryptAny_WritesTheBootstrapForValidation(t *testing.T) {
	out := os.Getenv("DECRYPT_ANY_BOOTSTRAP_OUT")
	if out == "" {
		t.Skip("DECRYPT_ANY_BOOTSTRAP_OUT is not set")
	}
	owner := metav1.OwnerReference{APIVersion: "v1", Kind: "ConfigMap", Name: "owner", UID: "uid"}
	cm, err := BuildEnvoyBootstrapConfigMap("inst-1", bootstrapTestCfg, owner, nil, nil, gatewayChoicesOf(restrictedAgent()))
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(out, []byte(cm.Data["envoy.yaml"]), 0o600))
}
