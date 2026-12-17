// TEST_OVERVIEW: the gateway of a Restricted Agent decrypts every host, so the egress check reads each request whole. The suite renders the gateway's Envoy config and holds what that needs: the chain that passed an unknown host through undecrypted is gone, a chain that terminates any server name with a certificate fetched on demand takes its place, its check gets the server name and the start of the body, its handshake has a deadline, and the Agent's mark rolls the gateway. An Agent that is not restricted renders what it rendered before.
package reconciler

import (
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

// TEST_SCENARIO: a Restricted Agent's Connection chain hands its check the whole request too, as the chain for any other host does: a host of a Connection that the Connection does not open for the Agent waits for its owner like any outside host, which the api-server allows only on a request it got whole. Trailers are removed, and the headers the gateway writes itself never reach the upstream. An ordinary Agent's chain renders as before.
func TestDecryptAny_ConnectionChainsHandOverTheWholeRequest(t *testing.T) {
	extAuthzOf := func(filters []map[string]any) map[string]any {
		for _, f := range filters {
			if f["name"] == "envoy.filters.http.ext_authz" {
				return f["typed_config"].(map[string]any)
			}
		}
		t.Fatal("no ext_authz filter")
		return nil
	}
	restricted := httpFiltersForHost(t, renderWithChoices(t, gatewayChoicesOf(restrictedAgent()), githubSecret()), "api.github.com")
	cfg := extAuthzOf(restricted)
	assert.Equal(t, true, cfg["encode_raw_headers"])
	assert.Equal(t, true, cfg["include_tls_session"])
	assert.Equal(t, map[string]any{
		"max_request_bytes":     float64(64 << 10),
		"allow_partial_message": true,
		"pack_as_bytes":         true,
	}, cfg["with_request_body"])
	var names []any
	for _, f := range restricted {
		names = append(names, f["name"])
	}
	assert.Contains(t, names, "envoy.filters.http.header_mutation")

	ordinary := extAuthzOf(httpFiltersForHost(t, renderWithChoices(t, gatewayChoicesOf(&apiv1.Agent{}), githubSecret()), "api.github.com"))
	assert.NotContains(t, ordinary, "encode_raw_headers")
	assert.NotContains(t, ordinary, "with_request_body")
}
