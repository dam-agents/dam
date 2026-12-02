package reconciler

import (
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	"sigs.k8s.io/yaml"
)

// TEST_OVERVIEW: an install can have every agent gateway write one JSON line per request to its stdout, with no OTel exporter; the e2e lanes do, so a failed run shows where a request stalled. The line must never carry a credential: it reads no header value but the method, and the path without its query, where a presigned signature would sit. The raw authority is left out too, since it can carry the userinfo of a `user:password@host` the agent wrote; a chain's line names the host the controller rendered it for instead. It leaves out `x-request-id`, which a Connection may name as the header its credential is injected into, and Envoy's free-text failure details, which can quote an upstream certificate's names.

var accessLogOperators = map[string]bool{
	"%START_TIME%":               true,
	"%REQ(:METHOD)%":             true,
	"%REQ_WITHOUT_QUERY(:PATH)%": true,
	"%RESPONSE_CODE%":            true,
	"%RESPONSE_FLAGS%":           true,
	"%DURATION%":                 true,
	"%RESPONSE_DURATION%":        true,
	"%UPSTREAM_HOST%":            true,
	"%UPSTREAM_LOCAL_ADDRESS%":   true,
	"%BYTES_RECEIVED%":           true,
	"%BYTES_SENT%":               true,
}

var commandOperator = regexp.MustCompile(`%[A-Z_]+(\([^)]*\))?%`)

func connectionManagers(v any, out *[]map[string]any) {
	switch x := v.(type) {
	case map[string]any:
		if typ, _ := x["@type"].(string); strings.HasSuffix(typ, ".HttpConnectionManager") {
			*out = append(*out, x)
		}
		for _, child := range x {
			connectionManagers(child, out)
		}
	case []any:
		for _, child := range x {
			connectionManagers(child, out)
		}
	}
}

func assertEveryManagerLogsOnlySafeFields(t *testing.T, doc string) {
	t.Helper()
	var parsed any
	require.NoError(t, yaml.Unmarshal([]byte(doc), &parsed))
	var hcms []map[string]any
	connectionManagers(parsed, &hcms)
	egress := 0
	for _, hcm := range hcms {
		prefix, _ := hcm["stat_prefix"].(string)
		loggers, _ := hcm["access_log"].([]any)
		if !strings.HasPrefix(prefix, "agent_egress") && !strings.HasPrefix(prefix, "terminate_") && loggers == nil {
			continue
		}
		egress++
		var stdout []map[string]any
		for _, l := range loggers {
			logger := l.(map[string]any)
			assert.NotEqual(t, "envoy.access_loggers.open_telemetry", logger["name"], "no exporter is configured, so nothing is sent to one")
			if logger["name"] == "envoy.access_loggers.file" {
				stdout = append(stdout, logger["typed_config"].(map[string]any))
			}
		}
		require.Len(t, stdout, 1, "connection manager %s writes one line per request", prefix)
		assert.Equal(t, "/dev/stdout", stdout[0]["path"])
		format := stdout[0]["log_format"].(map[string]any)["json_format"].(map[string]any)
		for field, value := range format {
			for _, op := range commandOperator.FindAllString(value.(string), -1) {
				assert.True(t, accessLogOperators[op], "field %s reads %s, which may carry a header value, userinfo or a query string", field, op)
			}
		}
		assert.NotContains(t, format, "authority", "the raw authority can carry the userinfo of user:password@host")
	}
	assert.Positive(t, egress, "the CONNECT listener and the intercepting chains are where a request can stall")
}

func TestGatewayAccessLog_AnAgentGatewayLogsEveryRequestWithoutHeaderValuesOrQueries(t *testing.T) {
	cfg := *bootstrapTestCfg
	cfg.GatewayAccessLog = true
	chains := chainsFromSecrets([]corev1.Secret{signingSecret("platform-conn-cos", "conn-cos", "s3.example.cloud")}, nil)
	chains = append(chains, credentialedChain("platform-conn-github", "api.github.com"))

	got, err := renderEnvoyBootstrap("agent-7", "", &cfg, chains, false)
	require.NoError(t, err)

	assertEveryManagerLogsOnlySafeFields(t, got)
	assert.Contains(t, got, "agent_id: agent-7")
	assert.Contains(t, got, "host: s3.example.cloud")
}

func TestGatewayAccessLog_AnOwnerGatewayLogsEveryAgentsRequests(t *testing.T) {
	cfg := *bootstrapTestCfg
	cfg.GatewayAccessLog = true

	got, err := renderOwnerGateway(ownerTestAgents(), &cfg, nil)
	require.NoError(t, err)

	assertEveryManagerLogsOnlySafeFields(t, got.LDS)
	assert.Contains(t, got.LDS, `"agent_id":"agent-a"`)
	assert.Contains(t, got.LDS, `"agent_id":"agent-b"`)
}

func TestGatewayAccessLog_TurningItOnOrOffRollsAnAgentGateway(t *testing.T) {
	on := *bootstrapTestCfg
	on.GatewayAccessLog = true

	assert.NotEqual(t,
		envoyGatewayRev(bootstrapTestCfg, nil, nil, gatewayChoices{}),
		envoyGatewayRev(&on, nil, nil, gatewayChoices{}),
		"an agent gateway's listeners are in its bootstrap, which Envoy reads only when the pod starts")
}

func TestGatewayAccessLog_AnInstallWithAnExporterKeepsItsLineAsItWas(t *testing.T) {
	cfg := *otelCfg(testOTLPEndpoint)
	cfg.GatewayAccessLog = true

	got, err := renderEnvoyBootstrap("agent-7", "", &cfg, []envoyHostChain{credentialedChain("platform-conn-github", "api.github.com")}, false)
	require.NoError(t, err)

	assert.Contains(t, got, "x_request_id: '%REQ(X-REQUEST-ID)%'")
	assert.NotContains(t, got, "RESPONSE_DURATION", "the flag adds nothing to a line an exporter-enabled install already writes")
	assert.NotContains(t, got, "UPSTREAM_LOCAL_ADDRESS")
}
