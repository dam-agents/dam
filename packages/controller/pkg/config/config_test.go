package config

import (
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLoadFromEnv_AllSet(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_AGENT_NAMESPACE":   "test-agents",
		"PLATFORM_RELEASE_NAMESPACE": "custom-ns",
		"PLATFORM_RELEASE_NAME":      "my-release",
		"PLATFORM_LEASE_NAME":        "custom-lease",
		"POD_NAME":                   "controller-0",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, "test-agents", cfg.Namespace)
	assert.Equal(t, "custom-ns", cfg.ReleaseNamespace)
	assert.Equal(t, "my-release", cfg.ReleaseName)
	assert.Equal(t, "custom-lease", cfg.LeaseName)
	assert.Equal(t, "controller-0", cfg.PodName)
}

func TestLoadFromEnv_Defaults(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, "platform-agents", cfg.Namespace)
	assert.Equal(t, "default", cfg.ReleaseNamespace)
	assert.Equal(t, "platform-controller", cfg.LeaseName)
	assert.Equal(t, "platform-extauthz-inst-1.default.svc.cluster.local", cfg.ExtAuthzHostFor("inst-1"))
}

// TEST_SCENARIO: the leader lease outlasts a control-plane stall of up to 20 s by default, an install can set its timings, and timings the leader election would refuse fail at startup with the setting named.
func TestLoadFromEnv_LeaseTimings(t *testing.T) {
	setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0"})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, 30*time.Second, cfg.LeaseDuration)
	assert.Equal(t, 20*time.Second, cfg.LeaseRenewDeadline)

	setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0", "PLATFORM_LEASE_DURATION": "1m", "PLATFORM_LEASE_RENEW_DEADLINE": "45s"})
	cfg, err = LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, time.Minute, cfg.LeaseDuration)
	assert.Equal(t, 45*time.Second, cfg.LeaseRenewDeadline)

	for _, bad := range []map[string]string{
		{"PLATFORM_LEASE_DURATION": "20s", "PLATFORM_LEASE_RENEW_DEADLINE": "20s"},
		{"PLATFORM_LEASE_DURATION": "20.5s", "PLATFORM_LEASE_RENEW_DEADLINE": "20.4s"},
		{"PLATFORM_LEASE_RENEW_DEADLINE": "2s"},
		{"PLATFORM_LEASE_DURATION": "thirty"},
	} {
		bad["PLATFORM_RELEASE_NAME"], bad["POD_NAME"] = "platform", "controller-0"
		setEnv(t, bad)
		_, err = LoadFromEnv()
		assert.ErrorContains(t, err, "PLATFORM_LEASE_", "%v", bad)
	}
}

// TEST_SCENARIO: the controller's kube client rate limits default to 500 requests a second with a burst of 1000, an install can set them, and a limit that is not a positive finite number fails at startup with the setting named.
func TestLoadFromEnv_KubeClientRateLimits(t *testing.T) {
	setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0"})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, float32(500), cfg.KubeQPS)
	assert.Equal(t, 1000, cfg.KubeBurst)

	setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0", "PLATFORM_KUBE_QPS": "750.5", "PLATFORM_KUBE_BURST": "1500"})
	cfg, err = LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, float32(750.5), cfg.KubeQPS)
	assert.Equal(t, 1500, cfg.KubeBurst)

	for _, bad := range []map[string]string{
		{"PLATFORM_KUBE_QPS": "0"},
		{"PLATFORM_KUBE_QPS": "-1"},
		{"PLATFORM_KUBE_QPS": "fast"},
		{"PLATFORM_KUBE_QPS": "+Inf"},
		{"PLATFORM_KUBE_BURST": "0"},
		{"PLATFORM_KUBE_BURST": "1.5"},
	} {
		bad["PLATFORM_RELEASE_NAME"], bad["POD_NAME"] = "platform", "controller-0"
		setEnv(t, bad)
		_, err = LoadFromEnv()
		assert.ErrorContains(t, err, "PLATFORM_KUBE_", "%v", bad)
	}
}

func TestLoadFromEnv_Telemetry(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Empty(t, cfg.TelemetryCollectorHost)
	assert.False(t, cfg.TelemetryEnabled())
	assert.Equal(t, 4318, cfg.TelemetryCollectorPort)

	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":             "platform",
		"POD_NAME":                          "controller-0",
		"PLATFORM_TELEMETRY_COLLECTOR_HOST": "platform-clickstack-collector.platform.svc.cluster.local",
		"PLATFORM_TELEMETRY_COLLECTOR_PORT": "4318",
	})
	cfg, err = LoadFromEnv()
	require.NoError(t, err)
	assert.True(t, cfg.TelemetryEnabled())
	assert.Equal(t, "platform-clickstack-collector.platform.svc.cluster.local", cfg.TelemetryCollectorHost)
	assert.Equal(t, 4318, cfg.TelemetryCollectorPort)
}

