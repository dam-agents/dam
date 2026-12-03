package config

import (
	"encoding/json"
	"fmt"
	"math"
	"net"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/api/resource"
)

type Config struct {
	Namespace              string
	ReleaseNamespace       string
	ReleaseName            string
	APIServerInstanceLabel string
	LeaseName              string
	PodName                string
	AgentStore             string
	AgentStoreMarker       string
	AgentStoreFrozen       bool
	DatabaseURL            string
	HealthPort             int

	// UNIT_BOUNDARY_DESCRIPTION: how long the leader's lease holds without a renewal, and how long the leader keeps trying to renew before it gives up leading. A stall of the control plane shorter than the renew deadline keeps the leader; a leader that is gone is replaced once its lease runs out.
	LeaseDuration      time.Duration
	LeaseRenewDeadline time.Duration

	// UNIT_BOUNDARY_DESCRIPTION: the rate limit of the controller's kube clients, in requests a second and the burst above it. Every reconcile issues its reads and writes through this limiter, so a fleet that needs more requests than it allows waits in the limiter on every reconcile, an agent start among them.
	KubeQPS   float32
	KubeBurst int

	AgentBase AgentBase

	HarnessTemplateDefaults HarnessTemplateDefaults

	VM          VMConfig
	KubeAPIAddr string

	DefaultUserCPUBudget    resource.Quantity
	DefaultUserMemoryBudget resource.Quantity

	HarnessServerURL       string
	HarnessServerPort      int
	EnvoyImage             string
	MachineDNSImage        string
	EnvoyPort              int
	EnvoyMitmCAIssuer      string
	VMRunnerCAIssuer       string
	OTelEnv                map[string]string
	GatewayOTLPEndpoint    string
	GatewayOTLPProtocol    string
	ExtAuthzPort           int
	ExtAuthzHoldSeconds    int
	IstioTrustDomain       string
	IstioWaypointName      string
	IstioHostProbeSNAT     []string
	TelemetryCollectorHost string
	TelemetryCollectorPort int
	ObjectStoreHost        string
	ObjectStorePort        int
	// UNIT_BOUNDARY_DESCRIPTION: the install's environments domain, empty when it serves no Environments, and the api-server's public port, where its Environment gate answers; an agent's gateway sends that domain there with the Agent's key.
	EnvironmentsDomain string
	APIServerPort      int

	GatewayUpstreamTrustBundle string
	ExtraTrustedCAs            string
	GatewayEgress              GatewayEgress
	// UNIT_BOUNDARY_DESCRIPTION: whether every gateway writes one JSON line per request to its stdout, without an OTel exporter. The e2e lanes turn it on so a failed run shows where a request stalled; the line carries no header value and no query string.
	GatewayAccessLog bool
}

// UNIT_BOUNDARY_DESCRIPTION: the port the controller's health and readiness endpoints listen on. A wedged leader — one that holds the Lease while its store has not answered for minutes — is visible to the kubelet only through a probe, so the port has a default rather than being absent on an install that sets nothing.
func healthPort(raw string) int {
	if raw == "" {
		return 8081
	}
	port, err := strconv.Atoi(raw)
	if err != nil || port <= 0 || port > 65535 {
		return 8081
	}
	return port
}

const otelEnvPrefix = "OTEL_"

func collectOTelEnv() map[string]string {
	out := map[string]string{}
	for _, kv := range os.Environ() {
		eq := strings.IndexByte(kv, '=')
		if eq < 0 {
			continue
		}
		if key := kv[:eq]; strings.HasPrefix(key, otelEnvPrefix) {
			out[key] = kv[eq+1:]
		}
	}
	return out
}

type OTLPExporter struct {
	Host   string
	Port   int
	Secure bool
	GRPC   bool
}

func (c *Config) OTelEnabled() bool {
	_, ok := c.OTelExporter()
	return ok
}

func (c *Config) OTelExporter() (OTLPExporter, bool) {
	if exp, ok := parseOTLPExporter(c.GatewayOTLPEndpoint, c.GatewayOTLPProtocol); ok {
		return exp, true
	}
	return parseOTLPExporter(c.OTelEnv["OTEL_EXPORTER_OTLP_ENDPOINT"], c.OTelEnv["OTEL_EXPORTER_OTLP_PROTOCOL"])
}

