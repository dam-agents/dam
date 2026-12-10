package reconciler

import (
	"context"
	"fmt"
	"log/slog"
	"maps"
	"net/netip"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

// UNIT_BOUNDARY_DESCRIPTION: a gateway injects its owner's credentials into whatever reaches its proxy port, so the only callers it may admit are the ones it serves — the owner's VM runner, which dials it on each machine's behalf, on the proxy port and on the resolver the machine reaches without proxy settings. Without this, each caller's own egress policy is the only gate, so any pod whose egress reaches the gateway — a runner a guest has escaped into, or any other pod in the namespace — gets another owner's credentials injected. HBONE 15008 is not admitted: nothing dials a gateway over the mesh.
func gatewayIngressRules(owner string, cfg *config.Config) []networkingv1.NetworkPolicyIngressRule {
	envoyPort := intstr.FromInt(cfg.EnvoyPort)
	tcp := corev1.ProtocolTCP
	ingress := []networkingv1.NetworkPolicyIngressRule{}
	if owner == "" {
		ingress = append(ingress, networkingv1.NetworkPolicyIngressRule{
			Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &envoyPort}},
		})
	} else {
		runner := networkingv1.NetworkPolicyPeer{PodSelector: &metav1.LabelSelector{MatchLabels: vmRunnerSelector(owner)}}
		ingress = append(ingress, networkingv1.NetworkPolicyIngressRule{
			From:  []networkingv1.NetworkPolicyPeer{runner},
			Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &envoyPort}},
		}, networkingv1.NetworkPolicyIngressRule{
			From:  []networkingv1.NetworkPolicyPeer{runner},
			Ports: machineGatewayPolicyPorts(),
		})
	}
	return ingress
}

// UNIT_BOUNDARY_DESCRIPTION: the api-server ports a gateway dials: ext-authz and the harness, and the public port, where the chain of the Connection that drives this install takes its requests to the install's own Service — and, on an install that serves Environments, where an Agent Key chain takes its requests to the Environment gate. Every route on that port authenticates its caller, as the ingress already sends the whole internet there; a gateway without such a Connection has no key to send and is refused there, and the machine never reaches it.
func apiServerPorts(cfg *config.Config) []int {
	ports := []int{cfg.ExtAuthzPort, cfg.HarnessServerPort, hbonePort}
	if cfg.APIServerPort != 0 {
		ports = append(ports, cfg.APIServerPort)
	}
	return ports
}