func TestLoadFromEnv_RejectsMissingStorageSize(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":           "platform",
		"POD_NAME":                        "controller-0",
		"AGENT_HARNESS_TEMPLATE_DEFAULTS": `{}`,
	})
	_, err := LoadFromEnv()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "storageSize")
}

func TestExtAuthzHostFor_ComposesFQDN(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":      "my-release",
		"PLATFORM_RELEASE_NAMESPACE": "custom-ns",
		"POD_NAME":                   "controller-0",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, "my-release-extauthz-abc.custom-ns.svc.cluster.local", cfg.ExtAuthzHostFor("abc"))
}

func TestPrincipalFor_SPIFFEShape(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":       "platform",
		"POD_NAME":                    "controller-0",
		"PLATFORM_AGENT_NAMESPACE":    "agents",
		"PLATFORM_ISTIO_TRUST_DOMAIN": "td.local",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, "td.local/ns/agents/sa/inst-x", cfg.PrincipalFor("inst-x"))
}

// TEST_SCENARIO: an owner gateway's ingress policy admits the mesh's kubelet-probe source, so the controller defaults to the addresses istio-cni rewrites a host probe to, takes the ranges an install names instead, and refuses one that is not a range.
func TestLoadFromEnv_HostProbeSNAT(t *testing.T) {
	setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0"})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, []string{"169.254.7.127/32", "fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128"}, cfg.IstioHostProbeSNAT)

	setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0", "PLATFORM_ISTIO_HOST_PROBE_SNAT": `["169.254.1.1/32"]`})
	cfg, err = LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, []string{"169.254.1.1/32"}, cfg.IstioHostProbeSNAT)

	for raw, want := range map[string]string{
		`["169.254.7.127"]`:         "is not a CIDR",
		`["169.254.7.127/33"]`:      "is not a CIDR",
		`[]`:                        "names no source",
		`{"cidr": "169.254.7.127"}`: "invalid JSON",
	} {
		setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0", "PLATFORM_ISTIO_HOST_PROBE_SNAT": raw})
		_, err = LoadFromEnv()
		require.ErrorContains(t, err, want, raw)
	}
}

func TestLoadFromEnv_MissingRequired(t *testing.T) {
	setEnv(t, map[string]string{})
	_, err := LoadFromEnv()
	assert.Error(t, err)
	assert.Contains(t, err.Error(), "PLATFORM_RELEASE_NAME")
}

func TestLoadFromEnv_MissingPodName(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
	})
	_, err := LoadFromEnv()
	assert.Error(t, err)
	assert.Contains(t, err.Error(), "POD_NAME")
}

func TestLoadFromEnv_AgentBase_Parsed(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
		"AGENT_BASE": `{
			"imagePullSecrets": ["regcred"],
			"vmIdleTimeout": "30m"
		}`,
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	b := cfg.AgentBase
	assert.Equal(t, []string{"regcred"}, b.ImagePullSecrets)
	assert.Equal(t, 30*time.Minute, b.VMIdleTimeout.AsDuration())
}

func TestLoadFromEnv_HarnessTemplateDefaults_Parsed(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
		"AGENT_HARNESS_TEMPLATE_DEFAULTS": `{
			"storageSize": "10Gi",
			"resources": {"limits": {"cpu": "1", "memory": "1Gi"}},
			"mounts": [{"path": "$HOME", "persist": true}, {"path": "/tmp"}],
			"env": [{"name": "PORT", "value": "8080"}]
		}`,
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	d := cfg.HarnessTemplateDefaults
	assert.Equal(t, "10Gi", d.StorageSize)
	require.Len(t, d.Mounts, 2)
	assert.Equal(t, "$HOME", d.Mounts[0].Path)
	assert.True(t, d.Mounts[0].Persist)
	require.Len(t, d.Env, 1)
	assert.Equal(t, "PORT", d.Env[0].Name)
}

func TestLoadFromEnv_AgentBase_IdleTimeoutZero(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
		"AGENT_BASE":            `{"vmIdleTimeout": "0s"}`,
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, time.Duration(0), cfg.AgentBase.VMIdleTimeout.AsDuration())
}

func TestLoadFromEnv_UnknownFieldRejected(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
		"AGENT_BASE":            `{"runtimeClasName": "gvisor"}`,
	})
	_, err := LoadFromEnv()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "AGENT_BASE")
}