func parseOTLPExporter(endpoint, protocol string) (OTLPExporter, bool) {
	raw := strings.TrimSpace(endpoint)
	if raw == "" {
		return OTLPExporter{}, false
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return OTLPExporter{}, false
	}
	exp := OTLPExporter{
		Host:   u.Hostname(),
		Secure: u.Scheme == "https",
		GRPC:   otelUsesGRPC(protocol),
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.Atoi(p); err == nil {
			exp.Port = n
		}
	}
	if exp.Port == 0 {
		if exp.GRPC {
			exp.Port = 4317
		} else {
			exp.Port = 4318
		}
	}
	return exp, true
}

func otelUsesGRPC(proto string) bool {
	switch strings.TrimSpace(strings.ToLower(proto)) {
	case "http/protobuf", "http/json", "http":
		return false
	default:
		return true
	}
}

func (c *Config) TraceSamplingPercent() float64 {
	sampler := strings.TrimSpace(strings.ToLower(c.OTelEnv["OTEL_TRACES_SAMPLER"]))
	arg := strings.TrimSpace(c.OTelEnv["OTEL_TRACES_SAMPLER_ARG"])
	ratioArg := func() float64 {
		if v, err := strconv.ParseFloat(arg, 64); err == nil {
			return min(max(v*100, 0), 100)
		}
		return 100
	}
	switch sampler {
	case "always_off", "parentbased_always_off":
		return 0
	case "always_on", "parentbased_always_on":
		return 100
	case "traceidratio", "parentbased_traceidratio":
		return ratioArg()
	case "":
		if arg != "" {
			return ratioArg()
		}
		return 100
	default:
		return 100
	}
}