// UNIT_BOUNDARY_DESCRIPTION: ext_authz decides on the host name an agent asks for, and Envoy then resolves that name and dials whatever address comes back, so an approved name that resolves to a private address — by its owner's DNS record or by rebinding after approval — would carry the agent into the cluster, the node, or the cloud metadata endpoint. The kernel closes that path whatever a name resolves to: the gateway reaches the public internet, minus the private, loopback, link-local, CGNAT and this-network ranges. Inside the network it reaches only what its own clusters dial: the cluster DNS pods, the api-server on ext-authz and harness and its public port, the harness waypoint, the object store and the telemetry collector, each on its own port and on HBONE 15008, because the gateway is in the ambient mesh and ztunnel carries its in-mesh hops there. The in-cluster peers and the ranges an install opens for its enterprise services come on top, each peer on its own ports, plus HBONE for a peer in the mesh, with the metadata endpoints excepted inside the ranges.
func BuildGatewayNetworkPolicy(pairKey, owner string, cfg *config.Config, ownerRef metav1.OwnerReference) *networkingv1.NetworkPolicy {
	tcp := corev1.ProtocolTCP
	tcpPorts := func(ports ...int) []networkingv1.NetworkPolicyPort {
		out := make([]networkingv1.NetworkPolicyPort, 0, len(ports))
		for _, p := range ports {
			port := intstr.FromInt(p)
			out = append(out, networkingv1.NetworkPolicyPort{Protocol: &tcp, Port: &port})
		}
		return out
	}
	platformPods := func(labels map[string]string) []networkingv1.NetworkPolicyPeer {
		return []networkingv1.NetworkPolicyPeer{{
			NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": cfg.ReleaseNamespace}},
			PodSelector:       &metav1.LabelSelector{MatchLabels: labels},
		}}
	}
	component := func(name string) map[string]string {
		return map[string]string{"app.kubernetes.io/component": name, "app.kubernetes.io/instance": cfg.APIServerInstanceLabel}
	}
	egress := []networkingv1.NetworkPolicyEgressRule{
		{To: []networkingv1.NetworkPolicyPeer{
			{IPBlock: &networkingv1.IPBlock{CIDR: "0.0.0.0/0", Except: gatewayNonPublicIPv4}},
			{IPBlock: &networkingv1.IPBlock{CIDR: "::/0", Except: gatewayNonPublicIPv6}},
		}},
		{To: platformPods(component("apiserver")), Ports: tcpPorts(apiServerPorts(cfg)...)},
		{To: platformPods(map[string]string{"gateway.networking.k8s.io/gateway-name": cfg.IstioWaypointName}), Ports: tcpPorts(hbonePort)},
	}
	if cfg.ObjectStoreHost != "" {
		egress = append(egress, networkingv1.NetworkPolicyEgressRule{To: platformPods(component("seaweedfs")), Ports: tcpPorts(cfg.ObjectStorePort, hbonePort)})
	}
	if cfg.TelemetryEnabled() {
		ports := []int{cfg.TelemetryCollectorPort, hbonePort}
		if exp, ok := cfg.OTelExporter(); ok {
			ports = append(ports, exp.Port)
		}
		egress = append(egress, networkingv1.NetworkPolicyEgressRule{To: platformPods(component("clickstack-collector")), Ports: tcpPorts(ports...)})
	}
	if dns := cfg.GatewayEgress.ClusterDNS; dns.Namespace != "" && len(dns.PodLabels) > 0 {
		udp := corev1.ProtocolUDP
		rule := networkingv1.NetworkPolicyEgressRule{To: []networkingv1.NetworkPolicyPeer{{
			NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": dns.Namespace}},
			PodSelector:       &metav1.LabelSelector{MatchLabels: dns.PodLabels},
		}}}
		ports := dns.Ports
		if len(ports) == 0 {
			ports = []int32{53}
		}
		for _, p := range ports {
			port := intstr.FromInt32(p)
			rule.Ports = append(rule.Ports, networkingv1.NetworkPolicyPort{Protocol: &udp, Port: &port}, networkingv1.NetworkPolicyPort{Protocol: &tcp, Port: &port})
		}
		egress = append(egress, rule)
	}
	for _, peer := range cfg.GatewayEgress.Peers {
		var ports []int
		for _, p := range peer.Ports {
			ports = append(ports, int(p))
		}
		if peer.Mesh {
			ports = append(ports, hbonePort)
		}
		egress = append(egress, networkingv1.NetworkPolicyEgressRule{
			To: []networkingv1.NetworkPolicyPeer{{
				NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": peer.Namespace}},
				PodSelector:       &metav1.LabelSelector{MatchLabels: peer.PodLabels},
			}},
			Ports: tcpPorts(ports...),
		})
	}
	for _, cidr := range cfg.GatewayEgress.ExtraCIDRs {
		except, metadata := exceptMetadata(cidr)
		if metadata {
			continue
		}
		egress = append(egress, networkingv1.NetworkPolicyEgressRule{
			To: []networkingv1.NetworkPolicyPeer{{IPBlock: &networkingv1.IPBlock{CIDR: cidr, Except: except}}},
		})
	}
	return &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{
			Name:      pairKey + "-gateway-policy",
			Namespace: cfg.Namespace,
			Labels: map[string]string{
				LabelAgent:                     pairKey,
				LabelPair:                      pairKey,
				LabelRole:                      RoleGateway,
				"agent-platform.ai/managed-by": "platform-controller",
			},
			OwnerReferences: []metav1.OwnerReference{ownerRef},
		},
		Spec: networkingv1.NetworkPolicySpec{
			PodSelector: metav1.LabelSelector{MatchLabels: map[string]string{LabelPair: pairKey, LabelRole: RoleGateway}},
			PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeIngress, networkingv1.PolicyTypeEgress},
			Ingress:     gatewayIngressRules(owner, cfg),
			Egress:      egress,
		},
	}
}

const hbonePort = 15008

var (
	gatewayNonPublicIPv4 = []string{"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16"}
	// UNIT_BOUNDARY_DESCRIPTION: the IPv6 ranges a gateway never reaches. An IPv4-mapped address needs no entry: a socket sends it as the IPv4 packet it carries, which the block above already closes. A NAT64 address leaves as IPv6, so the private IPv4 ranges come again in their translated form.
	gatewayNonPublicIPv6 = append([]string{"::1/128", "fc00::/7", "fe80::/10"}, nat64OfAll(gatewayNonPublicIPv4)...)
)

// UNIT_BOUNDARY_DESCRIPTION: the cloud metadata endpoints themselves, which stay closed inside any range an install opens for its gateways. They are single addresses rather than all of link-local, so an install can still open a node-local resolver such as 169.254.20.10.
var gatewayMetadataCIDRs = []netip.Prefix{
	netip.MustParsePrefix("169.254.169.254/32"),
	netip.MustParsePrefix("100.100.100.200/32"),
	netip.MustParsePrefix("fd00:ec2::254/128"),
	// UNIT_BOUNDARY_DESCRIPTION: the same endpoints as a NAT64 install names them, since such a range can be opened for the gateway too.
	netip.MustParsePrefix(nat64Of("169.254.169.254/32")),
	netip.MustParsePrefix(nat64Of("100.100.100.200/32")),
}

// UNIT_BOUNDARY_DESCRIPTION: an IPv4 prefix as a NAT64 install writes it: the well-known prefix 64:ff9b::/96, then the IPv4 address in its last four bytes, with the IPv4 prefix length carried onto those bits.
func nat64Of(cidr string) string {
	p, err := netip.ParsePrefix(cidr)
	if err != nil {
		return ""
	}
	v4 := p.Addr().As4()
	bytes16 := [16]byte{0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0, v4[0], v4[1], v4[2], v4[3]}
	return netip.PrefixFrom(netip.AddrFrom16(bytes16), 96+p.Bits()).String()
}