func TestLoadFromEnv_GatewayEgressPeers(t *testing.T) {
	for egress, want := range map[string]string{
		`{"peers": [{"namespace": "gpu", "podLabels": {"app": "llm"}, "ports": [8000]}]}`:  "",
		`{"peers": [{"podLabels": {"app": "llm"}, "ports": [8000]}]}`:                      "peers[0] needs a namespace",
		`{"peers": [{"namespace": "gpu"}]}`:                                                "peers[0] needs a namespace and at least one port",
		`{"peers": [{"namespace": "gpu", "podLabels": {"app": "llm"}, "ports": [70000]}]}`: "out of range",
		`{"peers": [{"namespace": "gpu", "podLabels": {}, "ports": [8000]}]}`:              "peers[0] needs podLabels",
		`{"peers": {"namespace": "gpu"}}`:                                                  "GATEWAY_EGRESS: invalid JSON",
	} {
		setEnv(t, map[string]string{"PLATFORM_RELEASE_NAME": "platform", "POD_NAME": "controller-0", "GATEWAY_EGRESS": egress})
		cfg, err := LoadFromEnv()
		if want != "" {
			require.ErrorContains(t, err, want, egress)
			continue
		}
		require.NoError(t, err)
		assert.Equal(t, []GatewayEgressPeer{{Namespace: "gpu", PodLabels: map[string]string{"app": "llm"}, Ports: []int32{8000}}}, cfg.GatewayEgress.Peers)
	}
}

const (
	minAgentBaseJSON               = `{"vmIdleTimeout": "5m"}`
	minAgentVMJSON                 = `{"runner":{"image":"vm-runner:1","storage":"40Gi","resources":{"limits":{"memory":"8Gi"}},"releaseHostPath":"/var/lib/r"}}`
	minHarnessTemplateDefaultsJSON = `{"storageSize": "10Gi", "resources": {"limits": {"cpu": "1", "memory": "1Gi"}}}`
)

func setEnv(t *testing.T, vars map[string]string) {
	t.Helper()
	for _, key := range []string{
		"PLATFORM_AGENT_NAMESPACE", "PLATFORM_RELEASE_NAMESPACE", "PLATFORM_RELEASE_NAME",
		"PLATFORM_LEASE_NAME", "PLATFORM_LEASE_DURATION", "PLATFORM_LEASE_RENEW_DEADLINE", "POD_NAME",
		"AGENT_BASE", "AGENT_HARNESS_TEMPLATE_DEFAULTS",
		"OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_PROTOCOL",
		"OTEL_TRACES_SAMPLER", "OTEL_TRACES_SAMPLER_ARG",
		"OTEL_RESOURCE_ATTRIBUTES", "OTEL_SERVICE_NAME",
		"EXT_AUTHZ_PORT", "EXT_AUTHZ_HOLD_SECONDS",
		"PLATFORM_ISTIO_TRUST_DOMAIN", "PLATFORM_ISTIO_WAYPOINT_NAME", "PLATFORM_ISTIO_HOST_PROBE_SNAT",
		"PLATFORM_TELEMETRY_COLLECTOR_HOST", "PLATFORM_TELEMETRY_COLLECTOR_PORT",
		"PLATFORM_GATEWAY_UPSTREAM_EXTRA_CAS",
		"PLATFORM_AGENT_STORE", "PLATFORM_AGENT_STORE_MARKER",
		"PLATFORM_DATABASE_URL", "PLATFORM_HEALTH_PORT", "PLATFORM_KUBE_QPS", "PLATFORM_KUBE_BURST",
	} {
		os.Unsetenv(key)
		t.Cleanup(func() { os.Unsetenv(key) })
	}
	if _, ok := vars["AGENT_BASE"]; !ok {
		t.Setenv("AGENT_BASE", minAgentBaseJSON)
	}
	if _, ok := vars["AGENT_HARNESS_TEMPLATE_DEFAULTS"]; !ok {
		t.Setenv("AGENT_HARNESS_TEMPLATE_DEFAULTS", minHarnessTemplateDefaultsJSON)
	}
	if _, ok := vars["AGENT_VM"]; !ok {
		t.Setenv("AGENT_VM", minAgentVMJSON)
	}
	for k, v := range vars {
		t.Setenv(k, v)
	}
}

func TestLoadFromEnv_OTelEnv_Relayed(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":       "platform",
		"POD_NAME":                    "controller-0",
		"OTEL_EXPORTER_OTLP_ENDPOINT": "http://otel.platform.svc:4317",
		"OTEL_TRACES_SAMPLER":         "parentbased_always_on",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, "http://otel.platform.svc:4317", cfg.OTelEnv["OTEL_EXPORTER_OTLP_ENDPOINT"])
	assert.Equal(t, "parentbased_always_on", cfg.OTelEnv["OTEL_TRACES_SAMPLER"])
	assert.True(t, cfg.OTelEnabled())
}

