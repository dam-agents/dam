package reconciler

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
)

// TEST_OVERVIEW: every route of a gateway tells the egress check which Connection credentials it injects, under `platform.credentials` in the check's context: each as `<connection>=<key>`, with an empty key for a Connection's own Secret. The api-server holds each one to the key the Agent's grant names now, so the scenarios pin what each kind of route names, that the key comes from the Secret the gateway mounts, and that a route which switches the check off keeps it off.

func credentialsContextOf(t *testing.T, route ev) (string, bool) {
	t.Helper()
	perFilter, _ := route["typed_per_filter_config"].(ev)
	cfg, ok := perFilter["envoy.filters.http.ext_authz"].(ev)
	if !ok {
		return "", false
	}
	settings, _ := cfg["check_settings"].(ev)
	extensions, _ := settings["context_extensions"].(ev)
	value, ok := extensions[credentialsContextKey].(string)
	return value, ok
}

func derivedCredential(connectionID, secretName, key, header, host string) envoyCredential {
	injected := connectionCredential(connectionID, secretName, header, host)
	injected.Key = key
	return injected
}

// TEST_SCENARIO: a route addressed to a Connection whose grant names a derived credential names that Connection with the key of the Secret it injects, whether the request named the Connection in its path or by its token placeholder.
func TestCredentialsContext_AnAddressedRouteNamesItsDerivedKey(t *testing.T) {
	c := connectionChain("api.github.com",
		derivedCredential("conn-gh", "platform-derived-gh", "github-1a2b", "Authorization", "api.github.com"))
	routes := buildChainForwardRoutes(c)

	for _, route := range []ev{routeNamed(t, routes, "/__platform_conn/conn-gh/"), routeAddressedTo(t, routes, "/", "conn-gh")} {
		got, ok := credentialsContextOf(t, route)
		require.True(t, ok)
		assert.Equal(t, "conn-gh=github-1a2b", got)
	}
}

// TEST_SCENARIO: a Connection whose grant names no derived credential injects its own Secret, which the route names with an empty key.
func TestCredentialsContext_AConnectionsOwnSecretHasAnEmptyKey(t *testing.T) {
	c := connectionChain("mail.example.com",
		connectionCredential("conn-mail", "platform-conn-mail", "Authorization", "mail.example.com"))

	got, ok := credentialsContextOf(t, routeAddressedTo(t, buildChainForwardRoutes(c), "/", "conn-mail"))
	require.True(t, ok)
	assert.Equal(t, "conn-mail=", got)
}

// TEST_SCENARIO: two Connections on one host. A route addressed to one names that one alone, since the other's injector skips a request addressed elsewhere. The route of no Connection names both, sorted, since which one a request takes there depends on a header the route does not match.
func TestCredentialsContext_AnAddressedRouteNamesOnlyItsConnection(t *testing.T) {
	c := connectionChain("share.example.com",
		connectionCredential("conn-bbb", "platform-conn-bbb", "x-token-bbb", "share.example.com"),
		derivedCredential("conn-aaa", "platform-derived-aaa", "share-full", "x-token-aaa", "share.example.com"),
	)
	routes := buildChainForwardRoutes(c)

	aaa, _ := credentialsContextOf(t, routeAddressedTo(t, routes, "/", "conn-aaa"))
	assert.Equal(t, "conn-aaa=share-full", aaa)
	bbb, _ := credentialsContextOf(t, routeAddressedTo(t, routes, "/", "conn-bbb"))
	assert.Equal(t, "conn-bbb=", bbb)
	catchAll, _ := credentialsContextOf(t, routes[len(routes)-1].(ev))
	assert.Equal(t, "conn-aaa=share-full,conn-bbb=", catchAll)
}

// TEST_SCENARIO: a credential a route switches off is not named on it. Neither Google credential covers the whole host, so the catch-all injects none and names none; each service's own path names its own credential alone.
func TestCredentialsContext_ARouteNamesNoCredentialItSwitchesOff(t *testing.T) {
	routes := buildChainForwardRoutes(googleWorkspaceChain())

	gmail, _ := credentialsContextOf(t, routeNamed(t, routes, "/gmail/"))
	assert.Equal(t, "conn-gmail=", gmail)
	catchAll, ok := credentialsContextOf(t, routeNamed(t, routes, "/"))
	require.True(t, ok, "a route that injects nothing still says so")
	assert.Equal(t, "", catchAll)
}

// TEST_SCENARIO: a signing Connection signs on its own address only, and its route names it like any credential.
func TestCredentialsContext_ASignerIsNamedOnItsRoute(t *testing.T) {
	signer := signingConnection("conn-s3", "platform-derived-s3")
	signer.Key = "s3-bucket-a"
	got, _ := credentialsContextOf(t, routeAddressedTo(t, buildChainForwardRoutes(signingChain("s3.example.cloud", signer)), "/", "conn-s3"))
	assert.Equal(t, "conn-s3=s3-bucket-a", got)
}