func LoadFromEnv() (*Config, error) {
	release := os.Getenv("PLATFORM_RELEASE_NAME")
	if release == "" {
		return nil, fmt.Errorf("required env var PLATFORM_RELEASE_NAME is not set")
	}

	podName := os.Getenv("POD_NAME")
	if podName == "" {
		return nil, fmt.Errorf("required env var POD_NAME is not set")
	}

	cfg := &Config{
		Namespace:              envOrDefault("PLATFORM_AGENT_NAMESPACE", "platform-agents"),
		ReleaseNamespace:       envOrDefault("PLATFORM_RELEASE_NAMESPACE", "default"),
		ReleaseName:            release,
		APIServerInstanceLabel: envOrDefault("PLATFORM_INSTANCE_LABEL", release),
		LeaseName:              envOrDefault("PLATFORM_LEASE_NAME", release+"-controller"),
		PodName:                podName,
		AgentStore:             envOrDefault("PLATFORM_AGENT_STORE", "crd"),
		AgentStoreMarker:       os.Getenv("PLATFORM_AGENT_STORE_MARKER"),
		AgentStoreFrozen:       os.Getenv("PLATFORM_AGENT_STORE_FROZEN") == "true",
		GatewayAccessLog:       os.Getenv("PLATFORM_GATEWAY_ACCESS_LOG") == "true",
		DatabaseURL:            os.Getenv("PLATFORM_DATABASE_URL"),
		HealthPort:             healthPort(os.Getenv("PLATFORM_HEALTH_PORT")),
	}
	var err error
	if cfg.LeaseDuration, err = envDuration("PLATFORM_LEASE_DURATION", 30*time.Second); err != nil {
		return nil, err
	}
	if cfg.LeaseRenewDeadline, err = envDuration("PLATFORM_LEASE_RENEW_DEADLINE", 20*time.Second); err != nil {
		return nil, err
	}
	// UNIT_BOUNDARY_DESCRIPTION: the leader election's own rules, with the controller's two-second retry period: refused here so the error names the settings rather than a panic at the first election. The lease records its duration in whole seconds, so that is what has to outlast the renew deadline.
	if cfg.LeaseDuration.Truncate(time.Second) <= cfg.LeaseRenewDeadline || cfg.LeaseRenewDeadline <= LeaseRetryPeriod*6/5 {
		return nil, fmt.Errorf("PLATFORM_LEASE_DURATION (%s) must be longer than PLATFORM_LEASE_RENEW_DEADLINE (%s), which must be longer than %s", cfg.LeaseDuration, cfg.LeaseRenewDeadline, LeaseRetryPeriod*6/5)
	}
	qps, err := strconv.ParseFloat(envOrDefault("PLATFORM_KUBE_QPS", "500"), 32)
	if err != nil || !(qps > 0) || math.IsInf(qps, 1) {
		return nil, fmt.Errorf("PLATFORM_KUBE_QPS (%q) must be a positive finite number", os.Getenv("PLATFORM_KUBE_QPS"))
	}
	cfg.KubeQPS = float32(qps)
	if cfg.KubeBurst, err = strconv.Atoi(envOrDefault("PLATFORM_KUBE_BURST", "1000")); err != nil || cfg.KubeBurst <= 0 {
		return nil, fmt.Errorf("PLATFORM_KUBE_BURST (%q) must be a positive whole number", os.Getenv("PLATFORM_KUBE_BURST"))
	}
	if (cfg.AgentStore == "postgres" || cfg.AgentStore == "contract") && cfg.DatabaseURL == "" {
		return nil, fmt.Errorf("PLATFORM_DATABASE_URL is required when PLATFORM_AGENT_STORE is postgres or contract")
	}

	if err := decodeJSONEnv("AGENT_BASE", &cfg.AgentBase); err != nil {
		return nil, err
	}
	if err := decodeJSONEnv("AGENT_HARNESS_TEMPLATE_DEFAULTS", &cfg.HarnessTemplateDefaults); err != nil {
		return nil, err
	}
	if err := decodeJSONEnv("AGENT_VM", &cfg.VM); err != nil {
		return nil, err
	}
	if err := decodeJSONEnv("GATEWAY_EGRESS", &cfg.GatewayEgress); err != nil {
		return nil, err
	}
	for _, c := range cfg.GatewayEgress.ExtraCIDRs {
		if _, err := netip.ParsePrefix(c); err != nil {
			return nil, fmt.Errorf("GATEWAY_EGRESS: extraCidrs entry %q is not a CIDR: %w", c, err)
		}
	}
	for i, p := range cfg.GatewayEgress.Peers {
		if p.Namespace == "" || len(p.Ports) == 0 {
			return nil, fmt.Errorf("GATEWAY_EGRESS: peers[%d] needs a namespace and at least one port — without ports it would open every port", i)
		}
		if len(p.PodLabels) == 0 {
			return nil, fmt.Errorf("GATEWAY_EGRESS: peers[%d] needs podLabels — without them it would open every pod in namespace %q", i, p.Namespace)
		}
		for _, port := range p.Ports {
			if port < 1 || port > 65535 {
				return nil, fmt.Errorf("GATEWAY_EGRESS: peers[%d] port %d is out of range", i, port)
			}
		}
	}
	if cfg.VM.Runner.Image == "" || cfg.VM.Runner.Storage == "" {
		return nil, fmt.Errorf("AGENT_VM: runner.image and runner.storage are required")
	}
	if cfg.VM.Runner.MachineMemoryMiB == 0 {
		cfg.VM.Runner.MachineMemoryMiB = 2048
	}
	if cfg.VM.Runner.Resources == nil || cfg.VM.Runner.Resources.Limits.Memory().IsZero() {
		return nil, fmt.Errorf("AGENT_VM: runner.resources.limits.memory is required — the runner admits machines against it, and without one it reads the node's allocatable")
	}
	if cfg.VM.Runner.HostAddress == "" && cfg.VM.Runner.ReleaseHostPath == "" {
		return nil, fmt.Errorf("AGENT_VM: runner.releaseHostPath is required — a new runner image reaches the runner pods only as a hand-off from there")
	}
	if cfg.VM.Runner.Rollout.MaxConcurrent < 0 {
		return nil, fmt.Errorf("AGENT_VM: runner.rollout.maxConcurrent is %d, it must not be negative", cfg.VM.Runner.Rollout.MaxConcurrent)
	}
	if pct := cfg.VM.Runner.Rollout.MaxConcurrentPercent; pct < 0 || pct > 100 {
		return nil, fmt.Errorf("AGENT_VM: runner.rollout.maxConcurrentPercent is %d, it must be between 0 and 100, where 0 leaves the width to maxConcurrent", pct)
	}
	if d := cfg.VM.Runner.Rollout.StalledTimeout; d < 0 {
		return nil, fmt.Errorf("AGENT_VM: runner.rollout.stalledTimeout is %s, it must not be negative", d.AsDuration())
	}
	if h := os.Getenv("KUBERNETES_SERVICE_HOST"); h != "" {
		cfg.KubeAPIAddr = net.JoinHostPort(h, envOrDefault("KUBERNETES_SERVICE_PORT", "443"))
	}
	cfg.OTelEnv = collectOTelEnv()
	cfg.GatewayOTLPEndpoint = os.Getenv("PLATFORM_GATEWAY_OTLP_ENDPOINT")
	cfg.GatewayOTLPProtocol = os.Getenv("PLATFORM_GATEWAY_OTLP_PROTOCOL")

	cfg.HarnessServerURL = os.Getenv("PLATFORM_HARNESS_SERVER_URL")
	cfg.HarnessServerPort = envOrDefaultInt("PLATFORM_HARNESS_SERVER_PORT", 4001)
	cfg.EnvoyImage = envOrDefault("ENVOY_IMAGE", "mirror.gcr.io/envoyproxy/envoy:distroless-v1.40.2")
	cfg.MachineDNSImage = envOrDefault("MACHINE_DNS_IMAGE", "mirror.gcr.io/coredns/coredns:1.15.0")
	cfg.EnvoyPort = envOrDefaultInt("ENVOY_PORT", 10000)
	cfg.EnvoyMitmCAIssuer = envOrDefault("ENVOY_MITM_CA_ISSUER", "platform-mitm-ca-issuer")
	cfg.VMRunnerCAIssuer = envOrDefault("VM_RUNNER_CA_ISSUER", "platform-vm-runner-ca-issuer")
	cfg.ExtAuthzPort = envOrDefaultInt("EXT_AUTHZ_PORT", 4002)
	cfg.ExtAuthzHoldSeconds = envOrDefaultInt("EXT_AUTHZ_HOLD_SECONDS", 1800)
	cfg.IstioTrustDomain = envOrDefault("PLATFORM_ISTIO_TRUST_DOMAIN", "cluster.local")
	cfg.IstioWaypointName = envOrDefault("PLATFORM_ISTIO_WAYPOINT_NAME", "apiserver-waypoint")
	probeSNAT, err := hostProbeSNAT(os.Getenv("PLATFORM_ISTIO_HOST_PROBE_SNAT"))
	if err != nil {
		return nil, err
	}
	cfg.IstioHostProbeSNAT = probeSNAT
	cfg.TelemetryCollectorHost = os.Getenv("PLATFORM_TELEMETRY_COLLECTOR_HOST")
	cfg.EnvironmentsDomain = strings.ToLower(strings.TrimSpace(os.Getenv("PLATFORM_ENVIRONMENTS_DOMAIN")))
	cfg.APIServerPort = envOrDefaultInt("PLATFORM_APISERVER_PORT", 4000)
	cfg.TelemetryCollectorPort = envOrDefaultInt("PLATFORM_TELEMETRY_COLLECTOR_PORT", 4318)
	if extra := os.Getenv("PLATFORM_GATEWAY_UPSTREAM_EXTRA_CAS"); strings.TrimSpace(extra) != "" {
		extras, err := ExtraTrustedCAs(extra)
		if err != nil {
			return nil, fmt.Errorf("PLATFORM_GATEWAY_UPSTREAM_EXTRA_CAS: %w", err)
		}
		bundle, err := GatewayUpstreamTrustBundle(systemCABundle, extras)
		if err != nil {
			return nil, fmt.Errorf("PLATFORM_GATEWAY_UPSTREAM_EXTRA_CAS: %w", err)
		}
		cfg.GatewayUpstreamTrustBundle = bundle
		cfg.ExtraTrustedCAs = extras
	}
	for _, q := range []struct {
		dst      *resource.Quantity
		key, def string
	}{
		{&cfg.DefaultUserCPUBudget, "DEFAULT_USER_CPU_BUDGET", "4"},
		{&cfg.DefaultUserMemoryBudget, "DEFAULT_USER_MEMORY_BUDGET", "8Gi"},
	} {
		v, err := resource.ParseQuantity(envOrDefault(q.key, q.def))
		if err != nil {
			return nil, fmt.Errorf("%s is not a valid K8s quantity: %w", q.key, err)
		}
		*q.dst = v
	}
	if v := os.Getenv("PLATFORM_OBJECT_STORE_AUTHORITY"); v != "" {
		host, port, err := net.SplitHostPort(v)
		if err != nil {
			return nil, fmt.Errorf("PLATFORM_OBJECT_STORE_AUTHORITY must be host:port, got %q: %w", v, err)
		}
		p, err := strconv.Atoi(port)
		if err != nil {
			return nil, fmt.Errorf("PLATFORM_OBJECT_STORE_AUTHORITY port must be numeric, got %q", port)
		}
		cfg.ObjectStoreHost = host
		cfg.ObjectStorePort = p
	}
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	return cfg, nil
}