func TestLoadFromEnv_OTelEnv_OnlyOtelPrefix(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":       "platform",
		"POD_NAME":                    "controller-0",
		"OTEL_EXPORTER_OTLP_ENDPOINT": "http://otel:4317",
	})
	t.Setenv("SOME_SECRET", "nope")
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	_, leaked := cfg.OTelEnv["SOME_SECRET"]
	assert.False(t, leaked)
}

func TestLoadFromEnv_OTelEnv_DisabledWhenNoEndpoint(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.False(t, cfg.OTelEnabled())
}

func TestOTelExporter_Parsing(t *testing.T) {
	cases := []struct {
		raw, proto string
		want       OTLPExporter
		ok         bool
	}{
		{"", "", OTLPExporter{}, false},
		{"http://otel.platform.svc:4317", "", OTLPExporter{Host: "otel.platform.svc", Port: 4317, GRPC: true}, true},
		{"https://otel.example.com", "grpc", OTLPExporter{Host: "otel.example.com", Port: 4317, Secure: true, GRPC: true}, true},
		{"otel.platform.svc:4317", "", OTLPExporter{Host: "otel.platform.svc", Port: 4317, GRPC: true}, true},
		{"http://otel.platform.svc", "http/protobuf", OTLPExporter{Host: "otel.platform.svc", Port: 4318, GRPC: false}, true},
		{"https://otel.example.com:4318", "http/protobuf", OTLPExporter{Host: "otel.example.com", Port: 4318, Secure: true, GRPC: false}, true},
	}
	for _, tc := range cases {
		env := map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": tc.raw}
		if tc.proto != "" {
			env["OTEL_EXPORTER_OTLP_PROTOCOL"] = tc.proto
		}
		cfg := &Config{OTelEnv: env}
		got, ok := cfg.OTelExporter()
		assert.Equal(t, tc.ok, ok, tc.raw)
		if tc.ok {
			assert.Equal(t, tc.want, got, tc.raw)
		}
	}
}

func TestTraceSamplingPercent(t *testing.T) {
	cases := []struct {
		sampler, arg string
		want         float64
	}{
		{"", "", 100},
		{"always_on", "", 100},
		{"parentbased_always_off", "", 0},
		{"traceidratio", "0.1", 10},
		{"parentbased_traceidratio", "0.25", 25},
		{"", "0.5", 50},
		{"traceidratio", "9", 100},
		{"traceidratio", "bad", 100},
	}
	for _, tc := range cases {
		cfg := &Config{OTelEnv: map[string]string{
			"OTEL_TRACES_SAMPLER":     tc.sampler,
			"OTEL_TRACES_SAMPLER_ARG": tc.arg,
		}}
		assert.Equal(t, tc.want, cfg.TraceSamplingPercent(), "%s/%s", tc.sampler, tc.arg)
	}
}

func TestOTelExporter_GatewayOverrideWins(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":          "platform",
		"POD_NAME":                       "controller-0",
		"OTEL_EXPORTER_OTLP_ENDPOINT":    "http://collector:4318",
		"OTEL_EXPORTER_OTLP_PROTOCOL":    "http/protobuf",
		"PLATFORM_GATEWAY_OTLP_ENDPOINT": "http://collector:4317",
		"PLATFORM_GATEWAY_OTLP_PROTOCOL": "grpc",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	exp, ok := cfg.OTelExporter()
	require.True(t, ok)
	assert.True(t, exp.GRPC)
	assert.Equal(t, 4317, exp.Port)

	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME":          "platform",
		"POD_NAME":                       "controller-0",
		"PLATFORM_GATEWAY_OTLP_ENDPOINT": "http://collector:4317",
	})
	cfg, err = LoadFromEnv()
	require.NoError(t, err)
	assert.True(t, cfg.OTelEnabled(), "override alone must activate gateway telemetry")
	exp, ok = cfg.OTelExporter()
	require.True(t, ok)
	assert.True(t, exp.GRPC)
}

