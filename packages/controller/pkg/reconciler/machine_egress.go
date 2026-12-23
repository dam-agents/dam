package reconciler

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/util/intstr"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

// UNIT_BOUNDARY_DESCRIPTION: transparent egress for a vm Agent's machine. Everything in a machine — the harness, docker containers and builds, k3s pods, a platform nested inside — reaches the network through its gateway without proxy settings: the runner points smolvm's relay of every guest DNS query at the gateway's resolver, which answers every name with the gateway's own address, and the gateway accepts TLS routed by SNI and plain HTTP routed by Host on the ordinary ports. The DNS answer grants nothing: a connection lands in the same chains a CONNECT does, where every chain that dials a host of the agent's choosing checks egress first, so a never-approved host is held for approval exactly as through the proxy. The resolver never forwards or recurses, so no query name the machine sends leaves the gateway. The gateway's forward proxy looks up the server name of a connection when it arrives, before the check, and dials it only once the check allows. Container Agents keep the explicit proxy only.
const (
	gatewayMachineDNSPort  = 10053
	machineDNSCorefileKey  = "Corefile"
	machineDNSGatewayIPEnv = "GATEWAY_IP"
)

// UNIT_BOUNDARY_DESCRIPTION: A name no public resolver could answer — a single label, or one under a special-use or cluster-internal suffix such as `svc`, `local` or `internal` — does not exist. A cluster inside the machine relies on that: its resolver asks upstream before its own search list, and a gateway address for `<service>.<namespace>.svc` would send it to the gateway instead of the Service. One name is the exception: the api-server's own Service, which the Connection that drives this install names over HTTPS, so that name answers with the gateway's address and its chain takes the request to the Service inside the cluster. Every other name's A gets the gateway's own address, AAAA an empty answer so clients fall back to IPv4, and every other type is refused. There is no forward plugin, so nothing is ever resolved upstream, and no log plugin, because a query name can carry data the agent should not get to write anywhere. Every template that can decline a query carries `fallthrough`, because a template whose regular expression does not match answers SERVFAIL rather than handing the query to the rule below it: without it one exact name would make every other lookup in the machine fail, on every agent of the install, holding such a Connection or not.
func machineDNSCorefile(cfg *config.Config) string {
	return machineDNSServerBlock(gatewayMachineDNSPort, "{$"+machineDNSGatewayIPEnv+"}", "", cfg.APIServerHost())
}

func machineDNSServerBlock(port int, answer, extra, clusterService string) string {
	allowed := ""
	if clusterService != "" {
		quoted := regexp.QuoteMeta(clusterService)
		allowed = fmt.Sprintf(`    template IN A {
        match "^%s\.$"
        answer "{{ .Name }} 60 IN A %s"
        fallthrough
    }
    template IN AAAA {
        match "^%s\.$"
        rcode NOERROR
        fallthrough
    }
`, quoted, answer, quoted)
	}
	return fmt.Sprintf(`.:%d {
%s%s    template ANY ANY {
        match "^[^.]+\.$"
        match "\.(svc|local|localhost|internal|invalid|test|example|home\.arpa)\.$"
        rcode NXDOMAIN
        fallthrough
    }
    template IN A {
        answer "{{ .Name }} 60 IN A %s"
    }
    template IN AAAA {
        rcode NOERROR
    }
    template ANY ANY {
        rcode REFUSED
    }
}
`, port, extra, allowed, answer)
}

type ownerResolverBlock struct {
	Port      int
	ClusterIP string
	/* UNIT_BOUNDARY_DESCRIPTION: the api-server Service name this resolver answers despite the cluster-internal suffixes it otherwise refuses, so an Agent of this owner can name the install it drives. */
	ClusterService string
}

// UNIT_BOUNDARY_DESCRIPTION: the owner gateway's resolver, one CoreDNS for every vm Agent of the owner. Each agent's resolver port is a server block of its own that answers every public name with that agent's own gateway address as a literal, by the same rules as a per-agent resolver. With no agent, one block refuses everything, since CoreDNS with an empty file serves its default whoami on port 53. CoreDNS reads the file again when the volume changes it, so adding or removing an agent never restarts the container and never touches another agent's block.
func ownerResolverCorefile(blocks []ownerResolverBlock) string {
	sorted := slices.Clone(blocks)
	slices.SortFunc(sorted, func(a, b ownerResolverBlock) int { return a.Port - b.Port })
	if len(sorted) == 0 {
		return fmt.Sprintf(".:%d {\n    reload 2s\n    template ANY ANY {\n        rcode REFUSED\n    }\n}\n", gatewayMachineDNSPort)
	}
	var out strings.Builder
	for _, b := range sorted {
		out.WriteString(machineDNSServerBlock(b.Port, b.ClusterIP, "    reload 2s\n", b.ClusterService))
	}
	return out.String()
}

