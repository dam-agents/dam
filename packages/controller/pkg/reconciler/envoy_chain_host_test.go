package reconciler

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TEST_OVERVIEW: the agent writes the Host header, but the gateway chooses the chain and the credential by the TLS server name. A chain that carries a credential therefore serves only the name that selected it, with or without a port: a request whose Host names another host reaches no route at all, instead of being judged under that host's rules and forwarded with this chain's credential. A chain that adds nothing keeps serving any Host, since its upstream is the name the request carries.

func vhostDomainsForHost(t *testing.T, doc map[string]any, host string) []any {
	t.Helper()
	vhosts, ok := hcmForHost(t, doc, host)["route_config"].(map[string]any)["virtual_hosts"].([]any)
	require.True(t, ok, "the chain for "+host+" routes")
	out := make([]any, 0, len(vhosts))
	for _, v := range vhosts {
		out = append(out, v.(map[string]any)["domains"])
	}
	return out
}

// TEST_SCENARIO: a Connection injects a header on its host. Its chain answers only the name that selected it, so a request with the Host of another host is left unrouted.
func TestChainHost_ACredentialedChainServesOnlyItsOwnHost(t *testing.T) {
	s := withHostSDS(ownerSecret("platform-conn-mcp", "connection", "mcp"), "mcp.example.com")
	s.Annotations[envoyInjectionHostsAnn] = `[{"host":"mcp.example.com","headerName":"Authorization"}]`

	doc := renderWithChoices(t, gatewayChoices{}, s)

	assert.Equal(t, []any{[]any{"mcp.example.com", "mcp.example.com:*"}}, vhostDomainsForHost(t, doc, "mcp.example.com"))
}

// TEST_SCENARIO: a signing Connection pins its upstream like an injecting one, so its chain answers only its own name too.
func TestChainHost_ASigningChainServesOnlyItsOwnHost(t *testing.T) {
	doc := renderWithChoices(t, gatewayChoices{}, signingSecret("platform-conn-cos", "conn-cos", "s3.example.cloud"))

	assert.Equal(t, []any{[]any{"s3.example.cloud", "s3.example.cloud:*"}}, vhostDomainsForHost(t, doc, "s3.example.cloud"))
}

// TEST_SCENARIO: the install's own Service is reached with the install's key, so a Host naming another host must not reach it either.
func TestChainHost_TheInstallsServiceChainServesOnlyItsName(t *testing.T) {
	host := bootstrapTestCfg.APIServerHost()
	dam := ownerSecret("platform-conn-dam", "connection", "conn-dam")
	dam.Annotations[envoySecretPurposeAnn] = "connection:dam"
	dam.Annotations[envoyInjectionHostsAnn] = fmt.Sprintf(`[{"host":%q,"pathPattern":"/api/","headerName":"Authorization"}]`, host)
	dam = withHostSDS(dam, host)

	doc := renderWithChoices(t, gatewayChoices{}, dam)

	assert.Equal(t, []any{[]any{host, host + ":*"}}, vhostDomainsForHost(t, doc, host))
}

// TEST_SCENARIO: a host the agent's rules name on their own adds no credential, and its chain dials the name the request carries, so it keeps answering any Host.
func TestChainHost_AChainWithoutACredentialKeepsAnyHost(t *testing.T) {
	doc := renderWithChoices(t, gatewayChoices{}, ownerSecret("platform-allow-api-example-com", envoySecretTypeAllowOnly, ""))

	assert.Equal(t, []any{[]any{"*"}}, vhostDomainsForHost(t, doc, "api.example.com"))
}