func (c *Config) validate() error {
	if c.HarnessTemplateDefaults.StorageSize == "" {
		return fmt.Errorf("controller.agent.harnessTemplateDefaults.storageSize is required")
	}
	if _, err := resource.ParseQuantity(c.HarnessTemplateDefaults.StorageSize); err != nil {
		return fmt.Errorf("controller.agent.harnessTemplateDefaults.storageSize %q is not a valid K8s quantity: %w", c.HarnessTemplateDefaults.StorageSize, err)
	}
	if r := c.HarnessTemplateDefaults.Resources; r == nil || r.Limits.Cpu().IsZero() || r.Limits.Memory().IsZero() {
		return fmt.Errorf("controller.agent.harnessTemplateDefaults.resources.limits must set cpu and memory (the default agent size and the budget fallback for legacy specs)")
	}
	return nil
}

func (c *Config) ExtAuthzServiceName(instanceID string) string {
	return fmt.Sprintf("%s-extauthz-%s", c.ReleaseName, instanceID)
}

func (c *Config) ExtAuthzHostFor(instanceID string) string {
	return fmt.Sprintf("%s.%s.svc.cluster.local", c.ExtAuthzServiceName(instanceID), c.ReleaseNamespace)
}

// UNIT_BOUNDARY_DESCRIPTION: the api-server's public Service, the one the environments Ingress sends every Environment address to.
func (c *Config) APIServerHost() string {
	return fmt.Sprintf("%s-apiserver.%s.svc.cluster.local", c.ReleaseName, c.ReleaseNamespace)
}

