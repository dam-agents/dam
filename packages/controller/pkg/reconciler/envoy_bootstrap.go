package reconciler

import (
	"fmt"
	"log/slog"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"

	sigsyaml "sigs.k8s.io/yaml"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

type ev = map[string]any

const (
	attributionAgentHeader = "x-platform-agent-id"

	// UNIT_BOUNDARY_DESCRIPTION: the path prefix on the gateway's own address that takes an agent's OTLP export over plain HTTP, with no CONNECT. Claude Code sends its three OTLP exporters through one proxy agent that holds one socket, and requests that start together wait behind each other until the export times out, so most of its log records, the per-call spend, never arrive. A request to the gateway's address with no proxy uses a plain agent instead. The prefix is stripped before the collector, and the Claude Code image reads this same literal in model-gateway.sh.
	gatewayOTLPPathPrefix = "/__platform_otlp/"
	gatewayOTLPRouteName  = "gateway_otlp"
)

type bootstrapParams struct {
	ListenAddress          string
	Port                   int
	Chains                 []envoyHostChain
	CredentialsRoot        string
	CredentialSDSName      string
	LeafTLSDir             string
	HarnessAuthority       string
	HarnessHost            string
	HarnessPort            int
	ObjectStoreAuthority   string
	ObjectStoreHost        string
	ObjectStorePort        int
	APIServerHost          string
	APIServerPort          int
	HealthPath             string
	ExtAuthzAuthority      string
	ExtAuthzHost           string
	ExtAuthzPort           int
	ExtAuthzTimeoutSeconds int
	Telemetry              bool
	TelemetryCollectorHost string
	TelemetryCollectorPort int
	InstanceID             string
	AnyUpgrades            bool
	Transparent            bool
	OTel                   envoyOTelView
	UpstreamTrustedCA      string
	Suffix                 string
	HarnessGuardAgent      string
	HealthBody             string
	FlatCredentials        bool
	LeafSDSPath            string
	LuaDir                 string
	RepairGeneration       int
	// UNIT_BOUNDARY_DESCRIPTION: the epoch this agent's credential key set last changed at. It is folded into the health revision, which is what makes a repair's receipt belong to the arrival it repairs: a rendering can return to a content hash it had before, but not to an epoch it has left.
	ArrivalEpoch int
	// UNIT_BOUNDARY_DESCRIPTION: whether the outer listener admits only connections from outside the pod. Every agent of an owner shares the pod's loopback and its own address, so a connection from either is a sibling re-entering through the forward proxy, never a machine.
	ExternalSourceOnly bool
	AccessLog          bool
	// UNIT_BOUNDARY_DESCRIPTION: how long the DNS cache keeps an address nobody dials, 0 for Envoy's defaults. The forward proxy looks a name up when the connection arrives but dials only once the egress check allows, and a lookup of a cached name does not refresh it, so a hold that outlives the keep ends in a failed dial after the owner allowed it. It is never shorter than Envoy's default of 5 minutes, whatever hold the install sets. Only a per-agent gateway sets it: an owner gateway fixes its cache when Envoy starts, Envoy refuses a listener whose cache settings differ from the running one, and nothing restarts an owner gateway for a bootstrap change.
	DNSKeepSeconds int
	// UNIT_BOUNDARY_DESCRIPTION: whether the gateway decrypts every host: a Restricted Agent's does. The chain that passes an unknown host through undecrypted is then replaced by one that terminates it.
	DecryptEveryHost bool
}

// UNIT_BOUNDARY_DESCRIPTION: a Lua filter's script is its parameters followed by a fixed body. An owner gateway renders every metered chain of every agent, and the bodies are most of each chain's size, so there the body is a file of the gateway's own directory, read once per Lua state, and the parameters become that state's globals. Every Lua filter has a state of its own, so one chain's globals never reach another's.
func (p bootstrapParams) luaScript(params, bodyKey, body string) string {
	if p.LuaDir == "" {
		return params + body
	}
	return strings.ReplaceAll("\n"+params, "\nlocal ", "\n")[1:] + "dofile(" + strconv.Quote(p.LuaDir+"/"+bodyKey) + ")\n"
}

func (p bootstrapParams) named(base string) string { return base + p.Suffix }

func (p bootstrapParams) credentialFile(volume, key string) (file, dir string) {
	if p.FlatCredentials {
		return p.CredentialsRoot + "/" + strings.TrimPrefix(volume, "cred-") + "." + key, p.CredentialsRoot
	}
	dir = p.CredentialsRoot + "/" + volume
	return dir + "/" + key, dir
}

func renderEnvoyBootstrap(instanceID string, cfg *config.Config, chains []envoyHostChain, transparent bool) (string, error) {
	return renderEnvoyBootstrapFor(instanceID, cfg, chains, transparent, gatewayChoices{})
}

func renderEnvoyBootstrapFor(instanceID string, cfg *config.Config, chains []envoyHostChain, transparent bool, choices gatewayChoices) (string, error) {
	p := newBootstrapParams(instanceID, cfg, chains, transparent)
	p.DecryptEveryHost = choices.DecryptEveryHost
	p.DNSKeepSeconds = max(p.ExtAuthzTimeoutSeconds, 300)
	out, err := sigsyaml.Marshal(buildEnvoyBootstrap(p))
	if err != nil {
		return "", fmt.Errorf("marshaling envoy bootstrap: %w", err)
	}
	return string(out), nil
}

func newBootstrapParams(instanceID string, cfg *config.Config, chains []envoyHostChain, transparent bool) bootstrapParams {
	extAuthzTimeoutSeconds := cfg.ExtAuthzHoldSeconds + 60
	harnessAuthority := fmt.Sprintf("%s:%d", cfg.HarnessHost(), cfg.HarnessServerPort)
	objectStoreAuthority := ""
	if cfg.ObjectStoreHost != "" {
		objectStoreAuthority = fmt.Sprintf("%s:%d", cfg.ObjectStoreHost, cfg.ObjectStorePort)
	}
	telemetry := cfg.TelemetryEnabled()
	if telemetry {
		chains = chainsWithoutHost(instanceID, chains, cfg.TelemetryCollectorHost)
	}
	anyUpgrades := false
	for _, c := range chains {
		anyUpgrades = anyUpgrades || c.Upgrades
	}
	return bootstrapParams{
		UpstreamTrustedCA:      gatewayUpstreamTrustedCA(cfg),
		ListenAddress:          envoyListenAddress,
		Port:                   cfg.EnvoyPort,
		Chains:                 chains,
		CredentialsRoot:        envoyCredentialsRoot,
		CredentialSDSName:      envoyCredentialSDSName,
		LeafTLSDir:             envoyLeafTLSMount,
		LeafSDSPath:            envoyBootstrapMount + "/" + envoyLeafSDSKey,
		HarnessAuthority:       harnessAuthority,
		HarnessHost:            cfg.HarnessHost(),
		HarnessPort:            cfg.HarnessServerPort,
		ObjectStoreAuthority:   objectStoreAuthority,
		ObjectStoreHost:        cfg.ObjectStoreHost,
		ObjectStorePort:        cfg.ObjectStorePort,
		APIServerHost:          cfg.APIServerHost(),
		APIServerPort:          cfg.APIServerPort,
		HealthPath:             platformGatewayHealthPath,
		ExtAuthzAuthority:      cfg.ExtAuthzHostFor(instanceID),
		ExtAuthzHost:           cfg.ExtAuthzHost(),
		ExtAuthzPort:           cfg.ExtAuthzPort,
		ExtAuthzTimeoutSeconds: extAuthzTimeoutSeconds,
		Telemetry:              telemetry,
		TelemetryCollectorHost: cfg.TelemetryCollectorHost,
		TelemetryCollectorPort: cfg.TelemetryCollectorPort,
		InstanceID:             instanceID,
		AnyUpgrades:            anyUpgrades,
		Transparent:            transparent,
		OTel:                   newEnvoyOTelView(instanceID, cfg),
		AccessLog:              cfg.GatewayAccessLog,
	}
}

func chainsWithoutHost(instanceID string, chains []envoyHostChain, host string) []envoyHostChain {
	if host == "" {
		return chains
	}
	out := make([]envoyHostChain, 0, len(chains))
	for _, c := range chains {
		if c.Host == host {
			slog.Warn("egress chain targets the telemetry collector host; dropping it so the collector chain stamps trusted attribution",
				"agent", instanceID, "host", host, "chain", c.ChainID)
			continue
		}
		out = append(out, c)
	}
	return out
}

func buildEnvoyBootstrap(p bootstrapParams) ev {
	listeners := []any{buildOuterListener(p), buildInternalListener(p)}
	if c := p.agentKeyChain(); c != nil {
		listeners = append(listeners, agentKeyHTTPListener(p, *c))
	}
	doc := ev{
		"node": ev{
			"id":      "platform-credential-injector",
			"cluster": "platform-credential-injector",
		},
		"bootstrap_extensions": []any{
			ev{
				"name":         "envoy.bootstrap.internal_listener",
				"typed_config": ev{"@type": "type.googleapis.com/envoy.extensions.bootstrap.internal_listener.v3.InternalListener"},
			},
		},
		"static_resources": ev{
			"listeners": listeners,
			"clusters":  gatewayClusters(p, true),
		},
	}
	addStatsSink(doc, p)
	return doc
}

func addStatsSink(doc ev, p bootstrapParams) {
	if p.OTel.Metrics {
		doc["stats_sinks"] = []any{
			ev{
				"name": "envoy.stat_sinks.open_telemetry",
				"typed_config": ev{
					"@type":              "type.googleapis.com/envoy.extensions.stat_sinks.open_telemetry.v3.SinkConfig",
					"grpc_service":       otlpGRPCService(),
					"resource_detectors": otelEnvironmentResourceDetectors(),
				},
			},
		}
		doc["stats_config"] = gatewayStatsConfig()
		doc["stats_flush_interval"] = gatewayStatsFlushInterval
	}
}

func buildOuterListener(p bootstrapParams) ev {
	hcm := ev{
		"@type":       "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
		"stat_prefix": p.named("agent_egress"),
		"upgrade_configs": []any{
			ev{"upgrade_type": "CONNECT"},
			ev{"upgrade_type": "websocket"},
		},
		"http_filters": []any{extAuthzHTTPFilter(p), dynamicForwardProxyHTTPFilter(p), routerHTTPFilter()},
		"route_config": buildOuterRouteConfig(p),
	}
	if p.HealthBody == "" {
		hcm["http_filters"] = append([]any{ev{
			"name": "envoy.filters.http.health_check",
			"typed_config": ev{
				"@type":             "type.googleapis.com/envoy.extensions.filters.http.health_check.v3.HealthCheck",
				"pass_through_mode": false,
				"headers":           []any{ev{"name": ":path", "string_match": ev{"exact": p.HealthPath}}},
			},
		}}, hcm["http_filters"].([]any)...)
	}
	if p.OTel.Traces {
		hcm["tracing"] = otelTracing(p, 256)
	}
	if p.OTel.AccessLogs || p.AccessLog {
		accessLogs := hcmAccessLog(p, "", "", "agent_egress", "egress")
		if p.Telemetry {
			accessLogs = gatewayOTLPFailuresOnly(p, accessLogs)
		}
		hcm["access_log"] = accessLogs
	}
	listener := ev{
		"name":    p.named("agent_egress"),
		"address": ev{"socket_address": ev{"address": p.ListenAddress, "port_value": p.Port}},
		"filter_chains": []any{
			ev{"filters": []any{ev{"name": "envoy.filters.network.http_connection_manager", "typed_config": hcm}}},
		},
	}
	if p.Transparent {
		acceptTransparentTLS(listener, p)
	}
	if p.ExternalSourceOnly {
		for _, c := range listener["filter_chains"].([]any) {
			chain := c.(ev)
			match, ok := chain["filter_chain_match"].(ev)
			if !ok {
				match = ev{}
				chain["filter_chain_match"] = match
			}
			match["source_type"] = "EXTERNAL"
		}
	}
	return listener
}

func buildOuterRouteConfig(p bootstrapParams) ev {
	routeConfig := ev{
		"name": p.named("connect_routes"),
		"virtual_hosts": []any{
			ev{"name": "connect", "domains": []any{"*"}, "routes": buildOuterRoutes(p)},
		},
	}
	var remove []any
	if p.Telemetry {
		routeConfig["request_headers_to_add"] = attributionStamp(p)
	} else {
		remove = append(remove, attributionAgentHeader)
	}
	remove = append(remove, sessionStampHeader, harnessStampHeader, callStampHeader)
	if p.HarnessGuardAgent != "" {
		remove = append(remove, harnessGuardHeader)
	}
	routeConfig["request_headers_to_remove"] = remove
	return routeConfig
}

func buildOuterRoutes(p bootstrapParams) []any {
	connectUpgrade := []any{ev{"upgrade_type": "CONNECT", "connect_config": ev{}}}
	harnessCONNECT, harnessHTTP := "harness_passthrough", "dynamic_forward_proxy_http"
	if p.HarnessGuardAgent != "" {
		harnessCONNECT, harnessHTTP = p.named("harness_guard"), p.named("harness_guard")
	}
	var routes []any
	if p.HealthBody != "" {
		routes = append(routes, ev{
			"match":                   ev{"path": p.HealthPath},
			"direct_response":         ev{"status": 200, "body": ev{"inline_string": p.HealthBody}},
			"typed_per_filter_config": extAuthzDisabledPerRoute(),
		})
	}
	routes = append(routes, ev{
		"match": ev{
			"connect_matcher": ev{},
			"headers":         []any{ev{"name": ":authority", "string_match": ev{"exact": p.HarnessAuthority}}},
		},
		"route":                   ev{"cluster": harnessCONNECT, "upgrade_configs": connectUpgrade},
		"typed_per_filter_config": extAuthzDisabledPerRoute(),
	})
	if p.ObjectStoreAuthority != "" {
		routes = append(routes, withCredentialsContext(ev{
			"match": ev{
				"connect_matcher": ev{},
				"headers":         []any{ev{"name": ":authority", "string_match": ev{"exact": p.ObjectStoreAuthority}}},
			},
			"route": ev{"cluster": "objectstore_passthrough", "upgrade_configs": connectUpgrade},
		}, ""))
	}
	if p.Telemetry && p.OTel.Traces {
		routes = append(routes, ev{
			"match": ev{
				"connect_matcher": ev{},
				"headers":         []any{ev{"name": ":authority", "string_match": ev{"exact": fmt.Sprintf("%s:%d", p.TelemetryCollectorHost, p.TelemetryCollectorPort)}}},
			},
			"route":                   ev{"cluster": p.named("tls_inspect_internal"), "upgrade_configs": connectUpgrade},
			"tracing":                 ev{"random_sampling": ev{"numerator": 0}, "overall_sampling": ev{"numerator": 0}},
			"typed_per_filter_config": extAuthzDisabledPerRoute(),
		})
	}
	if p.Telemetry {
		routes = append(routes, gatewayOTLPRoute(p))
	}
	routes = append(routes, ev{
		"match":                   ev{"connect_matcher": ev{}},
		"route":                   ev{"cluster": p.named("tls_inspect_internal"), "upgrade_configs": connectUpgrade, "idle_timeout": connectTunnelIdleTimeout(p)},
		"typed_per_filter_config": extAuthzDisabledPerRoute(),
	})
	if c := p.agentKeyChain(); c != nil {
		routes = append(routes, ev{
			"match": ev{
				"prefix":  "/",
				"headers": []any{ev{"name": ":authority", "string_match": ev{"safe_regex": ev{"regex": agentKeyAuthorityRegex(c.Host)}}}},
			},
			"route":                   ev{"cluster": p.named("agent_key_http"), "timeout": "0s", "idle_timeout": "14400s"},
			"typed_per_filter_config": extAuthzDisabledPerRoute(),
		})
	}
	routes = append(routes, ev{
		"match": ev{
			"prefix":  "/",
			"headers": []any{ev{"name": ":authority", "string_match": ev{"exact": p.HarnessAuthority}}},
		},
		"route":                   ev{"cluster": harnessHTTP, "timeout": "0s"},
		"typed_per_filter_config": extAuthzDisabledPerRoute(),
	})
	fallthroughRoute := ev{
		"match": ev{"prefix": "/"},
		"route": ev{"cluster": "dynamic_forward_proxy_http", "timeout": "0s"},
	}
	if p.OTel.Traces {
		fallthroughRoute["request_headers_to_remove"] = []any{"traceparent", "tracestate"}
	}
	routes = append(routes, withCredentialsContext(fallthroughRoute, ""))
	return routes
}

func gatewayOTLPRoute(p bootstrapParams) ev {
	route := ev{
		"name":  p.named(gatewayOTLPRouteName),
		"match": ev{"prefix": gatewayOTLPPathPrefix},
		"route": ev{
			"cluster":              "otel_collector",
			"prefix_rewrite":       "/",
			"host_rewrite_literal": p.TelemetryCollectorHost,
			"timeout":              "0s",
		},
		"typed_per_filter_config": extAuthzDisabledPerRoute(),
	}
	if p.OTel.Traces {
		route["tracing"] = ev{"random_sampling": ev{"numerator": 0}, "overall_sampling": ev{"numerator": 0}}
	}
	return route
}

func gatewayOTLPFailuresOnly(p bootstrapParams, accessLogs []any) []any {
	filter := ev{"extension_filter": ev{
		"name": "envoy.access_loggers.extension_filters.cel",
		"typed_config": ev{
			"@type":      "type.googleapis.com/envoy.extensions.access_loggers.filters.cel.v3.ExpressionFilter",
			"expression": fmt.Sprintf("xds.route_name != '%s' || response.code >= 400 || response.flags != 0u", p.named(gatewayOTLPRouteName)),
		},
	}}
	for _, l := range accessLogs {
		l.(ev)["filter"] = filter
	}
	return accessLogs
}

func buildInternalListener(p bootstrapParams) ev {
	chains := make([]any, 0, len(p.Chains)+2)
	for _, c := range p.Chains {
		if c.AgentKey != nil {
			chains = append(chains, buildAgentKeyChain(p, c))
			continue
		}
		chains = append(chains, buildTerminatingChain(p, c))
	}
	if p.Telemetry {
		chains = append(chains, buildCollectorChain(p))
	}
	if p.DecryptEveryHost {
		chains = append(chains, buildDecryptAnyChain(p))
	} else {
		chains = append(chains, buildL4CatchAllChain(p))
	}
	out := ev{
		"name":              p.named("tls_inspect_internal"),
		"internal_listener": ev{},
		"listener_filters": []any{
			ev{
				"name":         "envoy.filters.listener.tls_inspector",
				"typed_config": ev{"@type": "type.googleapis.com/envoy.extensions.filters.listener.tls_inspector.v3.TlsInspector"},
			},
		},
		"filter_chains": chains,
	}
	if p.RepairGeneration > 0 {
		out["metadata"] = ev{"filter_metadata": ev{"platform": ev{"repair_generation": strconv.Itoa(p.RepairGeneration)}}}
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: the Host names a chain answers to. The agent writes the Host header, but the chain and its credential are chosen by the TLS server name, so a chain that carries a credential answers only the name that selected it, with or without a port: any other Host reaches no route, rather than being judged under that host's rules and forwarded with this one's credential. A chain that adds nothing keeps the catch-all, since its upstream is the name the request carries.
func chainDomains(c envoyHostChain) []any {
	if !c.Credentialed() {
		return []any{"*"}
	}
	return []any{c.Host, c.Host + ":*"}
}

func buildTerminatingChain(p bootstrapParams, c envoyHostChain) ev {
	commonTLS := leafTLSContext(p)
	if c.HTTP2 {
		commonTLS["alpn_protocols"] = []any{"h2", "http/1.1"}
	}

	hcm := ev{
		"@type":        "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
		"stat_prefix":  "terminate_" + c.ChainID,
		"http_filters": buildChainHTTPFilters(p, c),
		"route_config": ev{
			"name": "forward_" + c.ChainID,
			"virtual_hosts": []any{
				ev{
					"name":                      "default",
					"domains":                   chainDomains(c),
					"routes":                    buildChainForwardRoutes(c),
					"request_headers_to_remove": chainHeadersToRemoveFor(p, c),
				},
			},
		},
	}
	if c.Upgrades {
		hcm["upgrade_configs"] = []any{ev{"upgrade_type": "websocket"}, ev{"upgrade_type": "spdy/3.1"}}
	}
	if c.PathScopedCredentials() {
		for k, v := range pathNormalizationHCM() {
			hcm[k] = v
		}
	}
	if p.OTel.Traces && !slices.ContainsFunc(c.Credentials, func(cred envoyCredential) bool { return cred.QueryParamName != "" }) {
		hcm["tracing"] = otelTracing(p, 1)
	}
	var accessLogs []any
	if p.OTel.AccessLogs || p.AccessLog {
		accessLogs = hcmAccessLog(p, c.Host, "terminate_"+c.ChainID, "terminate_"+c.ChainID, "chains")
	}
	if c.Metered() {
		accessLogs = append(withoutPeriodicRecords(accessLogs), spendRecordAccessLog(p))
		hcm["access_log_options"] = ev{"access_log_flush_interval": spendRecordFlushInterval}
	}
	if len(accessLogs) > 0 {
		hcm["access_log"] = accessLogs
	}

	return ev{
		"name":               "terminate_" + c.ChainID,
		"filter_chain_match": ev{"server_names": []any{c.Host}},
		"transport_socket": ev{
			"name": "envoy.transport_sockets.tls",
			"typed_config": ev{
				"@type":              "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext",
				"common_tls_context": commonTLS,
			},
		},
		"filters": []any{ev{"name": "envoy.filters.network.http_connection_manager", "typed_config": hcm}},
	}
}

func leafTLSContext(p bootstrapParams) ev {
	if p.LeafSDSPath != "" {
		return ev{"tls_certificate_sds_secret_configs": []any{ev{
			"name": envoyLeafSDSName,
			"sds_config": ev{"path_config_source": ev{
				"path":              p.LeafSDSPath,
				"watched_directory": ev{"path": envoyBootstrapMount},
			}},
		}}}
	}
	return ev{
		"tls_certificates": []any{
			ev{
				"certificate_chain": ev{"filename": p.LeafTLSDir + "/tls.crt"},
				"private_key":       ev{"filename": p.LeafTLSDir + "/tls.key"},
			},
		},
	}
}

func chainHeadersToRemove(p bootstrapParams) []any {
	headers := []any{connectionAddressHeader, sessionStampHeader, harnessStampHeader, callStampHeader}
	if p.HarnessGuardAgent != "" {
		headers = append(headers, harnessGuardHeader)
	}
	return headers
}

/* UNIT_BOUNDARY_DESCRIPTION: a chain whose upstream is the api-server itself also drops the client address headers, which no upstream of an agent's choosing is told and which the api-server would otherwise believe: its audit log reads the first X-Forwarded-For as the caller's address, so a holder of this Connection could write an address of their choosing into it. The Agent Key chain drops them for the same reason, as the ingress does. */
func chainHeadersToRemoveFor(p bootstrapParams, c envoyHostChain) []any {
	headers := chainHeadersToRemove(p)
	if c.InCluster {
		headers = append(headers, "x-forwarded-for", "x-real-ip")
	}
	if p.DecryptEveryHost {
		headers = append(headers, decryptAnyGatewayHeaders...)
	}
	return headers
}

func buildChainHTTPFilters(p bootstrapParams, c envoyHostChain) []any {
	var filters []any
	if len(c.ConnectionIDs()) > 0 {
		filters = append(filters, connectionAddressHTTPFilter(p, c))
	}
	extAuthz := extAuthzHTTPFilter(p)
	if c.Metered() && c.WebSearchControl {
		extAuthz = withWholeRequestBody(extAuthz, modelCallBodyLimitBytes)
	} else if c.CheckBody {
		extAuthz = withWholeRequestBody(extAuthz, connectionBodyLimitBytes)
	}
	if p.checksAnyBody() {
		extAuthz = withServerName(extAuthz)
	}
	if p.DecryptEveryHost {
		extAuthz = handsOverWholeRequest(extAuthz)
	}
	if c.Metered() {
		filters = append(filters, spendMeterHTTPFilter(p, c), withSpendMetadata(extAuthz))
	} else {
		filters = append(filters, extAuthz)
	}
	if p.DecryptEveryHost {
		filters = append(filters, noRequestTrailersHTTPFilter())
	}
	for _, cred := range c.Credentials {
		sdsFile, sdsDir := p.credentialFile(cred.VolumeName, cred.SDSFileKey)
		gate := func(filter ev, _ string) ev { return filter }
		if cred.ConnectionID != "" {
			gate = func(filter ev, innerName string) ev {
				return skippedUnlessAddressed(filter, innerName, cred.ConnectionID)
			}
		}
		filters = append(filters, gate(ev{
			"name": cred.FilterName(),
			"typed_config": ev{
				"@type":     "type.googleapis.com/envoy.extensions.filters.http.credential_injector.v3.CredentialInjector",
				"overwrite": true,
				"credential": ev{
					"name": "envoy.http.injected_credentials.generic",
					"typed_config": ev{
						"@type": "type.googleapis.com/envoy.extensions.http.injected_credentials.generic.v3.Generic",
						"credential": ev{
							"name": p.CredentialSDSName,
							"sds_config": ev{
								"path_config_source": ev{
									"path":              sdsFile,
									"watched_directory": ev{"path": sdsDir},
								},
							},
						},
						"header": cred.HeaderName,
					},
				},
			},
		}, "envoy.filters.http.credential_injector"))
		if cred.QueryParamName != "" {
			filters = append(filters, gate(ev{
				"name": cred.QueryParamFilterName(),
				"typed_config": ev{
					"@type":               "type.googleapis.com/envoy.extensions.filters.http.lua.v3.Lua",
					"default_source_code": ev{"inline_string": luaQueryParamScript(cred.HeaderName, cred.QueryParamName)},
				},
			}, "envoy.filters.http.lua"))
		}
	}
	for _, signer := range c.Signers {
		filters = append(filters,
			skippedUnlessAddressed(signingGuardHTTPFilter(p, c, signer), "envoy.filters.http.lua", signer.ConnectionID),
			skippedUnlessAddressed(requestSigningHTTPFilter(p, c, signer), "envoy.filters.http.aws_request_signing", signer.ConnectionID),
		)
	}
	filters = append(filters, dynamicForwardProxyHTTPFilter(p), routerHTTPFilter())
	return filters
}

func signingGuardHTTPFilter(p bootstrapParams, c envoyHostChain, signer envoySigner) ev {
	return ev{
		"name": signer.GuardFilterName(),
		"typed_config": ev{
			"@type":               "type.googleapis.com/envoy.extensions.filters.http.lua.v3.Lua",
			"default_source_code": ev{"inline_string": p.luaScript(luaSigningGuardParams(c, signer), luaSigningGuardKey, luaSigningGuardBody)},
		},
	}
}

func requestSigningHTTPFilter(p bootstrapParams, c envoyHostChain, signer envoySigner) ev {
	file, dir := p.credentialFile(signer.VolumeName, signer.CredentialsKey)
	return ev{
		"name": signer.FilterName(),
		"typed_config": ev{
			"@type":                  "type.googleapis.com/envoy.extensions.filters.http.aws_request_signing.v3.AwsRequestSigning",
			"service_name":           signer.Service,
			"region":                 signer.Region,
			"host_rewrite":           c.HostRewrite(),
			"use_unsigned_payload":   true,
			"match_excluded_headers": []any{ev{"exact": connectionAddressHeader}},
			"credential_provider": ev{
				"custom_credential_provider_chain": true,
				"credentials_file_provider": ev{
					"credentials_data_source": ev{
						"filename":          file,
						"watched_directory": ev{"path": dir},
					},
					"profile": awsCredentialsProfile,
				},
			},
		},
	}
}

const streamingPayloadPrefix = "STREAMING-"

const streamingRefusedBody = "This request was refused by the egress gateway, not by the storage service.\n" +
	"The gateway re-signs requests to this storage account with the account's own keys, and it cannot re-sign a streaming (aws-chunked) upload: the signature must cover a plain body.\n" +
	"Set request_checksum_calculation = when_required in the client's AWS profile (or AWS_REQUEST_CHECKSUM_CALCULATION=when_required in its environment) and retry.\n"

const copySourceHeader = "x-amz-copy-source"

// UNIT_BOUNDARY_DESCRIPTION: a bucket limit covers the path a signed request names, which for a server-side copy is the destination alone. The source sits in a header, outside every egress rule and every scope this signer carries, so a Connection limited to one bucket refuses the copy rather than read a bucket it does not cover.
func copyRefusedBody(c envoyHostChain, signer envoySigner) string {
	if signer.HostWide() {
		return ""
	}
	return fmt.Sprintf(
		"This request was refused by the egress gateway, not by the storage service.\n"+
			"The storage connection %s is limited to %s on %s, and a copy names its source bucket in a header the limit does not cover, so the gateway did not sign this copy with the connection's keys.\n"+
			"Download the object through a profile whose connection covers it, and upload it through one that covers the destination.\n",
		signer.ConnectionID, strings.Join(signer.PathPatterns, ", "), c.Host)
}

func outOfScopeRefusedBody(c envoyHostChain, signer envoySigner) string {
	if signer.HostWide() {
		return ""
	}
	return fmt.Sprintf(
		"This request was refused by the egress gateway, not by the storage service.\n"+
			"The storage connection %s is limited to %s on %s, and this request's path is outside that, so the gateway did not sign it with the connection's keys.\n"+
			"Use the bucket this connection was created for, or send the request through the profile of a connection that covers this path.\n",
		signer.ConnectionID, strings.Join(signer.PathPatterns, ", "), c.Host)
}

func luaPatternEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		if strings.ContainsRune("^$()%.[]*+-?", r) {
			b.WriteByte('%')
		}
		b.WriteRune(r)
	}
	return b.String()
}

func luaGlobPattern(glob string) string {
	pieces := strings.Split(glob, "*")
	for i, piece := range pieces {
		pieces[i] = luaPatternEscape(piece)
	}
	return "^" + strings.Join(pieces, ".*") + "$"
}

func luaAddressedPathPattern() string {
	return "^" + luaPatternEscape("/"+connectionEgressPathSegment+"/") + "[%w%._~%-]+(/.*)$"
}

func luaSigningGuardParams(c envoyHostChain, signer envoySigner) string {
	patterns := make([]string, 0, len(signer.PathPatterns))
	for _, p := range signer.PathPatterns {
		patterns = append(patterns, luaGlobPattern(p))
	}
	return "local PATTERNS = " + luaStringList(patterns) + "\n" +
		"local SCOPE_BODY = " + strconv.Quote(outOfScopeRefusedBody(c, signer)) + "\n" +
		"local COPY_SOURCE = " + strconv.Quote(copySourceHeader) + "\n" +
		"local COPY_BODY = " + strconv.Quote(copyRefusedBody(c, signer)) + "\n" +
		"local ADDRESSED_PATH = " + strconv.Quote(luaAddressedPathPattern()) + "\n" +
		"local PREFIX = " + strconv.Quote(streamingPayloadPrefix) + "\n" +
		"local BODY = " + strconv.Quote(streamingRefusedBody) + "\n"
}

const luaSigningGuardKey = "signing-guard.lua"

const luaSigningGuardBody = `local function path_in_scope(path)
  if #PATTERNS == 0 then return true end
  local rest = string.match(path, ADDRESSED_PATH)
  if rest ~= nil then path = rest end
  for _, pattern in ipairs(PATTERNS) do
    if string.find(path, pattern) ~= nil then return true end
  end
  return false
end
function envoy_on_request(rh)
  local h = rh:headers()
  if not path_in_scope(h:get(":path") or "/") then
    rh:respond({[":status"] = "403", ["content-type"] = "text/plain"}, SCOPE_BODY)
    return
  end
  if COPY_BODY ~= "" and h:get(COPY_SOURCE) ~= nil then
    rh:respond({[":status"] = "403", ["content-type"] = "text/plain"}, COPY_BODY)
    return
  end
  local sha = h:get("x-amz-content-sha256")
  if sha ~= nil and string.sub(sha, 1, #PREFIX) == PREFIX then
    rh:respond({[":status"] = "400", ["content-type"] = "text/plain"}, BODY)
  end
end
`

func buildChainForwardRoutes(c envoyHostChain) []any {
	var routes []any
	ids := c.ConnectionIDs()
	for _, connectionID := range ids {
		routes = append(routes, buildConnectionRoutes(c, connectionID)...)
	}
	for _, connectionID := range ids {
		routes = append(routes, buildConnectionAddressRoutes(c, connectionID)...)
	}
	return append(routes, buildUnaddressedRoutes(c)...)
}

// UNIT_BOUNDARY_DESCRIPTION: a credential's path scope is whole path segments, so the route that grants it matches on a segment boundary: /v1/messages keys /v1/messages/count_tokens but not /v1/messagesX. A scope that ends in a separator, and the host-wide scope, keep their plain prefix: it already ends at a boundary, and Envoy refuses a path_separated_prefix whose last character is a separator.
func scopeMatch(scope, match string) ev {
	if scope == "/" || strings.HasSuffix(match, "/") {
		return ev{"prefix": match}
	}
	return ev{"path_separated_prefix": match}
}

func scopedRoute(c envoyHostChain, connectionID, scope, match, rewrite string) ev {
	return routeEntry(c, connectionID, scope, scopeMatch(scope, match), rewrite)
}

// UNIT_BOUNDARY_DESCRIPTION: a rewrite a host-wide chain applies before its catch-all adds only the rewrite, so its match stays a plain prefix, unlike a path-scoped route, which matches whole segments.
func rewriteRoute(c envoyHostChain, connectionID, scope, match, rewrite string) ev {
	return routeEntry(c, connectionID, scope, ev{"prefix": match}, rewrite)
}

func routeEntry(c envoyHostChain, connectionID, scope string, match ev, rewrite string) ev {
	route := buildChainRouteAction(c)
	if rewrite != "" {
		route["prefix_rewrite"] = rewrite
	}
	entry := ev{"match": match, "route": route}
	if disabled := disabledPerRoute(c, connectionID, scope); len(disabled) > 0 {
		entry["typed_per_filter_config"] = disabled
	}
	return withCredentialsContext(entry, c.CredentialsInjectedAt(connectionID, scope))
}

// UNIT_BOUNDARY_DESCRIPTION: the context key under which a route tells the egress check which Connection credentials the gateway injects on it.
const credentialsContextKey = "platform.credentials"

// UNIT_BOUNDARY_DESCRIPTION: the Connection credentials a route may inject, as the egress check reads them: `<connection>=<key>` entries, sorted and comma-separated, with an empty key for a Connection's own Secret. A route of one Connection names that Connection's alone, since every other one skips a request addressed to it. A route of no Connection names every credential it leaves on, since which of them a request takes depends on a header the route does not match. A credential of no Connection is no grant's, and is left out.
func (c envoyHostChain) CredentialsInjectedAt(connectionID, scope string) string {
	off := map[string]bool{}
	for _, cred := range c.CredentialsDisabledAt(connectionID, scope) {
		off[cred.FilterName()] = true
	}
	entries := map[string]bool{}
	add := func(id, key string) {
		if id != "" && (connectionID == "" || id == connectionID) {
			entries[id+"="+key] = true
		}
	}
	for _, cred := range c.Credentials {
		if !off[cred.FilterName()] {
			add(cred.ConnectionID, cred.Key)
		}
	}
	for _, signer := range c.Signers {
		add(signer.ConnectionID, signer.Key)
	}
	return strings.Join(slices.Sorted(maps.Keys(entries)), ",")
}

// UNIT_BOUNDARY_DESCRIPTION: a route's own settings for the egress check, naming the credentials the route injects, so the check can refuse one its grant no longer names. A route that turns the check off keeps it off.
func withCredentialsContext(route ev, credentials string) ev {
	perFilter, _ := route["typed_per_filter_config"].(ev)
	if perFilter == nil {
		perFilter = ev{}
	}
	if _, set := perFilter["envoy.filters.http.ext_authz"]; set {
		return route
	}
	perFilter["envoy.filters.http.ext_authz"] = ev{
		"@type":          "type.googleapis.com/envoy.extensions.filters.http.ext_authz.v3.ExtAuthzPerRoute",
		"check_settings": ev{"context_extensions": ev{credentialsContextKey: credentials}},
	}
	route["typed_per_filter_config"] = perFilter
	return route
}

func buildConnectionRoutes(c envoyHostChain, connectionID string) []any {
	prefix := "/" + connectionEgressPathSegment + "/" + connectionID + "/"
	emitted := map[string]bool{}
	var routes []any
	add := func(scope, match, rewrite string) {
		if emitted[match] {
			return
		}
		emitted[match] = true
		routes = append(routes, scopedRoute(c, connectionID, scope, match, rewrite))
	}
	for _, scope := range c.ScopesOf(connectionID) {
		for _, r := range c.PathRewrites {
			if !scopeCovers(scope, r.Prefix) {
				continue
			}
			add(r.Prefix, prefix+strings.TrimPrefix(r.Prefix, "/"), r.Replacement)
		}
		add(scope, prefix+strings.TrimPrefix(scope, "/"), scope)
	}
	return routes
}

func buildUnaddressedRoutes(c envoyHostChain) []any {
	emitted := map[string]bool{}
	var routes []any
	for _, scope := range c.PathScopes() {
		for _, r := range c.PathRewrites {
			if !scopeCovers(scope, r.Prefix) || emitted[r.Prefix] {
				continue
			}
			emitted[r.Prefix] = true
			routes = append(routes, rewriteRoute(c, "", r.Prefix, r.Prefix, r.Replacement))
		}
		if emitted[scope] {
			continue
		}
		emitted[scope] = true
		routes = append(routes, scopedRoute(c, "", scope, scope, ""))
	}
	return routes
}

func disabledPerRoute(c envoyHostChain, connectionID, scope string) ev {
	out := ev{}
	for _, cred := range c.CredentialsDisabledAt(connectionID, scope) {
		out[cred.FilterName()] = filterDisabledPerRoute()
		if cred.QueryParamName != "" {
			out[cred.QueryParamFilterName()] = filterDisabledPerRoute()
		}
	}
	return out
}

func filterDisabledPerRoute() ev {
	return ev{
		"@type":    "type.googleapis.com/envoy.config.route.v3.FilterConfig",
		"disabled": true,
	}
}

/* UNIT_BOUNDARY_DESCRIPTION: how long a model call may send nothing in either direction before the gateway ends it, on a metered chain. Envoy's default of 5 minutes cut calls whose model had not answered yet. Claude Code and the provider SDKs give up after 10 minutes themselves, so a longer wait helps no client and only delays the error of a provider that hangs. */
const modelCallIdleTimeout = "600s"

/* UNIT_BOUNDARY_DESCRIPTION: how long a CONNECT tunnel may send nothing before the gateway ends it. Machines send HTTPS through the proxy, and a request the egress check holds sends nothing through its tunnel until the owner answers, so the tunnel lasts as long as the check may. It never ends before a model call or an upgraded stream inside it may stay quiet, whatever hold the install sets: those routes keep their own limits, and the tunnel must not cut them short. */
func connectTunnelIdleTimeout(p bootstrapParams) string {
	floor := 600
	if p.AnyUpgrades {
		floor = 14400
	}
	return fmt.Sprintf("%ds", max(p.ExtAuthzTimeoutSeconds, floor))
}

func buildChainRouteAction(c envoyHostChain) ev {
	route := ev{"timeout": "0s"}
	if c.Credentialed() {
		route["cluster"] = c.UpstreamCluster
		route["host_rewrite_literal"] = c.HostRewrite()
	} else {
		route["cluster"] = "dynamic_forward_proxy_https"
	}
	switch {
	case c.Upgrades:
		route["idle_timeout"] = "14400s"
	case c.Metered():
		route["idle_timeout"] = modelCallIdleTimeout
	}
	return route
}

func attributionStamp(p bootstrapParams) []any {
	return []any{
		ev{
			"header":        ev{"key": attributionAgentHeader, "value": p.InstanceID},
			"append_action": "OVERWRITE_IF_EXISTS_OR_ADD",
		},
	}
}

func buildCollectorChain(p bootstrapParams) ev {
	route := ev{
		"match": ev{"prefix": "/"},
		"route": ev{
			"cluster":              "otel_collector",
			"host_rewrite_literal": p.TelemetryCollectorHost,
			"timeout":              "0s",
		},
	}
	route["request_headers_to_add"] = attributionStamp(p)
	hcm := ev{
		"@type":        "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
		"stat_prefix":  p.named("terminate_otel_collector"),
		"http_filters": []any{routerHTTPFilter()},
		"route_config": ev{
			"name": "forward_otel_collector",
			"virtual_hosts": []any{
				ev{
					"name":    "default",
					"domains": []any{"*"},
					"routes":  []any{route},
				},
			},
		},
	}
	if p.OTel.AccessLogs {
		hcm["access_log"] = collectorAccessLog(p)
	}
	return ev{
		"name":               "terminate_otel_collector",
		"filter_chain_match": ev{"server_names": []any{p.TelemetryCollectorHost}},
		"transport_socket": ev{
			"name": "envoy.transport_sockets.tls",
			"typed_config": ev{
				"@type":              "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext",
				"common_tls_context": leafTLSContext(p),
			},
		},
		"filters": []any{ev{"name": "envoy.filters.network.http_connection_manager", "typed_config": hcm}},
	}
}

func agentKeyClusters(p bootstrapParams) []any {
	c := p.agentKeyChain()
	if c == nil {
		return nil
	}
	return []any{
		pinnedTCPCluster(c.UpstreamCluster, p.APIServerHost, p.APIServerPort),
		internalListenerCluster(p.named("agent_key_http")),
	}
}

// UNIT_BOUNDARY_DESCRIPTION: what carries an Agent's key to the Environment gate, over TLS or plain HTTP alike. It still asks ext_authz like every chain, so the owner's rule for the domain is what lets it through, and sends the request to the api-server's public port inside the cluster. The key is the only proof of who calls: the injector overwrites whatever the agent sent in its header. Only a Host under the domain is relayed, and anything else is refused here, so the key reaches the gate and no other route of the api-server; the client address headers the agent could have set are removed, as the ingress would.
func agentKeyHCM(p bootstrapParams, c envoyHostChain, statPrefix string) ev {
	suffix := strings.TrimPrefix(c.Host, "*")
	sdsFile, sdsDir := p.credentialFile(c.AgentKey.VolumeName, c.AgentKey.SDSFileKey)
	injector := ev{
		"name": "agent_key_injector",
		"typed_config": ev{
			"@type":     "type.googleapis.com/envoy.extensions.filters.http.credential_injector.v3.CredentialInjector",
			"overwrite": true,
			"credential": ev{
				"name": "envoy.http.injected_credentials.generic",
				"typed_config": ev{
					"@type": "type.googleapis.com/envoy.extensions.http.injected_credentials.generic.v3.Generic",
					"credential": ev{
						"name": p.CredentialSDSName,
						"sds_config": ev{"path_config_source": ev{
							"path":              sdsFile,
							"watched_directory": ev{"path": sdsDir},
						}},
					},
					"header": c.AgentKey.HeaderName,
				},
			},
		},
	}
	hcm := ev{
		"@type":           "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
		"stat_prefix":     statPrefix,
		"upgrade_configs": []any{ev{"upgrade_type": "websocket"}},
		"http_filters":    []any{agentKeyExtAuthz(p), injector, routerHTTPFilter()},
		"route_config": ev{
			"name": "forward_" + c.ChainID,
			// UNIT_BOUNDARY_DESCRIPTION: one virtual host whose first route takes an authority under the domain, with or without a port, and whose second refuses every other. A host list cannot say this: Envoy reads `*.domain:*` as a suffix that ends in a literal `:*`, so an address with a port, as every local install's has, matched nothing and was refused.
			"virtual_hosts": []any{
				ev{
					"name":    "environments",
					"domains": []any{"*"},
					"routes": []any{
						withCredentialsContext(ev{
							"match": ev{
								"prefix":  "/",
								"headers": []any{ev{"name": ":authority", "string_match": ev{"safe_regex": ev{"regex": agentKeyAuthorityRegex(c.Host)}}}},
							},
							"route": ev{"cluster": c.UpstreamCluster, "timeout": "0s", "idle_timeout": "14400s"},
						}, ""),
						ev{
							"match":                   ev{"prefix": "/"},
							"direct_response":         ev{"status": 421, "body": ev{"inline_string": "This gateway sends only addresses under " + suffix + " to the Environment gate.\n"}},
							"typed_per_filter_config": extAuthzDisabledPerRoute(),
						},
					},
					"request_headers_to_remove": append(chainHeadersToRemove(p), "x-forwarded-for", "x-real-ip"),
				},
			},
		},
	}
	if p.OTel.AccessLogs || p.AccessLog {
		hcm["access_log"] = hcmAccessLog(p, c.Host, statPrefix, statPrefix, "chains")
	}
	return hcm
}

func buildAgentKeyChain(p bootstrapParams, c envoyHostChain) ev {
	return ev{
		"name":               "terminate_" + c.ChainID,
		"filter_chain_match": ev{"server_names": []any{c.Host}},
		"transport_socket": ev{
			"name": "envoy.transport_sockets.tls",
			"typed_config": ev{
				"@type":              "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext",
				"common_tls_context": leafTLSContext(p),
			},
		},
		"filters": []any{ev{"name": "envoy.filters.network.http_connection_manager", "typed_config": agentKeyHCM(p, c, "terminate_"+c.ChainID)}},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the same, for an install whose Environment addresses are plain HTTP, as the local cluster's are: the proxy's own listener hands a request for the domain to this internal listener, which runs the chain's filters on it.
func agentKeyHTTPListener(p bootstrapParams, c envoyHostChain) ev {
	return ev{
		"name":              p.named("agent_key_http"),
		"internal_listener": ev{},
		"filter_chains": []any{ev{"filters": []any{ev{
			"name":         "envoy.filters.network.http_connection_manager",
			"typed_config": agentKeyHCM(p, c, p.named("agent_key_http")),
		}}}},
	}
}

func (p bootstrapParams) agentKeyChain() *envoyHostChain {
	for i := range p.Chains {
		if p.Chains[i].AgentKey != nil {
			return &p.Chains[i]
		}
	}
	return nil
}

// UNIT_BOUNDARY_DESCRIPTION: the authority of a plain-HTTP request for an Environment address: one DNS label under the domain, with or without a port.
func agentKeyAuthorityRegex(host string) string {
	return `^[a-z0-9-]+` + regexp.QuoteMeta(strings.TrimPrefix(host, "*")) + `(:[0-9]+)?$`
}

/* UNIT_BOUNDARY_DESCRIPTION: the chain for a server name no other chain serves, checked on its name alone. The egress check holds the client's TLS hello while the owner decides, so the tcp_proxy dials the site only when that hello passes the check: a site dialed at once closes a connection that sends no hello within its own handshake limit, often well under a minute, and a denied request never reaches the site. `max_early_data_bytes` is where Envoy stops reading until the dial completes, not a cap, and fits a large hello with post-quantum key shares. Envoy has this connect mode since 1.37. */
func buildL4CatchAllChain(p bootstrapParams) ev {
	tcpProxy := ev{
		"@type":                 "type.googleapis.com/envoy.extensions.filters.network.tcp_proxy.v3.TcpProxy",
		"stat_prefix":           p.named("l4_authz_forward"),
		"cluster":               "dynamic_forward_proxy_tcp",
		"upstream_connect_mode": "ON_DOWNSTREAM_DATA",
		"max_early_data_bytes":  65536,
	}
	if p.OTel.AccessLogs {
		tcpProxy["access_log"] = l4AccessLog(p)
	}
	return ev{
		"name": "l4_authz_passthrough",
		"filters": []any{
			ev{
				"name": "envoy.filters.network.ext_authz",
				"typed_config": ev{
					"@type":                 "type.googleapis.com/envoy.extensions.filters.network.ext_authz.v3.ExtAuthz",
					"stat_prefix":           p.named("l4_authz"),
					"transport_api_version": "V3",
					"failure_mode_allow":    false,
					"include_tls_session":   true,
					"grpc_service": ev{
						"envoy_grpc": ev{"cluster_name": p.named("ext_authz_cluster"), "authority": p.ExtAuthzAuthority},
						"timeout":    fmt.Sprintf("%ds", p.ExtAuthzTimeoutSeconds),
					},
				},
			},
			ev{
				"name": "envoy.filters.network.sni_dynamic_forward_proxy",
				"typed_config": ev{
					"@type":            "type.googleapis.com/envoy.extensions.filters.network.sni_dynamic_forward_proxy.v3.FilterConfig",
					"port_value":       443,
					"dns_cache_config": p.dnsCacheConfig(),
				},
			},
			ev{"name": "envoy.filters.network.tcp_proxy", "typed_config": tcpProxy},
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the server name a handshake without one is given, when the gateway asks for its certificate. It has one label, which the api-server refuses, so a client that sends no server name gets no certificate and no request of its reaches the check.
const decryptAnyNoServerName = "no-server-name"

// UNIT_BOUNDARY_DESCRIPTION: how long a handshake on the decrypt-any chain may take. The gateway asks the api-server for a certificate inside the handshake, and a request the api-server refuses is never answered, so without this deadline that connection would stay open for as long as the agent holds it.
const decryptAnyHandshakeTimeout = "15s"

// UNIT_BOUNDARY_DESCRIPTION: the most of a request's body the decrypt-any chain sends to the egress check. A person approves an outside request by reading it whole, so the check gets the start of the body and is told when there was more; it then refuses an outside request it cannot show whole, with its own message, and still lets a larger upload to a host inside the organization through. Sending a part, where the other body checks refuse, is safe here because the check never allows an outside request on a part.
const decryptAnyBodyLimitBytes = 64 << 10

// UNIT_BOUNDARY_DESCRIPTION: the headers the gateway writes itself before the check, which the check therefore does not show to the owner. The chain removes them from the request it sends on, so a value the agent wrote under one of these names never reaches the upstream.
var decryptAnyGatewayHeaders = []any{"x-envoy-auth-partial-body", "x-request-id", "x-forwarded-proto"}

// UNIT_BOUNDARY_DESCRIPTION: makes a check hand over the whole request, as the decrypt-any chain does: the server name, every header line as the agent sent it, and the body. A Restricted Agent's Connection chains do this too, since a Connection's host that the Connection does not open for it waits for its owner like any outside host, and the api-server holds a request only when it got it whole. A chain that already sends its whole body for another check keeps that body limit; any other sends the start of the body, marked when there was more.
func handsOverWholeRequest(extAuthz ev) ev {
	extAuthz = withServerName(extAuthz)
	config := extAuthz["typed_config"].(ev)
	config["encode_raw_headers"] = true
	if _, set := config["with_request_body"]; !set {
		config["with_request_body"] = ev{
			"max_request_bytes":     decryptAnyBodyLimitBytes,
			"allow_partial_message": true,
			"pack_as_bytes":         true,
		}
	}
	return extAuthz
}

// UNIT_BOUNDARY_DESCRIPTION: the chain of a Restricted Agent's gateway for every host no other chain names. It terminates TLS with a certificate for the server name the agent asked for, which the gateway fetches from the api-server the first time that name is seen, and then checks and forwards each request like any other terminating chain: the check gets the server name, so a Host header that names another host is refused, and the upstream is dialled over TLS and verified. Envoy takes the on-demand certificate selector only with both kinds of session resumption off.
func buildDecryptAnyChain(p bootstrapParams) ev {
	// UNIT_BOUNDARY_DESCRIPTION: the check gets every header line as the agent sent it, bytes that are not text included. The api-server takes this as the mark of a chain that hands over the whole request, and holds a request for its owner only with it.
	extAuthz := handsOverWholeRequest(extAuthzHTTPFilter(p))
	hcm := ev{
		"@type":           "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
		"stat_prefix":     p.named("terminate_any"),
		"http_filters":    []any{extAuthz, noRequestTrailersHTTPFilter(), dynamicForwardProxyHTTPFilter(p), routerHTTPFilter()},
		"upgrade_configs": []any{ev{"upgrade_type": "websocket"}},
		"route_config": ev{
			"name": "forward_any",
			"virtual_hosts": []any{
				ev{
					"name":                      "default",
					"domains":                   []any{"*"},
					"routes":                    []any{withCredentialsContext(ev{"match": ev{"prefix": "/"}, "route": ev{"cluster": "dynamic_forward_proxy_https", "timeout": "0s"}}, "")},
					"request_headers_to_remove": append(chainHeadersToRemove(p), decryptAnyGatewayHeaders...),
				},
			},
		},
	}
	if p.OTel.Traces {
		hcm["tracing"] = otelTracing(p, 1)
	}
	if p.OTel.AccessLogs || p.AccessLog {
		hcm["access_log"] = hcmAccessLog(p, "*", "terminate_any", "terminate_any", "chains")
	}
	return ev{
		"name":                             "terminate_any",
		"transport_socket_connect_timeout": decryptAnyHandshakeTimeout,
		"transport_socket": ev{
			"name": "envoy.transport_sockets.tls",
			"typed_config": ev{
				"@type":                                "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext",
				"disable_stateless_session_resumption": true,
				"disable_stateful_session_resumption":  true,
				"common_tls_context": ev{
					"alpn_protocols": []any{"h2", "http/1.1"},
					"custom_tls_certificate_selector": ev{
						"name": "envoy.tls.certificate_selectors.on_demand_secret",
						"typed_config": ev{
							"@type": "type.googleapis.com/envoy.extensions.transport_sockets.tls.cert_selectors.on_demand_secret.v3.Config",
							"config_source": ev{
								"resource_api_version": "V3",
								"api_config_source": ev{
									"api_type":              "GRPC",
									"transport_api_version": "V3",
									"grpc_services": []any{ev{
										"envoy_grpc": ev{"cluster_name": p.named("certificate_cluster"), "authority": p.ExtAuthzAuthority},
									}},
								},
							},
							"certificate_mapper": ev{
								"name": "envoy.tls.certificate_mappers.sni",
								"typed_config": ev{
									"@type":         "type.googleapis.com/envoy.extensions.transport_sockets.tls.cert_mappers.sni.v3.SNI",
									"default_value": decryptAnyNoServerName,
								},
							},
						},
					},
				},
			},
		},
		"filters": []any{ev{"name": "envoy.filters.network.http_connection_manager", "typed_config": hcm}},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: where a Restricted Agent's gateway asks for certificates: the api-server's gateway-facing port, at the release's one ext-authz Service, with this Agent named in the gRPC authority, as the egress check is. It is a cluster of its own so that the one open request per host name never takes a place from the egress checks.
func certificateCluster(p bootstrapParams) ev {
	c := extAuthzCluster(p)
	name := p.named("certificate_cluster")
	c["name"] = name
	c["load_assignment"] = socketLoadAssignment(name, p.ExtAuthzHost, p.ExtAuthzPort)
	return c
}

func gatewayClusters(p bootstrapParams, perAgent bool) []any {
	var clusters []any
	if perAgent {
		clusters = append(clusters, internalListenerCluster("tls_inspect_internal"))
	}
	clusters = append(clusters,
		dynamicForwardProxyCluster("dynamic_forward_proxy_https", p.dnsCacheConfig(), true, p.UpstreamTrustedCA),
		dynamicForwardProxyCluster("dynamic_forward_proxy_tcp", p.dnsCacheConfig(), false, ""),
		dynamicForwardProxyCluster("dynamic_forward_proxy_http", p.dnsCacheConfig(), false, ""),
		pinnedTCPCluster("harness_passthrough", p.HarnessHost, p.HarnessPort),
	)
	if p.ObjectStoreAuthority != "" {
		clusters = append(clusters, pinnedTCPCluster("objectstore_passthrough", p.ObjectStoreHost, p.ObjectStorePort))
	}
	if perAgent {
		for _, c := range p.Chains {
			if c.Credentialed() {
				clusters = append(clusters, buildUpstreamCluster(c, p.UpstreamTrustedCA, p.APIServerHost, p.APIServerPort))
			}
		}
	}
	if p.Telemetry {
		clusters = append(clusters, pinnedTCPCluster("otel_collector", p.TelemetryCollectorHost, p.TelemetryCollectorPort))
	}
	if perAgent {
		clusters = append(clusters, agentKeyClusters(p)...)
		clusters = append(clusters, extAuthzCluster(p))
		if p.DecryptEveryHost {
			clusters = append(clusters, certificateCluster(p))
		}
	}
	if p.OTel.Collector {
		clusters = append(clusters, buildOTelExportCluster(p))
	}
	return clusters
}

func internalListenerCluster(name string) ev {
	return ev{
		"name":            name,
		"connect_timeout": "1s",
		"load_assignment": ev{
			"cluster_name": name,
			"endpoints": []any{
				ev{"lb_endpoints": []any{
					ev{"endpoint": ev{"address": ev{"envoy_internal_address": ev{"server_listener_name": name}}}},
				}},
			},
		},
	}
}

func extAuthzCluster(p bootstrapParams) ev {
	name := p.named("ext_authz_cluster")
	return ev{
		"name":            name,
		"connect_timeout": "1s",
		"type":            "STRICT_DNS",
		"lb_policy":       "ROUND_ROBIN",
		"typed_extension_protocol_options": ev{
			"envoy.extensions.upstreams.http.v3.HttpProtocolOptions": ev{
				"@type":                "type.googleapis.com/envoy.extensions.upstreams.http.v3.HttpProtocolOptions",
				"explicit_http_config": ev{"http2_protocol_options": ev{}},
			},
		},
		"load_assignment": socketLoadAssignment(name, p.ExtAuthzHost, p.ExtAuthzPort),
	}
}

func dynamicForwardProxyCluster(name string, dnsCache ev, withTLS bool, trustedCA string) ev {
	c := ev{
		"name":            name,
		"connect_timeout": "5s",
		"lb_policy":       "CLUSTER_PROVIDED",
		"cluster_type": ev{
			"name": "envoy.clusters.dynamic_forward_proxy",
			"typed_config": ev{
				"@type":            "type.googleapis.com/envoy.extensions.clusters.dynamic_forward_proxy.v3.ClusterConfig",
				"dns_cache_config": dnsCache,
			},
		},
	}
	if withTLS {
		c["transport_socket"] = ev{
			"name": "envoy.transport_sockets.tls",
			"typed_config": ev{
				"@type": "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.UpstreamTlsContext",
				"common_tls_context": ev{
					"tls_params":         upstreamTLSParams(),
					"validation_context": ev{"trusted_ca": ev{"filename": trustedCA}},
				},
			},
		}
	}
	return c
}

// UNIT_BOUNDARY_DESCRIPTION: what every TLS connection the gateway dials offers the site. Envoy's client default stops at TLS 1.2, where BoringSSL accepts an ECDSA server certificate only on a curve the client offers for key exchange, and Envoy offers X25519 and P-256 alone, so a site whose certificate has a P-384 key, such as `mcp.figma.com` since December 2026, failed every handshake with `BAD_ECC_CERT` and every request with `503 UF`. TLS 1.3 judges the certificate by signature algorithm instead, where P-384 is offered, and it is what curl and browsers negotiate with the same sites.
func upstreamTLSParams() ev {
	return ev{"tls_maximum_protocol_version": "TLSv1_3"}
}

func pinnedTCPCluster(name, host string, port int) ev {
	return ev{
		"name":              name,
		"connect_timeout":   "5s",
		"type":              "STRICT_DNS",
		"dns_lookup_family": "V4_PREFERRED",
		"lb_policy":         "ROUND_ROBIN",
		"load_assignment":   socketLoadAssignment(name, host, port),
	}
}

/* UNIT_BOUNDARY_DESCRIPTION: a chain marked in-cluster dials the api-server's public Service by name and port, plain TCP — the ambient mesh carries it, as it carries the Agent Key chain — instead of the host the Agent named, so no Host, SNI or DNS answer can send the install's key anywhere else. */
func buildUpstreamCluster(c envoyHostChain, trustedCA string, apiserverHost string, apiserverPort int) ev {
	if c.InCluster {
		return pinnedTCPCluster(c.UpstreamCluster, apiserverHost, apiserverPort)
	}
	if c.UpstreamCAFile != "" {
		trustedCA = c.UpstreamCAFile
	}
	cluster := ev{
		"name":              c.UpstreamCluster,
		"connect_timeout":   "5s",
		"type":              "STRICT_DNS",
		"dns_lookup_family": "V4_PREFERRED",
		"lb_policy":         "ROUND_ROBIN",
		"load_assignment":   socketLoadAssignment(c.UpstreamCluster, c.Host, c.UpstreamPortValue()),
		"transport_socket": ev{
			"name": "envoy.transport_sockets.tls",
			"typed_config": ev{
				"@type":         "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.UpstreamTlsContext",
				"sni":           c.Host,
				"auto_host_sni": false,
				"common_tls_context": ev{
					"tls_params": upstreamTLSParams(),
					"validation_context": ev{
						"trusted_ca":                    ev{"filename": trustedCA},
						"match_typed_subject_alt_names": []any{ev{"san_type": "DNS", "matcher": ev{"exact": c.Host}}},
					},
				},
			},
		},
	}
	if c.HTTP2 {
		cluster["typed_extension_protocol_options"] = ev{
			"envoy.extensions.upstreams.http.v3.HttpProtocolOptions": ev{
				"@type": "type.googleapis.com/envoy.extensions.upstreams.http.v3.HttpProtocolOptions",
				"use_downstream_protocol_config": ev{
					"http_protocol_options":  ev{},
					"http2_protocol_options": ev{},
				},
			},
		}
	}
	return cluster
}

func buildOTelExportCluster(p bootstrapParams) ev {
	cluster := ev{
		"name":              "otel_export",
		"connect_timeout":   "5s",
		"type":              "STRICT_DNS",
		"dns_lookup_family": "V4_PREFERRED",
		"lb_policy":         "ROUND_ROBIN",
		"load_assignment":   socketLoadAssignment("otel_export", p.OTel.CollectorHost, p.OTel.CollectorPort),
	}
	if p.OTel.GRPC {
		cluster["typed_extension_protocol_options"] = ev{
			"envoy.extensions.upstreams.http.v3.HttpProtocolOptions": ev{
				"@type":                "type.googleapis.com/envoy.extensions.upstreams.http.v3.HttpProtocolOptions",
				"explicit_http_config": ev{"http2_protocol_options": ev{}},
			},
		}
	}
	if p.OTel.Secure {
		cluster["transport_socket"] = ev{
			"name": "envoy.transport_sockets.tls",
			"typed_config": ev{
				"@type": "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.UpstreamTlsContext",
				"sni":   p.OTel.CollectorHost,
				"common_tls_context": ev{
					"tls_params":         upstreamTLSParams(),
					"validation_context": ev{"trusted_ca": ev{"filename": p.UpstreamTrustedCA}},
				},
			},
		}
	}
	return cluster
}

func socketLoadAssignment(clusterName, host string, port int) ev {
	return ev{
		"cluster_name": clusterName,
		"endpoints": []any{
			ev{"lb_endpoints": []any{
				ev{"endpoint": ev{"address": ev{"socket_address": ev{"address": host, "port_value": port}}}},
			}},
		},
	}
}

func extAuthzHTTPFilter(p bootstrapParams) ev {
	return ev{
		"name": "envoy.filters.http.ext_authz",
		"typed_config": ev{
			"@type":                 "type.googleapis.com/envoy.extensions.filters.http.ext_authz.v3.ExtAuthz",
			"transport_api_version": "V3",
			"failure_mode_allow":    false,
			"grpc_service": ev{
				"envoy_grpc": ev{"cluster_name": p.named("ext_authz_cluster"), "authority": p.ExtAuthzAuthority},
				"timeout":    fmt.Sprintf("%ds", p.ExtAuthzTimeoutSeconds),
			},
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the largest body of a model call the gateway sends to the ext_authz check for web search control: the Messages API's own request limit, under the 33 MiB the api-server accepts in one gRPC message. The check needs the whole body, because a body read in part could carry its web search tool past the part that was read, so a larger body is answered 413 at the gateway and never reaches the provider.
const modelCallBodyLimitBytes = 32 << 20

// UNIT_BOUNDARY_DESCRIPTION: the largest request body the gateway sends to the ext_authz check for a Connection that asks for its body to be checked. Such a body is one tool call of an MCP client, a few kilobytes, and the check reads every byte of it, so the limit is far under a model call's. A larger body is answered 413 at the gateway and never reaches the upstream, because a body read in part could hide a tool call past the part that was read.
const connectionBodyLimitBytes = 4 << 20

func withWholeRequestBody(extAuthz ev, limitBytes int) ev {
	extAuthz["typed_config"].(ev)["with_request_body"] = ev{
		"max_request_bytes":     limitBytes,
		"allow_partial_message": false,
		"pack_as_bytes":         true,
	}
	return extAuthz
}

// UNIT_BOUNDARY_DESCRIPTION: makes a chain's check carry the server name of the TLS session the request came on. The chain and its credential are chosen by that name, while the Host header is whatever the agent wrote, so a check that limits what a Connection may do must read the name the agent cannot forge.
func withServerName(extAuthz ev) ev {
	extAuthz["typed_config"].(ev)["include_tls_session"] = true
	return extAuthz
}

// UNIT_BOUNDARY_DESCRIPTION: whether any chain of this agent checks a body. Then every TLS chain of the agent sends its server name, not only the checked one. The api-server refuses a TLS request without a server name from an agent that holds a read-only Connection, because such a request comes from a gateway that has not restarted onto the check, where a forged Host could hide the checked host. An agent with no checked chain renders what it rendered before.
func (p bootstrapParams) checksAnyBody() bool {
	for _, c := range p.Chains {
		if c.CheckBody {
			return true
		}
	}
	return false
}

func agentKeyExtAuthz(p bootstrapParams) ev {
	if p.checksAnyBody() {
		return withServerName(extAuthzHTTPFilter(p))
	}
	return extAuthzHTTPFilter(p)
}

func extAuthzDisabledPerRoute() ev {
	return ev{
		"envoy.filters.http.ext_authz": ev{
			"@type":    "type.googleapis.com/envoy.extensions.filters.http.ext_authz.v3.ExtAuthzPerRoute",
			"disabled": true,
		},
	}
}

func dynamicForwardProxyHTTPFilter(p bootstrapParams) ev {
	return ev{
		"name": "envoy.filters.http.dynamic_forward_proxy",
		"typed_config": ev{
			"@type":            "type.googleapis.com/envoy.extensions.filters.http.dynamic_forward_proxy.v3.FilterConfig",
			"dns_cache_config": p.dnsCacheConfig(),
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: removes every trailer of a request. The check sees a request's headers and body and never its trailers, so a trailer would leave unseen with a request its owner allowed.
func noRequestTrailersHTTPFilter() ev {
	return ev{
		"name": "envoy.filters.http.header_mutation",
		"typed_config": ev{
			"@type": "type.googleapis.com/envoy.extensions.filters.http.header_mutation.v3.HeaderMutation",
			"mutations": ev{
				"request_trailers_mutations": []any{
					ev{"remove_on_match": ev{"key_matcher": ev{"safe_regex": ev{"regex": ".*"}}}},
				},
			},
		},
	}
}

func routerHTTPFilter() ev {
	return ev{
		"name":         "envoy.filters.http.router",
		"typed_config": ev{"@type": "type.googleapis.com/envoy.extensions.filters.http.router.v3.Router"},
	}
}

/* UNIT_BOUNDARY_DESCRIPTION: every forward proxy of one Envoy names this one cache, and Envoy refuses the whole configuration when two of them describe it differently. A longer keep holds more names at once, so the cache admits more of them, and refreshes a kept name at most once a minute so the keep does not multiply DNS queries. */
func (p bootstrapParams) dnsCacheConfig() ev {
	cache := ev{"name": "dns_cache", "dns_lookup_family": "V4_PREFERRED"}
	if p.DNSKeepSeconds > 0 {
		cache["host_ttl"] = fmt.Sprintf("%ds", p.DNSKeepSeconds)
		cache["max_hosts"] = 8192
		cache["dns_min_refresh_rate"] = "60s"
	}
	return cache
}

func otelTracing(p bootstrapParams, maxPathTagLength int) ev {
	tracerTC := ev{
		"@type":              "type.googleapis.com/envoy.config.trace.v3.OpenTelemetryConfig",
		"service_name":       p.OTel.ServiceName,
		"resource_detectors": otelEnvironmentResourceDetectors(),
	}
	if p.OTel.GRPC {
		tracerTC["grpc_service"] = otlpGRPCService()
	} else {
		tracerTC["http_service"] = otlpHTTPService(p.OTel.TracesURI)
	}
	return ev{
		"spawn_upstream_span": false,
		"max_path_tag_length": maxPathTagLength,
		"random_sampling":     ev{"value": p.OTel.SamplingPercent},
		"provider":            ev{"name": "envoy.tracers.opentelemetry", "typed_config": tracerTC},
	}
}

func otelEnvironmentResourceDetectors() []any {
	return []any{
		ev{
			"name":         "envoy.tracers.opentelemetry.resource_detectors.environment",
			"typed_config": ev{"@type": "type.googleapis.com/envoy.extensions.tracers.opentelemetry.resource_detectors.v3.EnvironmentResourceDetectorConfig"},
		},
	}
}

const gatewayStatsFlushInterval = "60s"

func gatewayStatsConfig() ev {
	return ev{
		"stats_matcher": ev{
			"inclusion_list": ev{"patterns": []any{
				ev{"prefix": "http."},
				ev{"prefix": "tcp."},
				ev{"prefix": "cluster."},
				ev{"prefix": "ext_authz."},
				ev{"prefix": "dns_cache."},
				ev{"prefix": "access_logs."},
				ev{"exact": "server.live"},
				ev{"exact": "server.state"},
				ev{"exact": "server.uptime"},
				ev{"exact": "server.concurrency"},
				ev{"exact": "server.memory_allocated"},
				ev{"exact": "server.memory_heap_size"},
				ev{"exact": "server.memory_physical_size"},
				ev{"exact": "server.total_connections"},
				ev{"exact": "main_thread.watchdog_miss"},
				ev{"exact": "main_thread.watchdog_mega_miss"},
				ev{"exact": "workers.watchdog_miss"},
				ev{"exact": "workers.watchdog_mega_miss"},
				ev{"exact": "server.days_until_first_cert_expiring"},
				ev{"exact": "listener_manager.total_listeners_active"},
				ev{"exact": "listener_manager.listener_create_failure"},
			}},
		},
	}
}

func otlpGRPCService() ev {
	return ev{"envoy_grpc": ev{"cluster_name": "otel_export"}, "timeout": "5s"}
}

func otlpHTTPService(uri string) ev {
	return ev{"http_uri": ev{"uri": uri, "cluster": "otel_export", "timeout": "5s"}}
}

func reqWithoutQueryFormatters() []any {
	return []any{
		ev{
			"name":         "envoy.formatter.req_without_query",
			"typed_config": ev{"@type": "type.googleapis.com/envoy.extensions.formatter.req_without_query.v3.ReqWithoutQuery"},
		},
	}
}

func otlpResourceAttrs(serviceName, agentID string) ev {
	return ev{"values": []any{
		alAttr("service.name", serviceName),
		alAttr("platform.gateway.id", agentID),
	}}
}

func alAttr(key, val string) ev {
	return ev{"key": key, "value": ev{"string_value": val}}
}

func otelAccessLog(p bootstrapParams, statPrefix, body string, attrs []any, withQueryFormatters bool) ev {
	tc := ev{
		"@type":                  "type.googleapis.com/envoy.extensions.access_loggers.open_telemetry.v3.OpenTelemetryAccessLogConfig",
		"stat_prefix":            statPrefix,
		"disable_builtin_labels": true,
		"resource_attributes":    otlpResourceAttrs(p.OTel.ServiceName, p.OTel.AgentID),
		"body":                   ev{"string_value": body},
		"attributes":             ev{"values": attrs},
	}
	if withQueryFormatters {
		tc["formatters"] = reqWithoutQueryFormatters()
	}
	if p.OTel.GRPC {
		tc["grpc_service"] = otlpGRPCService()
	} else {
		tc["http_service"] = otlpHTTPService(p.OTel.LogsURI)
	}
	return tc
}

func fileAccessLog(jsonFormat, filter ev, withQueryFormatters bool) ev {
	logFormat := ev{"json_format": jsonFormat}
	if withQueryFormatters {
		logFormat["formatters"] = reqWithoutQueryFormatters()
	}
	logger := ev{
		"name": "envoy.access_loggers.file",
		"typed_config": ev{
			"@type":      "type.googleapis.com/envoy.extensions.access_loggers.file.v3.FileAccessLog",
			"path":       "/dev/stdout",
			"log_format": logFormat,
		},
	}
	if filter != nil {
		logger["filter"] = filter
	}
	return logger
}

func otelAccessLogLogger(tc ev, filter ev) ev {
	logger := ev{"name": "envoy.access_loggers.open_telemetry", "typed_config": tc}
	if filter != nil {
		logger["filter"] = filter
	}
	return logger
}

func dualAccessLog(p bootstrapParams, serviceName, agentID, fileChain, otlpChain, statPrefix, body string, fields [][2]string, filter ev, http bool) []any {
	fileJSON := ev{
		"service_name": serviceName,
		"agent_id":     agentID,
		"start_time":   "%START_TIME%",
	}
	if fileChain != "" {
		fileJSON["chain"] = fileChain
	}
	attrs := make([]any, 0, len(fields)+1)
	attrs = append(attrs, alAttr("chain", otlpChain))
	for _, f := range fields {
		fileJSON[f[0]] = f[1]
		attrs = append(attrs, alAttr(f[0], f[1]))
	}
	return []any{
		fileAccessLog(fileJSON, filter, http),
		otelAccessLogLogger(otelAccessLog(p, statPrefix, body, attrs, http), filter),
	}
}

func hcmAccessLog(p bootstrapParams, host, fileChain, otlpChain, statPrefix string) []any {
	fields := [][2]string{
		{"method", "%REQ(:METHOD)%"},
		{"authority", "%REQ(:AUTHORITY)%"},
		{"path", "%REQ_WITHOUT_QUERY(:PATH)%"},
		{"response_code", "%RESPONSE_CODE%"},
		{"response_flags", "%RESPONSE_FLAGS%"},
		{"duration_ms", "%DURATION%"},
		{"upstream_host", "%UPSTREAM_HOST%"},
		{"bytes_received", "%BYTES_RECEIVED%"},
		{"bytes_sent", "%BYTES_SENT%"},
	}
	if p.OTel.AccessLogs {
		fields = append(fields, [2]string{"x_request_id", "%REQ(X-REQUEST-ID)%"})
		return dualAccessLog(p, gatewayOTelServiceName, p.InstanceID, fileChain, otlpChain, statPrefix, "%REQ(:METHOD)% %REQ_WITHOUT_QUERY(:PATH)% %RESPONSE_CODE%", fields, nil, true)
	}
	fileJSON := ev{
		"service_name":           gatewayOTelServiceName,
		"agent_id":               p.InstanceID,
		"start_time":             "%START_TIME%",
		"response_duration_ms":   "%RESPONSE_DURATION%",
		"upstream_local_address": "%UPSTREAM_LOCAL_ADDRESS%",
	}
	if fileChain != "" {
		fileJSON["chain"] = fileChain
	}
	if host != "" {
		fileJSON["host"] = host
	}
	for _, f := range fields {
		if f[0] != "authority" {
			fileJSON[f[0]] = f[1]
		}
	}
	return []any{fileAccessLog(fileJSON, nil, true)}
}

func collectorAccessLog(p bootstrapParams) []any {
	errFilter := ev{
		"or_filter": ev{
			"filters": []any{
				ev{"status_code_filter": ev{"comparison": ev{
					"op":    "GE",
					"value": ev{"default_value": 400, "runtime_key": "access_log.otel_collector.min_status"},
				}}},
				ev{"response_flag_filter": ev{}},
			},
		},
	}
	fields := [][2]string{
		{"method", "%REQ(:METHOD)%"},
		{"path", "%REQ_WITHOUT_QUERY(:PATH)%"},
		{"response_code", "%RESPONSE_CODE%"},
		{"response_flags", "%RESPONSE_FLAGS%"},
		{"duration_ms", "%DURATION%"},
		{"upstream_host", "%UPSTREAM_HOST%"},
	}
	return dualAccessLog(p, p.OTel.ServiceName, p.OTel.AgentID, "terminate_otel_collector", "terminate_otel_collector", "otel_transit", "telemetry delivery failure %REQ(:METHOD)% %REQ_WITHOUT_QUERY(:PATH)% %RESPONSE_CODE% %RESPONSE_FLAGS%", fields, errFilter, true)
}

func l4AccessLog(p bootstrapParams) []any {
	fields := [][2]string{
		{"requested_server_name", "%REQUESTED_SERVER_NAME%"},
		{"upstream_host", "%UPSTREAM_HOST%"},
		{"response_flags", "%RESPONSE_FLAGS%"},
		{"duration_ms", "%DURATION%"},
		{"bytes_received", "%BYTES_RECEIVED%"},
		{"bytes_sent", "%BYTES_SENT%"},
	}
	return dualAccessLog(p, p.OTel.ServiceName, p.OTel.AgentID, "l4_authz_passthrough", "l4_authz_passthrough", "l4", "SNI %REQUESTED_SERVER_NAME%", fields, nil, false)
}

func luaQueryParamScript(header, param string) string {
	return fmt.Sprintf(`local HEADER = %s
local PARAM  = %s
-- Percent-encode every byte outside RFC 3986 unreserved. Without this, a
-- credential containing & or = would break out of its query parameter — the
-- splitter below frames on those bytes literally. We encode the credential
-- value but not PARAM (PARAM is api-server-validated against the URL-safe
-- charset, so it's already safe).
local function urlencode(s)
  return (string.gsub(s, "[^A-Za-z0-9%%-_.~]", function(c)
    return string.format("%%%%%%02X", string.byte(c))
  end))
end
function envoy_on_request(rh)
  local h = rh:headers()
  local cred = h:get(HEADER)
  if cred == nil or cred == "" then return end
  h:remove(HEADER)
  cred = urlencode(cred)
  local path = h:get(":path")
  if path == nil then return end
  local qi = string.find(path, "?", 1, true)
  local prefix, query
  if qi then
    prefix = string.sub(path, 1, qi)
    query  = string.sub(path, qi + 1)
  else
    prefix = path .. "?"
    query  = ""
  end
  local out = {}
  local replaced = false
  for pair in string.gmatch(query, "[^&]+") do
    local eq = string.find(pair, "=", 1, true)
    local key = eq and string.sub(pair, 1, eq - 1) or pair
    if key == PARAM then
      out[#out + 1] = PARAM .. "=" .. cred
      replaced = true
    else
      out[#out + 1] = pair
    end
  end
  if not replaced then
    out[#out + 1] = PARAM .. "=" .. cred
  end
  h:replace(":path", prefix .. table.concat(out, "&"))
end
`, strconv.Quote(header), strconv.Quote(param))
}