// TEST_SCENARIO: the key a route names comes from the Secret the gateway mounts: a derived credential's key label, and nothing for a Connection's own Secret, whatever labels it carries.
func TestCredentialsContext_TheKeyIsTheMountedSecretsLabel(t *testing.T) {
	annotate := func(s corev1.Secret, host string) corev1.Secret {
		s.Annotations[envoyInjectionHostsAnn] = fmt.Sprintf(`[{"host":%q,"headerName":"Authorization"}]`, host)
		return withHostSDS(s, host)
	}
	own := annotate(ownerSecret("platform-conn-mail", "connection", "conn-mail"), "mail.example.com")
	own.Labels[envoyDerivedKeyLabel] = "not-a-derived-credential"
	derived := annotate(derivedSecret("platform-derived-gh", "conn-gh", "github-1a2b"), "api.github.com")

	keys := map[string]string{}
	for _, chain := range chainsFromSecrets([]corev1.Secret{own, derived}, nil) {
		for _, injected := range chain.Credentials {
			keys[injected.ConnectionID] = injected.Key
		}
	}
	assert.Equal(t, map[string]string{"conn-mail": "", "conn-gh": "github-1a2b"}, keys)
}

// UNIT_BOUNDARY_DESCRIPTION: every route of every HTTP connection manager in a rendered bootstrap whose filters ask the egress check, with that manager's name.
func checkedRoutes(node any, out map[string][]ev) map[string][]ev {
	switch v := node.(type) {
	case map[string]any:
		if filters, ok := v["http_filters"].([]any); ok && asksTheCheck(filters) {
			config, _ := v["route_config"].(map[string]any)
			hosts, _ := config["virtual_hosts"].([]any)
			for _, h := range hosts {
				routes, _ := h.(map[string]any)["routes"].([]any)
				for _, r := range routes {
					out[fmt.Sprint(v["stat_prefix"])] = append(out[fmt.Sprint(v["stat_prefix"])], r.(map[string]any))
				}
			}
		}
		for _, child := range v {
			checkedRoutes(child, out)
		}
	case []any:
		for _, child := range v {
			checkedRoutes(child, out)
		}
	}
	return out
}

func asksTheCheck(filters []any) bool {
	for _, f := range filters {
		if f.(map[string]any)["name"] == "envoy.filters.http.ext_authz" {
			return true
		}
	}
	return false
}

// TEST_SCENARIO: a whole gateway, with a credentialed chain, a host it only allows, the Agent Key chain and the object store, both for an Agent and for a Restricted Agent that decrypts every host. Every route that asks the egress check names what it injects, so a check that names nothing comes only from a gateway rendered before this one; every route that switched the check off keeps it off, with no context added.
func TestCredentialsContext_EveryCheckedRouteNamesWhatItInjects(t *testing.T) {
	derived := derivedSecret("platform-derived-gh", "conn-gh", "github-1a2b")
	derived.Annotations[envoyInjectionHostsAnn] = `[{"host":"api.github.com","headerName":"Authorization"}]`
	derived = withHostSDS(derived, "api.github.com")
	chains := chainsFromSecrets([]corev1.Secret{derived, agentKeySecret("agent-key-a", "agent-a")}, []string{"allowed.example.com"})
	cfg := *bootstrapTestCfg
	cfg.ObjectStoreHost, cfg.ObjectStorePort = "objects.internal", 9000

	for _, decrypt := range []bool{false, true} {
		got, err := renderEnvoyBootstrapFor("agent-a", &cfg, chains, true, gatewayChoices{DecryptEveryHost: decrypt})
		require.NoError(t, err)
		managers := checkedRoutes(mustParseBootstrap(t, got), map[string][]ev{})
		for _, manager := range []string{"agent_egress", "terminate_chain_agent_key_" + shortHash(testEnvironmentsDomain)} {
			require.Contains(t, managers, manager)
		}
		if decrypt {
			require.Contains(t, managers, "terminate_any", "the chain that decrypts every host is walked")
		}

		switchedOff, named, credentialed := 0, 0, 0
		for manager, routes := range managers {
			for _, route := range routes {
				perFilter, _ := route["typed_per_filter_config"].(map[string]any)
				check, ok := perFilter["envoy.filters.http.ext_authz"].(map[string]any)
				require.True(t, ok, "a route of %s says what the check is told", manager)
				if check["disabled"] == true {
					assert.NotContains(t, check, "check_settings", "a route of %s that switched the check off keeps it off", manager)
					switchedOff++
					continue
				}
				credentials, ok := credentialsContextOf(t, route)
				assert.True(t, ok, "a route of %s names what it injects: %v", manager, route["match"])
				named++
				if credentials == "conn-gh=github-1a2b" {
					credentialed++
				}
			}
		}
		assert.Positive(t, switchedOff)
		assert.Positive(t, named)
		assert.Positive(t, credentialed, "the credentialed chain is walked")
	}
}

// TEST_SCENARIO: a route that switches the egress check off, such as the harness's own, is handed the credentials context. It keeps the check off, and gets no context, which would turn the check back on.
func TestCredentialsContext_ARouteThatSwitchesTheCheckOffKeepsItOff(t *testing.T) {
	route := withCredentialsContext(ev{
		"match":                   ev{"prefix": "/"},
		"route":                   ev{"cluster": "harness_passthrough"},
		"typed_per_filter_config": extAuthzDisabledPerRoute(),
	}, "conn-gh=github-full")

	assert.Equal(t, extAuthzDisabledPerRoute(), route["typed_per_filter_config"])
}