// UNIT_BOUNDARY_DESCRIPTION: the machine's resolver, beside Envoy in the gateway pod. It answers from the address the controller hands it rather than from anything the machine says. It runs /coredns, from the controller image or the upstream one. The upstream binary carries the bind capability as a file capability, and the kernel refuses to exec such a file when the capability is outside the container's bounding set, so NET_BIND_SERVICE is the one capability kept. No uid is set: both images declare a numeric non-root user the kubelet can check against RunAsNonRoot, and OpenShift assigns one from the namespace range.
func machineDNSContainer(cfg *config.Config, gatewayIP string) corev1.Container {
	return corev1.Container{
		Name:            "machine-dns",
		Image:           cfg.MachineDNSImage,
		ImagePullPolicy: corev1.PullIfNotPresent,
		Command:         []string{"/coredns"},
		Args:            []string{"-conf", envoyBootstrapMount + "/" + machineDNSCorefileKey},
		Env:             []corev1.EnvVar{{Name: machineDNSGatewayIPEnv, Value: gatewayIP}},
		Ports: []corev1.ContainerPort{
			{Name: "dns", ContainerPort: gatewayMachineDNSPort, Protocol: corev1.ProtocolUDP},
			{Name: "dns-tcp", ContainerPort: gatewayMachineDNSPort, Protocol: corev1.ProtocolTCP},
		},
		VolumeMounts: []corev1.VolumeMount{{Name: envoyBootstrapVolume, MountPath: envoyBootstrapMount, ReadOnly: true}},
		Resources: corev1.ResourceRequirements{
			Requests: corev1.ResourceList{
				corev1.ResourceCPU:    resource.MustParse("10m"),
				corev1.ResourceMemory: resource.MustParse("16Mi"),
			},
		},
		SecurityContext: &corev1.SecurityContext{
			Capabilities: &corev1.Capabilities{
				Drop: []corev1.Capability{"ALL"},
				Add:  []corev1.Capability{"NET_BIND_SERVICE"},
			},
			AllowPrivilegeEscalation: new(false),
			ReadOnlyRootFilesystem:   new(true),
			RunAsNonRoot:             new(true),
			SeccompProfile:           &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the proxy listener also takes raw TLS, which is what a client with no proxy settings sends to the gateway's address. A TLS inspector peeks at the first bytes without consuming them: a TLS handshake takes the chain that hands the connection to the internal listener a CONNECT tunnel is unwrapped into, and anything else — a CONNECT or a plain HTTP request — takes the proxy's own chain as before. So it reaches exactly what a CONNECT reaches: every chain there that dials a host of the agent's choosing checks egress first, and the telemetry collector's chain, which has no check, reaches only the platform's own collector, as through a CONNECT. It adds a way in on the same port and no way around any check.
func acceptTransparentTLS(listener ev, p bootstrapParams) {
	listener["listener_filters"] = []any{ev{
		"name":         "envoy.filters.listener.tls_inspector",
		"typed_config": ev{"@type": "type.googleapis.com/envoy.extensions.filters.listener.tls_inspector.v3.TlsInspector"},
	}}
	chains := listener["filter_chains"].([]any)
	listener["filter_chains"] = append([]any{ev{
		"filter_chain_match": ev{"transport_protocol": "tls"},
		"filters": []any{ev{
			"name": "envoy.filters.network.tcp_proxy",
			"typed_config": ev{
				"@type":       "type.googleapis.com/envoy.extensions.filters.network.tcp_proxy.v3.TcpProxy",
				"stat_prefix": p.named("transparent_tls"),
				"cluster":     p.named("tls_inspect_internal"),
			},
		}},
	}}, chains...)
}

// UNIT_BOUNDARY_DESCRIPTION: the ports a machine reaches its gateway on once every name resolves to the gateway. TLS and plain HTTP both go to the proxy listener itself: it hands a TLS handshake to the internal listener, and routes an ordinary HTTP request by its Host through the same egress check as an absolute-form one. The one plain-HTTP route without that check is the reserved OTLP path, which forwards only to the platform's collector, whatever Host the request names.
func machineGatewayServicePorts(cfg *config.Config) []corev1.ServicePort {
	return []corev1.ServicePort{
		{Name: "http", Port: 80, TargetPort: intstr.FromInt32(portInt32(cfg.EnvoyPort)), Protocol: corev1.ProtocolTCP},
		{Name: "tls", Port: 443, TargetPort: intstr.FromInt32(portInt32(cfg.EnvoyPort)), Protocol: corev1.ProtocolTCP},
		{Name: "dns", Port: 53, TargetPort: intstr.FromInt32(gatewayMachineDNSPort), Protocol: corev1.ProtocolUDP},
		{Name: "dns-tcp", Port: 53, TargetPort: intstr.FromInt32(gatewayMachineDNSPort), Protocol: corev1.ProtocolTCP},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the gateway pod port the machine's DNS arrives at, after the Service has mapped it — TLS and HTTP arrive on the proxy port, which both policies already admit. NetworkPolicy is evaluated against pod ports rather than Service ports, so the gateway's NetworkPolicy and its runner's egress policy name exactly this beside the proxy port.
func machineGatewayPolicyPorts() []networkingv1.NetworkPolicyPort {
	tcp, udp := corev1.ProtocolTCP, corev1.ProtocolUDP
	dns := intstr.FromInt(gatewayMachineDNSPort)
	return []networkingv1.NetworkPolicyPort{
		{Protocol: &udp, Port: &dns},
		{Protocol: &tcp, Port: &dns},
	}
}