func nat64OfAll(cidrs []string) []string {
	out := make([]string, 0, len(cidrs))
	for _, cidr := range cidrs {
		out = append(out, nat64Of(cidr))
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: every egress block that contains a metadata endpoint has it subtracted, whatever the install listed, so a wide block such as 0.0.0.0/0 never opens the node's credentials by omission. A block lying wholly inside one names the endpoint itself, and is reported so the caller drops it rather than render the one destination this exists to close.
func exceptMetadata(cidr string) ([]string, bool) {
	block, err := netip.ParsePrefix(cidr)
	if err != nil {
		return nil, false
	}
	block = block.Masked()
	var except []string
	for _, m := range gatewayMetadataCIDRs {
		if block.Addr().Is4() != m.Addr().Is4() {
			continue
		}
		if m.Bits() <= block.Bits() && m.Contains(block.Addr()) {
			return nil, true
		}
		if block.Contains(m.Addr()) {
			except = append(except, m.String())
		}
	}
	return except, false
}

// UNIT_BOUNDARY_DESCRIPTION: the two NetworkPolicies one gateway carried before ingress and egress became one object. An agent's own gateway and an owner gateway never named their ingress policy alike, so the caller gives that suffix; every gateway named its egress policy the same way.
func legacyGatewayPolicyNames(name, ingressSuffix string) [2]string {
	return [2]string{name + ingressSuffix, name + "-gateway-egress"}
}

// UNIT_BOUNDARY_DESCRIPTION: the merged policy is applied before the two it replaces are removed, and confirmed live before any of them goes, since a cached copy may be one the server has already lost: NetworkPolicy rules only ever add up, so a legacy pair left behind admits and reaches exactly what the merged one does, while removing a legacy policy before the merged one stands leaves the gateway unisolated in that direction. Each delete is sent only where the NetworkPolicy cache holds the name, so a settled reconcile sends no call at all; a reconciler built without that cache — the tests — asks live instead. A delete that fails is retried by the next reconcile, and the merged policy alone is correct meanwhile.
func (r *AgentReconciler) deleteLegacyGatewayPolicies(ctx context.Context, name, ingressSuffix string, merged *networkingv1.NetworkPolicy) {
	ns, opts := r.config.Namespace, metav1.DeleteOptions{}
	policies := r.client.NetworkingV1().NetworkPolicies(ns)
	cached := r.networkPolicyCache.view(ns)
	var present []string
	for _, legacy := range legacyGatewayPolicyNames(name, ingressSuffix) {
		if cached != nil {
			if _, ok := cached.get(legacy); !ok {
				continue
			}
		} else if _, err := policies.Get(ctx, legacy, metav1.GetOptions{}); err != nil {
			continue
		}
		present = append(present, legacy)
	}
	if len(present) == 0 {
		return
	}
	live, err := policies.Get(ctx, merged.Name, metav1.GetOptions{})
	if err != nil || live.DeletionTimestamp != nil || !equality.Semantic.DeepEqual(live.Spec, merged.Spec) {
		slog.Warn("keeping a gateway's legacy NetworkPolicies: the merged policy is not confirmed live", "networkpolicy", merged.Name, "error", err)
		return
	}
	for _, legacy := range present {
		err := policies.Delete(ctx, legacy, opts)
		if err == nil || k8serrors.IsNotFound(err) {
			r.forgotChild(ns, "NetworkPolicy", legacy)
			continue
		}
		slog.Warn("removing a gateway's legacy NetworkPolicy", "networkpolicy", legacy, "error", err)
	}
}

func (r *AgentReconciler) applyNetworkPolicy(ctx context.Context, desired *networkingv1.NetworkPolicy) error {
	cached := r.networkPolicyCache.view(desired.Namespace)
	_, err := applyResource(ctx, r.client.NetworkingV1().NetworkPolicies(desired.Namespace), desired.Name, desired, func(existing *networkingv1.NetworkPolicy) (*networkingv1.NetworkPolicy, bool, error) {
		if equality.Semantic.DeepEqual(existing.Spec, desired.Spec) && objectMetaCurrent(existing.ObjectMeta, desired.ObjectMeta) {
			return nil, false, nil
		}
		desired.ResourceVersion = existing.ResourceVersion
		return desired, true, nil
	}, cached)
	if err != nil {
		return fmt.Errorf("applying NetworkPolicy %s: %w", desired.Name, err)
	}
	return nil
}

func objectMetaCurrent(existing, desired metav1.ObjectMeta) bool {
	return maps.Equal(existing.Labels, desired.Labels) && maps.Equal(existing.Annotations, desired.Annotations) &&
		equality.Semantic.DeepEqual(existing.OwnerReferences, desired.OwnerReferences)
}