// TEST_SCENARIO: virtualization is enabled with no memory limit on the runner; the controller refuses to start, because the runner would admit machines against the node's whole allocatable while being first evicted.
func TestLoadFromEnv_RejectsAVMRunnerWithNoMemoryLimit(t *testing.T) {
	base := map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
	}
	base["AGENT_VM"] = `{"runner":{"image":"vm-runner:1","storage":"40Gi"}}`
	setEnv(t, base)
	_, err := LoadFromEnv()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "limits.memory")

	base["AGENT_VM"] = `{"runner":{"image":"vm-runner:1","storage":"40Gi","resources":{"limits":{"memory":"8Gi"}},"releaseHostPath":"/var/lib/r"}}`
	setEnv(t, base)
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, "8Gi", cfg.VM.Runner.Resources.Limits.Memory().String())
}

// TEST_SCENARIO: a runner configuration that names no machine memory keeps the chart's 2 GiB, the value a machine takes where its owner's pool cannot size it. Every chart render sends it, so this is the value a hand-written AGENT_VM gets.
func TestLoadFromEnv_MachineMemoryDefaultsToTheChartsValue(t *testing.T) {
	base := map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
	}
	setEnv(t, base)
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, 2048, cfg.VM.Runner.MachineMemoryMiB)
}

// TEST_SCENARIO: runner pods take a new runner image only as a hand-off from the node's release directory, so virtualization with runner pods and no such directory is refused at start. A host runner outside the cluster has no pod to hand off in, and needs none.
func TestLoadFromEnv_RejectsRunnerPodsWithNoReleaseDirectory(t *testing.T) {
	base := map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
	}
	runner := `"image":"vm-runner:1","storage":"40Gi","resources":{"limits":{"memory":"8Gi"}}`
	base["AGENT_VM"] = `{"runner":{` + runner + `}}`
	setEnv(t, base)
	_, err := LoadFromEnv()
	require.Error(t, err)
	assert.Contains(t, err.Error(), "releaseHostPath")

	base["AGENT_VM"] = `{"runner":{` + runner + `,"hostAddress":"192.168.5.2"}}`
	setEnv(t, base)
	_, err = LoadFromEnv()
	require.NoError(t, err)
}

// TEST_SCENARIO: the roll width counts runners or names their share, so a negative count or a share past all of them is a values typo. The controller refuses to start rather than roll no runner, or every one, without saying so.
func TestLoadFromEnv_RejectsARunnerRolloutOutOfRange(t *testing.T) {
	base := map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
	}
	runner := `"image":"vm-runner:1","storage":"40Gi","resources":{"limits":{"memory":"8Gi"}},"releaseHostPath":"/var/lib/r"`
	for _, bad := range []string{`"rollout":{"maxConcurrent":-1}`, `"rollout":{"maxConcurrentPercent":101}`, `"rollout":{"maxConcurrentPercent":-5}`, `"rollout":{"stalledTimeout":"-1m"}`} {
		base["AGENT_VM"] = `{"runner":{` + runner + `,` + bad + `}}`
		setEnv(t, base)
		_, err := LoadFromEnv()
		assert.Error(t, err, bad)
	}

	base["AGENT_VM"] = `{"runner":{` + runner + `,"rollout":{"maxConcurrent":2,"maxConcurrentPercent":10,"settleTimeout":"15m","stalledTimeout":"45m","idleWait":"2h"}}}`
	setEnv(t, base)
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, 2, cfg.VM.Runner.Rollout.MaxConcurrent)
	assert.Equal(t, 10, cfg.VM.Runner.Rollout.MaxConcurrentPercent)
	assert.Equal(t, 15*time.Minute, cfg.VM.Runner.Rollout.SettleTimeout.AsDuration())
	assert.Equal(t, 45*time.Minute, cfg.VM.Runner.Rollout.StalledTimeout.AsDuration())
	assert.Equal(t, 2*time.Hour, cfg.VM.Runner.Rollout.IdleWait.AsDuration())
}

// TEST_SCENARIO: A controller told to read the rows without a database to read them from would start and then refuse every reconcile; it fails at load instead, where the deployment's missing environment is visible.
func TestLoadFromEnv_PostgresModeNeedsItsURL(t *testing.T) {
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
		"PLATFORM_AGENT_STORE":  "postgres",
	})
	if _, err := LoadFromEnv(); err == nil {
		t.Fatal("a Postgres-mode controller loaded with no database URL")
	}
	setEnv(t, map[string]string{
		"PLATFORM_RELEASE_NAME": "platform",
		"POD_NAME":              "controller-0",
		"PLATFORM_AGENT_STORE":  "postgres",
		"PLATFORM_DATABASE_URL": "postgresql://controller@db/platform",
	})
	cfg, err := LoadFromEnv()
	require.NoError(t, err)
	assert.Equal(t, "postgres", cfg.AgentStore)
	assert.Equal(t, "postgresql://controller@db/platform", cfg.DatabaseURL)
	assert.Equal(t, 8081, cfg.HealthPort)
}
