package reconciler

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"sigs.k8s.io/yaml"
)

// TEST_OVERVIEW: every TLS connection a gateway dials offers TLS 1.3. Envoy's client default stops at TLS 1.2, where a site whose certificate has a P-384 key (`mcp.figma.com` since December 2026) fails the handshake with `BAD_ECC_CERT`, so every request to it ended `503 UF`.

func upstreamTLSContexts(v any, out *[]map[string]any) {
	switch x := v.(type) {
	case map[string]any:
		if x["@type"] == "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.UpstreamTlsContext" {
			*out = append(*out, x)
		}
		for _, val := range x {
			upstreamTLSContexts(val, out)
		}
	case []any:
		for _, val := range x {
			upstreamTLSContexts(val, out)
		}
	}
}

func assertOffersTLS13(t *testing.T, contexts []map[string]any) {
	t.Helper()
	for _, c := range contexts {
		common, _ := c["common_tls_context"].(map[string]any)
		params, _ := common["tls_params"].(map[string]any)
		assert.Equal(t, "TLSv1_3", params["tls_maximum_protocol_version"],
			"an upstream TLS context capped at Envoy's TLS 1.2 default refuses a P-384 server certificate: %v", c)
	}
}

// TEST_SCENARIO: an agent's own gateway dials TLS three ways: a credentialed host's pinned upstream, the dynamic forward proxy for a host an egress rule allows, and an HTTPS collector. Each of them offers TLS 1.3.
func TestRenderEnvoyBootstrap_EveryUpstreamTLSOffersTLS13(t *testing.T) {
	cfg := *bootstrapTestCfg
	cfg.GatewayOTLPEndpoint = "https://collector.example:4318"
	got := renderBootstrap(t, "inst-1", &cfg,
		credentialedChain("platform-secret-connection-figma", "mcp.figma.com"),
		allowOnlyChain("platform-allow-docs", "docs.example.com"))

	var contexts []map[string]any
	upstreamTLSContexts(mustParseBootstrap(t, got), &contexts)
	require.GreaterOrEqual(t, len(contexts), 3, "the pinned upstream, the forward proxy and the collector each dial TLS")
	assertOffersTLS13(t, contexts)
}

// TEST_SCENARIO: an owner gateway's pinned upstream for an agent's credentialed host lives in the cluster file, not the bootstrap, and offers TLS 1.3 as well; the issue's `503 UF` was seen there.
func TestRenderOwnerGateway_TheCredentialedUpstreamOffersTLS13(t *testing.T) {
	got, err := renderOwnerGateway([]ownerGatewayAgent{{
		Name:      "agent-a",
		ProxyPort: 20000,
		Chains:    []envoyHostChain{credentialedChain("platform-secret-connection-figma", "mcp.figma.com")},
	}}, bootstrapTestCfg, nil)
	require.NoError(t, err)

	var cds map[string]any
	require.NoError(t, yaml.Unmarshal([]byte(got.CDS), &cds))
	var contexts []map[string]any
	upstreamTLSContexts(cds, &contexts)
	require.Len(t, contexts, 1, "the agent's one credentialed host has one pinned upstream")
	assertOffersTLS13(t, contexts)
}