func (c *Config) HarnessHost() string {
	return fmt.Sprintf("%s-apiserver-harness.%s.svc.cluster.local", c.ReleaseName, c.ReleaseNamespace)
}

func (c *Config) TelemetryEnabled() bool { return c.TelemetryCollectorHost != "" }

func (c *Config) PrincipalFor(instanceID string) string {
	return fmt.Sprintf("%s/ns/%s/sa/%s", c.IstioTrustDomain, c.Namespace, instanceID)
}

// UNIT_BOUNDARY_DESCRIPTION: the sources a kubelet probe of a meshed pod arrives from. istio-cni rewrites a host probe's source to one fixed link-local address so ztunnel can tell a probe from a workload's traffic, and an owner gateway's ingress policy admits these on its health port alone — so a value that is not a range would leave that policy ungated or turn the pod never-ready. The defaults are the mesh's own, which the install must match.
var defaultHostProbeSNAT = []string{"169.254.7.127/32", "fd16:9254:7127:1337:ffff:ffff:ffff:ffff/128"}

func hostProbeSNAT(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return defaultHostProbeSNAT, nil
	}
	var cidrs []string
	if err := json.Unmarshal([]byte(raw), &cidrs); err != nil {
		return nil, fmt.Errorf("PLATFORM_ISTIO_HOST_PROBE_SNAT: invalid JSON: %w", err)
	}
	if len(cidrs) == 0 {
		return nil, fmt.Errorf("PLATFORM_ISTIO_HOST_PROBE_SNAT: names no source, so the owner gateway would never turn ready")
	}
	for _, cidr := range cidrs {
		if _, err := netip.ParsePrefix(cidr); err != nil {
			return nil, fmt.Errorf("PLATFORM_ISTIO_HOST_PROBE_SNAT: entry %q is not a CIDR: %w", cidr, err)
		}
	}
	return cidrs, nil
}

func decodeJSONEnv(key string, dst any) error {
	v := os.Getenv(key)
	if v == "" {
		return nil
	}
	dec := json.NewDecoder(strings.NewReader(v))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("%s: invalid JSON: %w", key, err)
	}
	return nil
}

func envOrDefault(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// UNIT_BOUNDARY_DESCRIPTION: how often a candidate tries for the lease and the leader renews it.
const LeaseRetryPeriod = 2 * time.Second

func envDuration(key string, def time.Duration) (time.Duration, error) {
	v := os.Getenv(key)
	if v == "" {
		return def, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", key, err)
	}
	return d, nil
}

func envOrDefaultInt(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}
