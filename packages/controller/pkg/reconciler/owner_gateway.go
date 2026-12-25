package reconciler

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/util/retry"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

const (
	ownerGatewayPortBase     = 20000
	ownerGatewaySlots        = 512
	annOwnerGatewaySlot      = "agent-platform.ai/owner-gateway-slot"
	annOwnerGatewayOwner     = "agent-platform.ai/owner-gateway-owner"
	annOwnerRegenerated      = "agent-platform.ai/owner-gateway-regenerated"
	ownerGatewayFilesVolume  = "gateway-files"
	ownerGatewayDNSVolume    = "gateway-dns"
	ownerGatewayConfigBudget = 1 << 20
	// UNIT_BOUNDARY_DESCRIPTION: how long a refusal is trusted before the wide render is tried again, which bounds how long an owner that would now fit stays refused because of something the fingerprint does not see, such as repair state a migration pruned.
	ownerGatewayRefusalRecheck = 10 * time.Minute
	ownerGatewayRefusalMessage = "owner gateway: refused, past the 1 MiB one Secret holds; its agents move back to their own gateways"
	// UNIT_BOUNDARY_DESCRIPTION: how much of the 1 MiB a render must leave free, so a credential rotation or a repair's metadata has room without a second refusal.
	ownerGatewayHeadroom = 4096
	// UNIT_BOUNDARY_DESCRIPTION: an owner gateway that stops cuts every agent's model streams at once. Envoy exits at once on SIGTERM, so the old pod first sleeps in preStop, out of its Services' endpoints and still serving what it holds, while the surged new pod takes every new connection; a stream that ends within the sleep is not cut. The cost is only how long a roll takes, and a stream longer than that is still reset.
	ownerGatewayTerminationGrace int64 = 30
)

func (r *AgentReconciler) ownerGatewayServes() bool {
	return r.config.VM.Gateway.PerOwner
}

func (r *AgentReconciler) ownerGatewayOn(owner string) bool {
	_, refused := r.ownerGatewayRefused.Load(owner)
	return r.config.VM.Gateway.PerOwner && !refused
}

func ownerGatewayProxyPort(slot int) int    { return ownerGatewayPortBase + 2*slot }
func ownerGatewayResolverPort(slot int) int { return ownerGatewayPortBase + 2*slot + 1 }

func ownerGatewayPortRange() (first, last int) {
	return ownerGatewayPortBase, ownerGatewayResolverPort(ownerGatewaySlots - 1)
}

// UNIT_BOUNDARY_DESCRIPTION: a runner reaches its owner's gateway only on the ports machines use. With an owner gateway those are its agent port range, TCP and UDP, on the owner gateway pod alone, beside the per-agent gateways' ports while both kinds exist.
func admitOwnerGatewayEgress(np *networkingv1.NetworkPolicy, agentNS, owner string) {
	tcp, udp := corev1.ProtocolTCP, corev1.ProtocolUDP
	first, last := ownerGatewayPortRange()
	from := intstr.FromInt(first)
	end := int32(last)
	np.Spec.Egress = append(np.Spec.Egress, networkingv1.NetworkPolicyEgressRule{
		To: []networkingv1.NetworkPolicyPeer{{
			NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": agentNS}},
			PodSelector:       &metav1.LabelSelector{MatchLabels: map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: owner}},
		}},
		Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &from, EndPort: &end}, {Protocol: &udp, Port: &from, EndPort: &end}},
	})
}

// UNIT_BOUNDARY_DESCRIPTION: each vm Agent of an owner holds one slot on its owner gateway: the proxy port and the resolver port its own Service maps to. The slot is recorded on that Service, which outlives every reconcile, so a controller restart reallocates nothing, and the lowest slot no Service of the owner holds is the next one taken. A Service still selecting the owner gateway holds the slot its ports map even with no recorded one, which an older controller could leave behind. The caller holds the owner's lock, so two agents never take one slot.
func allocateOwnerGatewaySlot(name, owner string, services []corev1.Service) (int, bool) {
	held := map[int]bool{}
	for _, svc := range services {
		slot, found := heldOwnerGatewaySlot(&svc, owner)
		if !found {
			continue
		}
		if svc.Name == GatewayName(name) {
			return slot, true
		}
		held[slot] = true
	}
	for slot := range ownerGatewaySlots {
		if !held[slot] {
			return slot, true
		}
	}
	return 0, false
}

// UNIT_BOUNDARY_DESCRIPTION: the slot a Service holds: its annotation, or for a Service an older controller left selecting the owner gateway without one, the slot its proxy port maps.
func heldOwnerGatewaySlot(svc *corev1.Service, owner string) (int, bool) {
	if slot, err := strconv.Atoi(svc.Annotations[annOwnerGatewaySlot]); err == nil {
		return slot, true
	}
	if svc.Spec.Selector[envoyOwnerLabel] != owner {
		return 0, false
	}
	for _, p := range svc.Spec.Ports {
		if target := p.TargetPort.IntValue(); target >= ownerGatewayPortBase && target <= ownerGatewayResolverPort(ownerGatewaySlots-1) {
			return (target - ownerGatewayPortBase) / 2, true
		}
	}
	return 0, false
}

type ownerGatewayMember struct {
	agent     *apiv1.Agent
	secrets   []corev1.Secret
	slot      int
	clusterIP string
	served    bool
}

// UNIT_BOUNDARY_DESCRIPTION: the owner gateway pod. One replica while one of the owner's agents wants it up, none while they all sleep, and a template change surges a new pod before the old one stops, so a roll never leaves the owner's agents without a gateway. The surge holds only because the new pod turns ready on Envoy's health listener, which Envoy opens only once its first load of the agents' listener and cluster files is done. Nothing about one agent is in the template: listeners, resolver blocks, credentials and the leaf are files the running pod watches, so a grant, a rotation or an agent added or removed never restarts it. The memory request is fixed for that reason: about 23 MiB with one agent and 5 MiB more per agent (measured with two hosts each, one metered), so the request covers a typical owner and the limit stays unset like the per-agent gateway's.
func buildOwnerGatewayDeployment(owner string, cfg *config.Config, ownerRefs []metav1.OwnerReference, replicas int32) *appsv1.Deployment {
	name := ownerGatewayName(cfg.ReleaseName, owner)
	files := ownerGatewayFilesName(cfg.ReleaseName, owner)
	labels := ownerGatewayLabels(cfg.ReleaseName, owner)
	podLabels := ownerGatewayLabels(cfg.ReleaseName, owner)
	podLabels[labelExtAuthzShared] = "shared"
	envoy := envoyContainer(name, cfg, nil, nil)
	envoy.VolumeMounts = []corev1.VolumeMount{
		{Name: ownerGatewayFilesVolume, MountPath: envoyBootstrapMount, ReadOnly: true},
		{Name: envoyLeafTLSVolume, MountPath: envoyLeafTLSMount, ReadOnly: true},
	}
	envoy.Resources.Requests[corev1.ResourceMemory] = resource.MustParse("96Mi")
	envoy.Lifecycle = &corev1.Lifecycle{PreStop: &corev1.LifecycleHandler{Sleep: &corev1.SleepAction{Seconds: ownerGatewayTerminationGrace - 5}}}
	envoy.ReadinessProbe = &corev1.Probe{
		ProbeHandler:  corev1.ProbeHandler{HTTPGet: &corev1.HTTPGetAction{Path: platformGatewayHealthPath, Port: intstr.FromInt(cfg.EnvoyPort)}},
		PeriodSeconds: 1,
	}
	dns := machineDNSContainer(cfg, "")
	dns.Env = nil
	dns.Ports = nil
	dns.VolumeMounts = []corev1.VolumeMount{{Name: ownerGatewayDNSVolume, MountPath: envoyBootstrapMount, ReadOnly: true}}
	falseVal := false
	grace := ownerGatewayTerminationGrace
	revisionHistoryLimit := int32(0)
	surge, unavailable := intstr.FromInt(1), intstr.FromInt(0)
	return &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: cfg.Namespace, Labels: labels, OwnerReferences: ownerRefs},
		Spec: appsv1.DeploymentSpec{
			Replicas:             &replicas,
			RevisionHistoryLimit: &revisionHistoryLimit,
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{
				"app.kubernetes.io/component": ownerGatewayComponent,
				envoyOwnerLabel:               owner,
			}},
			Strategy: appsv1.DeploymentStrategy{
				Type:          appsv1.RollingUpdateDeploymentStrategyType,
				RollingUpdate: &appsv1.RollingUpdateDeployment{MaxSurge: &surge, MaxUnavailable: &unavailable},
			},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: podLabels},
				Spec: corev1.PodSpec{
					ServiceAccountName:            name,
					AutomountServiceAccountToken:  &falseVal,
					EnableServiceLinks:            &falseVal,
					TerminationGracePeriodSeconds: &grace,
					TopologySpreadConstraints:     gatewaySpread(),
					Containers:                    []corev1.Container{envoy, dns},
					Volumes: []corev1.Volume{
						{Name: ownerGatewayFilesVolume, VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: files}}},
						{Name: ownerGatewayDNSVolume, VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: files, Items: []corev1.KeyToPath{{Key: machineDNSCorefileKey, Path: machineDNSCorefileKey}}}}},
						{Name: envoyLeafTLSVolume, VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: name + ownerGatewayLeafSuffix}}},
					},
				},
			},
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: everything an owner gateway reads from its files, in one Secret mounted as one volume: the bootstrap, the listener, cluster and leaf-SDS files, the Lua bodies, the resolver's Corefile, and the signing credentials and upstream CAs of the connections its agents' chains name. One volume is the point: the kubelet flips a projected volume once, all its keys together, so a file that names a credential and the credential itself become visible at the same moment. Across two volumes Envoy can read the file that names a credential while the other volume still lacks it, and a credentials provider built then never reads its file again, which is the failure this shape removes.
func buildOwnerGatewaySecret(owner string, cfg *config.Config, rendered ownerGatewayConfig, corefile string, granted [][]corev1.Secret, ownerRefs []metav1.OwnerReference) *corev1.Secret {
	data := map[string][]byte{
		ownerGatewayBootstrap:  []byte(rendered.Bootstrap),
		ownerGatewayLDSKey:     []byte(rendered.LDS),
		ownerGatewayCDSKey:     []byte(rendered.CDS),
		ownerGatewayLeafSDSKey: []byte(rendered.LeafSDS),
		machineDNSCorefileKey:  []byte(corefile),
	}
	for name, body := range rendered.Lua {
		data[name] = []byte(body)
	}
	if cfg.GatewayUpstreamTrustBundle != "" {
		data[envoyUpstreamCAKey] = []byte(cfg.GatewayUpstreamTrustBundle)
	}
	byName := map[string]corev1.Secret{}
	for _, secrets := range granted {
		for _, s := range secrets {
			if s.Labels[envoyOwnerLabel] != owner || s.Labels[envoySecretTypeLabel] == envoySecretTypeAllowOnly {
				continue
			}
			byName[s.Name] = s
		}
	}
	names := slices.Sorted(maps.Keys(byName))
	h := sha256.New()
	for _, name := range names {
		for _, k := range gatewayDataKeys(byName[name]) {
			key := name + "." + k
			data[key] = byName[name].Data[k]
			fmt.Fprintf(h, "%s\n%x\n", key, sha256.Sum256(byName[name].Data[k]))
		}
	}
	return &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:            ownerGatewayFilesName(cfg.ReleaseName, owner),
			Namespace:       cfg.Namespace,
			Labels:          ownerGatewayLabels(cfg.ReleaseName, owner),
			Annotations:     map[string]string{annOwnerCredentialsHash: hex.EncodeToString(h.Sum(nil)[:8])},
			OwnerReferences: ownerRefs,
		},
		Type: corev1.SecretTypeOpaque,
		Data: data,
	}
}

func secretSize(secret *corev1.Secret) int {
	n := 0
	for k, v := range secret.Data {
		n += len(k) + len(v)
	}
	return n
}

// UNIT_BOUNDARY_DESCRIPTION: the owner gateway admits only the owner's own runner, which dials it on each machine's behalf, on the agent port range for TCP and UDP, the controller on the proxy ports for its readiness probe, and the mesh's kubelet-probe source (istio-cni rewrites a host probe to one fixed link-local address, so ztunnel can tell it from a workload's traffic) on the health port alone. The controller is in the ambient mesh, so its probe also arrives on HBONE.
func ownerGatewayIngressRules(owner string, cfg *config.Config) []networkingv1.NetworkPolicyIngressRule {
	tcp, udp := corev1.ProtocolTCP, corev1.ProtocolUDP
	first, last := ownerGatewayPortRange()
	from := intstr.FromInt(first)
	end := int32(last)
	hbone := intstr.FromInt(hbonePort)
	runner := networkingv1.NetworkPolicyPeer{PodSelector: &metav1.LabelSelector{MatchLabels: vmRunnerSelector(owner)}}
	controller := networkingv1.NetworkPolicyPeer{
		NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": cfg.ReleaseNamespace}},
		PodSelector: &metav1.LabelSelector{MatchLabels: map[string]string{
			"app.kubernetes.io/component": "controller",
			"app.kubernetes.io/instance":  cfg.APIServerInstanceLabel,
		}},
	}
	health := intstr.FromInt(cfg.EnvoyPort)
	probe := make([]networkingv1.NetworkPolicyPeer, 0, len(cfg.IstioHostProbeSNAT))
	for _, cidr := range cfg.IstioHostProbeSNAT {
		probe = append(probe, networkingv1.NetworkPolicyPeer{IPBlock: &networkingv1.IPBlock{CIDR: cidr}})
	}
	ingress := []networkingv1.NetworkPolicyIngressRule{
		{From: []networkingv1.NetworkPolicyPeer{runner}, Ports: []networkingv1.NetworkPolicyPort{
			{Protocol: &tcp, Port: &from, EndPort: &end},
			{Protocol: &udp, Port: &from, EndPort: &end},
		}},
		{From: []networkingv1.NetworkPolicyPeer{controller}, Ports: []networkingv1.NetworkPolicyPort{
			{Protocol: &tcp, Port: &from, EndPort: &end},
			{Protocol: &tcp, Port: &hbone},
		}},
	}
	// UNIT_BOUNDARY_DESCRIPTION: a rule with no peers admits every source, so no probe source means no rule.
	if len(probe) > 0 {
		ingress = append(ingress, networkingv1.NetworkPolicyIngressRule{From: probe, Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &health}}})
	}
	return ingress
}

func buildOwnerGatewayPolicy(owner string, cfg *config.Config, ownerRefs []metav1.OwnerReference) *networkingv1.NetworkPolicy {
	np := BuildGatewayNetworkPolicy(ownerGatewayName(cfg.ReleaseName, owner), owner, cfg, metav1.OwnerReference{})
	np.Labels = ownerGatewayLabels(cfg.ReleaseName, owner)
	np.OwnerReferences = ownerRefs
	np.Spec.PodSelector = metav1.LabelSelector{MatchLabels: map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: owner}}
	np.Spec.Ingress = ownerGatewayIngressRules(owner, cfg)
	return np
}

// UNIT_BOUNDARY_DESCRIPTION: a gateway Service holds its slot for as long as it exists, whether its agent is live, has moved back to its own gateway, or is already gone while its machine still runs and dials it.
func (r *AgentReconciler) ownerGatewayServices(ctx context.Context, owner string, agents []string) ([]corev1.Service, error) {
	list, err := r.client.CoreV1().Services(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelRole + "=" + RoleGateway})
	if err != nil {
		return nil, fmt.Errorf("listing gateway Services: %w", err)
	}
	var out []corev1.Service
	for _, svc := range list.Items {
		if slices.Contains(agents, svc.Labels[LabelAgent]) || svc.Spec.Selector[envoyOwnerLabel] == owner || svc.Annotations[annOwnerGatewayOwner] == owner {
			out = append(out, svc)
		}
	}
	return out, nil
}

// UNIT_BOUNDARY_DESCRIPTION: one render of an owner gateway: the Secret it writes and the agents its leaf certificate names. `revisions` is what each agent's health path will answer, which the probe compares against.
type ownerRender struct {
	files      *corev1.Secret
	leafAgents []ownerLeafAgent
	revisions  map[string]string
}

// UNIT_BOUNDARY_DESCRIPTION: a refusal and what it was decided on: the fingerprint of the inputs that decide the wide render's size, and when it was decided, so the decision is revisited even if nothing the fingerprint sees moves.
type ownerGatewayRefusal struct {
	fingerprint string
	decided     time.Time
}

// UNIT_BOUNDARY_DESCRIPTION: what decides whether an owner's wide render fits one Secret, in a fixed encoding so the same facts always hash alike: the members and each one's slot and Service address, its granted credentials by name, labels, annotations and the length of each value, its promoted hosts, its address requirement and its web search control, with the template revision and the budget. A credential enters by the length of its values, not its version: a connection whose token the api-server refreshes every minute rewrites its Secret every minute at the same size, and a version in the fingerprint ended the refusal on each write, so the owner was rendered wide and refused again once a minute. A value that changes length still moves it; anything else that changes the render's size without changing these is either the templates themselves, which moves the revision, or state the refusal's expiry covers, and a refusal held too long only keeps the owner's agents on their own gateways.
func ownerGatewayFingerprint(members map[string]ownerGatewayMember, names []string, budget int) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\n%d\n", ownerGatewayTemplateRev, budget)
	for _, name := range names {
		m := members[name]
		fmt.Fprintf(h, "%q %d %q %d %q %t %t\n", name, m.slot, m.clusterIP, len(m.secrets), m.agent.Spec.L7Hosts, m.agent.Spec.RequireConnectionAddress, m.agent.Spec.WebSearchControl)
		for _, secret := range m.secrets {
			lengths := make(map[string]int, len(secret.Data))
			for key, value := range secret.Data {
				lengths[key] = len(value)
			}
			fmt.Fprintf(h, "%q %q %q %v\n", secret.Name, secret.Labels, secret.Annotations, lengths)
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

// UNIT_BOUNDARY_DESCRIPTION: renders and applies the owner gateway for every vm Agent of the owner, from an agent's reconcile while it holds the owner's lock. Every agent gets its slot first, recorded on its own gateway Service, so the listeners render on their final ports. The Secret holding the files and the credentials must fit in 1 MiB, the limit of one object, and it is one object so that a file and the credential it names reach the pod together; a larger owner is refused, until an xDS server in the controller replaces the files. A refused owner, or one whose flag is off, renders only the agents still on it, so their grants stay current while each moves back to its own gateway, and the owner gateway goes once none is left on it.
func (r *AgentReconciler) ensureOwnerGateway(ctx context.Context, owner string) (map[string]ownerGatewayMember, error) {
	refs := r.runnerOwnerRef(ctx)
	owned, err := r.ownerAgents(ctx, owner, true)
	if err != nil {
		return nil, err
	}
	ownerSecrets, err := listOwnerCredentialSecrets(ctx, r.client, r.config.Namespace, owner)
	if err != nil {
		return nil, err
	}
	var vmAgents []*apiv1.Agent
	var vmNames []string
	for _, agent := range owned {
		if agent.DeletionTimestamp != nil {
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent never joins its owner's gateway. Its gateway decrypts every host with certificates the agent's own requests make it fetch, and that state must stay beside one agent: on a shared gateway one agent's names would cost every agent of the owner.
		if agentRestricted(agent) {
			continue
		}
		vmAgents = append(vmAgents, agent)
		vmNames = append(vmNames, agent.Name)
	}
	services, err := r.ownerGatewayServices(ctx, owner, vmNames)
	if err != nil {
		return nil, err
	}
	byName := map[string]corev1.Service{}
	for _, svc := range services {
		byName[svc.Name] = svc
	}
	members := map[string]ownerGatewayMember{}
	var names, onIt []string
	for _, agent := range vmAgents {
		svc, ok := byName[GatewayName(agent.Name)]
		if !ok || svc.Spec.ClusterIP == "" || svc.Spec.ClusterIP == corev1.ClusterIPNone {
			continue
		}
		served := svc.Annotations[annOwnerGatewayServed] == "true"
		if !served && !r.config.VM.Gateway.PerOwner {
			continue
		}
		slot, ok := allocateOwnerGatewaySlot(agent.Name, owner, services)
		if !ok {
			return nil, fmt.Errorf("the owner gateway has no free slot for agent %s (%d slots)", agent.Name, ownerGatewaySlots)
		}
		if svc.Annotations[annOwnerGatewaySlot] != strconv.Itoa(slot) || svc.Annotations[annOwnerGatewayOwner] != owner {
			if err := r.recordOwnerGatewaySlot(ctx, svc.Name, owner, slot, true); err != nil {
				return nil, err
			}
			svc.Annotations = map[string]string{annOwnerGatewaySlot: strconv.Itoa(slot), annOwnerGatewayOwner: owner}
			services = append(services, svc)
		}
		secrets := filterByGrants(agent.Name, ownerSecrets, agent.Spec.GrantedSecretIDs, agent.Spec.GrantedConnectionIDs, agent.Spec.DerivedCredentials)
		members[agent.Name] = ownerGatewayMember{agent: agent, secrets: secrets, slot: slot, clusterIP: svc.Spec.ClusterIP, served: served}
		names = append(names, agent.Name)
		if served {
			onIt = append(onIt, agent.Name)
		}
	}
	slices.Sort(names)
	slices.Sort(onIt)
	r.seedOwnerGatewayOffers(ctx, owner)
	if !r.ownerGatewaySeeded(owner) {
		return nil, fmt.Errorf("the owner gateway's last files could not be read, so which credential files its pod already has is unknown")
	}
	// UNIT_BOUNDARY_DESCRIPTION: at zero no pod is left to answer a repair, so the debt is settled before anything is read as owing it: a pod that starts reads every file it mounts, and the agents go back for no probe.
	atZero, err := r.ownerGatewayAtZero(ctx, owner)
	if err != nil {
		return nil, err
	}
	if atZero {
		r.settleOwnerGatewayRepairs(owner, names)
	}
	held := make(map[string][]string, len(names))
	for _, name := range names {
		held[name] = memberCredentialKeys(members[name], owner)
	}
	render := func(names []string, plan *ownerGatewayRepairPlan) (ownerRender, error) {
		var out ownerRender
		var agents []ownerGatewayAgent
		var blocks []ownerResolverBlock
		var granted [][]corev1.Secret
		for _, name := range names {
			m := members[name]
			chains := chainsFromSecrets(m.secrets, m.agent.Spec.L7Hosts)
			gatewayChoicesOf(m.agent).applyTo(chains)
			agents = append(agents, ownerGatewayAgent{Name: name, ProxyPort: ownerGatewayProxyPort(m.slot), Chains: chains})
			blocks = append(blocks, ownerResolverBlock{Port: ownerGatewayResolverPort(m.slot), ClusterIP: m.clusterIP, ClusterService: r.config.APIServerHost()})
			granted = append(granted, m.secrets)
			out.leafAgents = append(out.leafAgents, ownerLeafAgent{Secrets: m.secrets, L7Hosts: m.agent.Spec.L7Hosts})
		}
		rendered, err := renderOwnerGateway(agents, r.config, plan)
		if err != nil {
			return out, err
		}
		out.files = buildOwnerGatewaySecret(owner, r.config, rendered, ownerResolverCorefile(blocks), granted, refs)
		out.revisions = rendered.Revisions
		return out, nil
	}
	budget := cmp.Or(r.ownerGatewayBudget, ownerGatewayConfigBudget) - ownerGatewayHeadroom
	// UNIT_BOUNDARY_DESCRIPTION: a refusal is remembered against what decides the wide render's size, so an owner that stays too large renders the membership it serves and nothing else: the wide render costs its whole configuration. A fingerprint that moved (an agent added or removed, a grant, a credential of another length, a promoted host, a moved Service address) renders wide again. The entry also expires, so an input the fingerprint misses, such as repair state a migration pruned, is re-checked at most once per re-check interval instead of never. In memory only, so a restart decides once more.
	fingerprint := ownerGatewayFingerprint(members, names, budget)
	stillRefused := false
	if held, ok := r.ownerGatewayRefused.Load(owner); ok && r.config.VM.Gateway.PerOwner {
		refusal, _ := held.(ownerGatewayRefusal)
		stillRefused = refusal.fingerprint == fingerprint && r.clockNow().Sub(refusal.decided) < ownerGatewayRefusalRecheck
	}
	// UNIT_BOUNDARY_DESCRIPTION: the answer a repair waits on is taken here, before the render that would act on it, and only from the pod that is serving now: a rollout leaves a second pod that may have mounted before the arrival and would receive the arrival and its repair in one flip, so a repair waits until exactly one pod is left and that pod answers the revision that encodes the arrival. The receipts are this plan's own input; nothing a previous readiness probe saw is consulted, so a probe that could not be made leaves the debt owed.
	// UNIT_BOUNDARY_DESCRIPTION: only the agents the kept render serves are asked: a refused owner renders none of the others, so an agent off its owner gateway has no listener there to answer, and asking for one requeued that agent every recheck for as long as its old debt lasted.
	kept := names
	if stillRefused {
		kept = onIt
	}
	receipts := map[string]string{}
	owing := r.ownerGatewayOwesRepair(owner, held, kept)
	if len(owing) > 0 {
		receipts = r.probeOwnerGatewayForRepair(ctx, owner, members, owing)
	}
	// UNIT_BOUNDARY_DESCRIPTION: the plan is built from the membership the owner keeps, never from a wider render it may refuse, so a discarded render cannot record a credential as published. Its requeues are made only for the plan that is kept, below: a refused wide render's plan named every member of the owner, and requeuing them reconciled every agent of a refused owner each time it was refused again.
	planFor := func(names []string) *ownerGatewayRepairPlan {
		plan := r.ownerGatewayRepairPlan(owner, memberKeys(held, names), receipts, r.clockNow())
		if atZero {
			plan.settle()
		}
		return plan
	}
	var plan *ownerGatewayRepairPlan
	var current ownerRender
	if stillRefused {
		plan = planFor(onIt)
		if current, err = render(onIt, plan); err != nil {
			return nil, err
		}
	} else {
		r.ownerGatewayWideRenders.Add(1)
		plan = planFor(names)
		if current, err = render(names, plan); err != nil {
			return nil, err
		}
		if r.config.VM.Gateway.PerOwner {
			if size := secretSize(current.files); size > budget {
				r.ownerGatewayRefused.Store(owner, ownerGatewayRefusal{fingerprint: fingerprint, decided: r.clockNow()})
				slog.Warn(ownerGatewayRefusalMessage, "owner", owner, "agents", len(names), "KiB", size>>10)
				kept = onIt
				plan = planFor(onIt)
				if current, err = render(onIt, plan); err != nil {
					return nil, err
				}
			} else {
				r.ownerGatewayRefused.Delete(owner)
			}
		}
	}
	for name, after := range plan.due {
		if r.requeue != nil {
			r.requeue(name, max(after, 50*time.Millisecond))
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a debt the probe could not settle is asked again on the recheck, once the kept membership is final: a wide render this pass refused probed agents it then discarded.
	for _, name := range owing {
		if receipts[name] == "" && slices.Contains(kept, name) && r.requeue != nil {
			r.requeue(name, ownerListenerRecheck)
		}
	}
	if len(onIt) == 0 && !r.ownerGatewayOn(owner) {
		// UNIT_BOUNDARY_DESCRIPTION: a refused owner with no agent on its owner gateway comes here on every reconcile of every one of its agents, so the eight deletes stop once two passes a quiet period apart have found nothing, until this owner's gateway is applied again below or an agent of the owner is deleted.
		if !gatewayDeletesSettled(&r.ownerGatewayGone, owner, r.clockNow()) {
			found, complete := r.deleteOwnerGateway(ctx, owner)
			recordGatewayDeletes(&r.ownerGatewayGone, owner, found, complete, r.clockNow())
			if !complete && len(vmNames) > 0 && r.requeue != nil {
				r.requeue(vmNames[0], gatewayPodGoneRecheck)
			}
		}
		return nil, nil
	}
	r.ownerGatewayGone.Delete(owner)
	if size := secretSize(current.files); size > budget {
		return nil, fmt.Errorf("the owner gateway's configuration for the %d agents still on it is %d KiB, past the 1 MiB one Secret holds; they keep its last configuration until each moves back", len(onIt), size>>10)
	}
	files, leafAgents := current.files, current.leafAgents
	files.Annotations[annOwnerRegenerated] = plan.regenerated()
	// UNIT_BOUNDARY_DESCRIPTION: an owner whose files are rendered here is not an orphan, so its grace ends here: an absence that left a key behind would otherwise time this owner's next absence from it.
	r.orphans.clear(orphanOwnerFilesPrefix + owner)
	filesRefs, err := r.ownerGatewayFilesRefs(ctx, owner, refs)
	if err != nil {
		return nil, err
	}
	files.OwnerReferences = filesRefs
	name := ownerGatewayName(r.config.ReleaseName, owner)
	err = concurrently(
		func() error {
			// UNIT_BOUNDARY_DESCRIPTION: the legacy Secret is mirrored whatever the new one's write did, since a refused create (a Secret-count quota) must not leave the pod that still mounts the legacy Secret on credentials a rotation or a revocation has replaced.
			applyErr := r.applyOwnerGatewayFiles(ctx, files)
			mirrorErr := r.mirrorLegacyOwnerFiles(ctx, owner, files)
			if applyErr != nil {
				return errors.Join(applyErr, mirrorErr)
			}
			// UNIT_BOUNDARY_DESCRIPTION: what was applied is the new truth, adopted before anything else can fail: the Secret is the file the pod reads, so a later ServiceAccount or cleanup failure must not make this publication unrecorded. The revision goes in first, because the answer a repair is gated on is only ever recorded against the revision the owner has published.
			for agentName, rev := range current.revisions {
				r.ownerGatewayRevisions.Store(agentName, rev)
				r.ownerGatewayEpochs.Store(agentName, plan.arrivedOf(agentName))
			}
			plan.adopt(r.ownerGatewayOffersFor(owner))
			if atZero {
				r.settleOwnerGatewayOffers(owner, current.revisions, names)
			}
			r.refreshOwnerGatewayCredentials(ctx, owner, files.Annotations[annOwnerCredentialsHash], kept, r.clockNow())
			return mirrorErr
		},
		func() error {
			return r.applyCertificate(ctx, buildOwnerLeafCertificate(owner, r.config, leafAgents, refs))
		},
		func() error { return r.ensureOwnerGatewayServiceAccount(ctx, owner, refs) },
		func() error {
			policy := buildOwnerGatewayPolicy(owner, r.config, refs)
			if err := r.applyNetworkPolicy(ctx, policy); err != nil {
				return err
			}
			r.deleteLegacyGatewayPolicies(ctx, name, "-ingress", policy)
			return nil
		},
	)
	if err != nil {
		return nil, fmt.Errorf("applying the owner gateway's objects: %w", err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: the replica count is decided last, after this pass's refusal decision, so an owner whose refusal clears here counts the awake agent that was waiting to move onto it in the same pass, not the next one.
	wanted, err := r.ownerGatewayWanted(ctx, owner, vmAgents, services, "")
	if err != nil {
		return nil, err
	}
	applied, err := r.applyOwnerGatewayDeployment(ctx, buildOwnerGatewayDeployment(owner, r.config, refs, wanted))
	if err != nil {
		return nil, fmt.Errorf("applying the owner gateway %s: %w", name, err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: the pass that creates the Deployment writes the files before it exists, which leaves them with the runner ServiceAccount's reference until the next pass; the Deployment applied here hands them the reference that collects them, in this same pass, except while it is terminating, when the references the Secret already has are what keeps it collectable. The write names the files Secret alone, so the legacy mirror keeps the references it had.
	if applied != nil && applied.UID != "" && applied.DeletionTimestamp == nil {
		if depRefs := deploymentOwnerRefs(applied); !equality.Semantic.DeepEqual(files.OwnerReferences, depRefs) {
			files.OwnerReferences = depRefs
			if err := r.applyOwnerGatewayFiles(ctx, files); err != nil {
				return nil, fmt.Errorf("giving the owner gateway's files their Deployment: %w", err)
			}
		}
	}
	r.retireLegacyOwnerFiles(ctx, owner)
	return members, nil
}

// UNIT_BOUNDARY_DESCRIPTION: the files Secret goes with the owner gateway's Deployment, so a controller from before the rename that deletes the Deployment and the legacy Secret cannot leave the files and their copied credentials behind. Until the Deployment exists the Secret keeps the runner ServiceAccount's reference, so it is never ownerless; the Deployment is itself owned by that ServiceAccount, so an uninstall still collects the files through it. No blockOwnerDeletion: the controller may not set it on a Deployment. Only a read that finds no Deployment falls back: any other failure returns before the write, so a Secret the Deployment already owns keeps that reference. While the Deployment is terminating the references the Secret already has stay too: the owner it names is being collected, and swapping it for the ServiceAccount would take the Deployment's reference away before the garbage collector finds the Secret.
// UNIT_BOUNDARY_DESCRIPTION: the reference the files Secret carries to the Deployment that owns it.
func deploymentOwnerRefs(dep *appsv1.Deployment) []metav1.OwnerReference {
	return []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "Deployment", Name: dep.Name, UID: dep.UID, Controller: new(true)}}
}

func (r *AgentReconciler) ownerGatewayFilesRefs(ctx context.Context, owner string, runnerRefs []metav1.OwnerReference) ([]metav1.OwnerReference, error) {
	dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName(r.config.ReleaseName, owner), metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return runnerRefs, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading the owner gateway's Deployment to own its files: %w", err)
	}
	if dep.DeletionTimestamp != nil {
		files, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, ownerGatewayFilesName(r.config.ReleaseName, owner), metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			return runnerRefs, nil
		}
		if err != nil {
			return nil, fmt.Errorf("reading the owner gateway's files to keep their owner: %w", err)
		}
		return files.OwnerReferences, nil
	}
	if dep.UID == "" {
		return runnerRefs, nil
	}
	return deploymentOwnerRefs(dep), nil
}

// UNIT_BOUNDARY_DESCRIPTION: a pod rolled out before the files moved to their own name still mounts the legacy Secret and reads its credentials from it, so while that Secret exists it is rewritten with the same bytes as the new one, and a revoked grant reaches the old pod even when its roll waits for a place in the roll budget. It is never created: a gateway that has no legacy Secret has no pod that needs one. Only a Secret that carries the owner gateway's labels is written, so an operator's Secret that happens to hold the legacy name never receives the owner's credentials. Once one read finds it absent, no later pass of this controller's run reads again.
func (r *AgentReconciler) mirrorLegacyOwnerFiles(ctx context.Context, owner string, files *corev1.Secret) error {
	if _, gone := r.ownerLegacyFilesGone.Load(owner); gone {
		return nil
	}
	legacy := files.DeepCopy()
	legacy.Name = ownerGatewayName(r.config.ReleaseName, owner)
	existing, err := r.client.CoreV1().Secrets(legacy.Namespace).Get(ctx, legacy.Name, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		r.ownerLegacyFilesGone.Store(owner, true)
		return nil
	}
	if err != nil {
		return fmt.Errorf("reading the owner gateway's legacy files: %w", err)
	}
	if !equality.Semantic.DeepDerivative(ownerGatewayLabels(r.config.ReleaseName, owner), existing.Labels) {
		return nil
	}
	legacy.OwnerReferences = existing.OwnerReferences
	return r.applyOwnerGatewayFiles(ctx, legacy)
}

// UNIT_BOUNDARY_DESCRIPTION: deletes the legacy files Secret once nothing can mount it: the Deployment's template names the new Secret, it has rolled out, and no pod of the owner without the shared ext-authz label is left, a terminating one included, since it still reads its files until it exits. Only the Secret the old builder labelled is deleted, and only at the UID and resource version it was read at, so an operator's Secret under the same name survives. Any read that fails leaves the Secret where it is for the next pass, which the rollout sweep makes whether or not an agent reconciles.
func (r *AgentReconciler) retireLegacyOwnerFiles(ctx context.Context, owner string) {
	if _, gone := r.ownerLegacyFilesGone.Load(owner); gone {
		return
	}
	ns, name := r.config.Namespace, ownerGatewayName(r.config.ReleaseName, owner)
	dep, err := r.client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		slog.Warn("owner gateway: reading its Deployment before retiring the legacy files failed", "owner", owner, "error", err)
		return
	}
	if !runnerPodRolledOut(dep) || slices.ContainsFunc(dep.Spec.Template.Spec.Volumes, func(v corev1.Volume) bool { return v.Secret != nil && v.Secret.SecretName == name }) {
		return
	}
	pods, err := r.client.CoreV1().Pods(ns).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + envoyOwnerLabel + "=" + owner})
	if err != nil {
		slog.Warn("owner gateway: listing its pods before retiring the legacy files failed", "owner", owner, "error", err)
		return
	}
	if slices.ContainsFunc(pods.Items, func(p corev1.Pod) bool { return p.Labels[labelExtAuthzShared] == "" }) {
		return
	}
	legacy, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		r.ownerLegacyFilesGone.Store(owner, true)
		return
	}
	if err != nil {
		slog.Warn("owner gateway: reading the legacy files before retiring them failed", "owner", owner, "error", err)
		return
	}
	if !equality.Semantic.DeepDerivative(ownerGatewayLabels(r.config.ReleaseName, owner), legacy.Labels) {
		return
	}
	preconditions := metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &legacy.UID, ResourceVersion: &legacy.ResourceVersion}}
	r.forgetSecretKey(name)
	if err := r.client.CoreV1().Secrets(ns).Delete(ctx, name, preconditions); err != nil {
		if !k8serrors.IsNotFound(err) && !k8serrors.IsConflict(err) {
			slog.Warn("owner gateway: deleting the legacy files failed", "owner", owner, "error", err)
		}
		return
	}
	r.ownerLegacyFilesGone.Store(owner, true)
}

// UNIT_BOUNDARY_DESCRIPTION: the owner gateway's credential Secret reaches its pods' mounted files the same way an agent's own gateway's does, so each of its pods is synced twice per content hash of that Secret, as an agent's own gateway pod is per revision. The second sync is due a few seconds after the first, so one of the agents it renders comes back for it, since its reconcile renders the owner gateway again. A failure only logs: the periodic sync still delivers the value.
func (r *AgentReconciler) refreshOwnerGatewayCredentials(ctx context.Context, owner, hash string, members []string, now time.Time) {
	pods, err := r.client.CoreV1().Pods(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + envoyOwnerLabel + "=" + owner})
	if err != nil {
		slog.Warn("owner gateway: listing its pods to refresh credentials failed; the periodic refresh still applies", "owner", owner, "error", err)
		return
	}
	var recheck time.Duration
	for i := range pods.Items {
		if pods.Items[i].DeletionTimestamp != nil {
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: an owner gateway pod often starts in the same second an agent joins it, so the Secret it mounted can predate the files that agent's listener needs: a pod with no revision yet is synced like a changed one, and only once it is ready, since a sync asked for while its containers are still being created was lost and the listener waited for the kubelet's periodic sync.
		fresh := pods.Items[i].Annotations[annGatewayCredentialsRev] == ""
		if fresh && !isPodReady(pods.Items[i]) {
			recheck = max(recheck, ownerGatewayPodStartRecheck)
			continue
		}
		wait, err := r.nudgeCredentialSync(ctx, &pods.Items[i], hash, now, false)
		if err != nil {
			slog.Warn("owner gateway: asking the kubelet to refresh credentials failed; the periodic refresh still applies", "owner", owner, "pod", pods.Items[i].Name, "error", err)
		}
		recheck = max(recheck, wait)
	}
	if recheck > 0 && len(members) > 0 && r.requeue != nil {
		r.requeue(members[0], recheck)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the owner a Service belongs to is always written, so the Service stays in the owner's allocation set after its agent is gone; the slot is written only when it can be recovered.
func (r *AgentReconciler) recordOwnerGatewaySlot(ctx context.Context, svcName, owner string, slot int, holds bool) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		svc, err := r.client.CoreV1().Services(r.config.Namespace).Get(ctx, svcName, metav1.GetOptions{})
		if err != nil {
			return err
		}
		if holds {
			metav1.SetMetaDataAnnotation(&svc.ObjectMeta, annOwnerGatewaySlot, strconv.Itoa(slot))
		}
		metav1.SetMetaDataAnnotation(&svc.ObjectMeta, annOwnerGatewayOwner, owner)
		_, err = r.client.CoreV1().Services(r.config.Namespace).Update(ctx, svc, metav1.UpdateOptions{})
		return err
	})
}

func (r *AgentReconciler) ensureOwnerGatewayServiceAccount(ctx context.Context, owner string, refs []metav1.OwnerReference) error {
	desired := &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{
			Name:            ownerGatewayName(r.config.ReleaseName, owner),
			Namespace:       r.config.Namespace,
			Labels:          ownerGatewayLabels(r.config.ReleaseName, owner),
			OwnerReferences: refs,
		},
		AutomountServiceAccountToken: new(false),
	}
	_, err := applyResource(ctx, r.client.CoreV1().ServiceAccounts(desired.Namespace), desired.Name, desired, nil, nil)
	return err
}

// UNIT_BOUNDARY_DESCRIPTION: the replicas a Deployment asks for, with Kubernetes' own default of one for an unset count.
func ownerGatewayReplicas(dep *appsv1.Deployment) int32 {
	if dep.Spec.Replicas == nil {
		return 1
	}
	return *dep.Spec.Replicas
}

// UNIT_BOUNDARY_DESCRIPTION: a template change of an owner gateway (its Envoy or resolver image, the install's trust settings) restarts egress for every running agent of the owner, and one controller release would restart every owner at the same moment. The surge keeps the old pod serving until the new one is ready, so each roll costs the owner its open connections only; and a changed template waits for a place in the same roll budget runner rolls use — the roll's width (`rollout.maxConcurrent`, or `rollout.maxConcurrentPercent` of the install's gateways) mid-roll at once — under the same lock. A gateway is mid-roll from its update until its Deployment has rolled out. Listener, resolver, credential and leaf changes never touch the template, so they never roll. A Deployment never deadlocks on a pod stuck on a superseded template the way a StatefulSet does, so it needs no forced eviction: the old pod keeps serving and the stuck new one is replaced by the next template change. A replica change is no roll, so it is written whatever the budget says, beside the old template when the budget makes the template wait: a wake must not wait for another owner's roll. A template change at zero replicas, or one that scales the gateway to zero, restarts nothing and is written at once, so an idle owner catches up without taking a place.
func (r *AgentReconciler) applyOwnerGatewayDeployment(ctx context.Context, desired *appsv1.Deployment) (*appsv1.Deployment, error) {
	cli := r.client.AppsV1().Deployments(desired.Namespace)
	var applied *appsv1.Deployment
	err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		hash := templateHash(desired.Spec.Template, desired.Spec.Strategy)
		existing, err := cli.Get(ctx, desired.Name, metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			metav1.SetMetaDataAnnotation(&desired.ObjectMeta, annStatefulSetTemplate, hash)
			created, err := cli.Create(ctx, desired, metav1.CreateOptions{})
			if err == nil {
				applied = created
				slog.Info("owner gateway: created", "deployment", desired.Name)
			}
			return err
		}
		if err != nil {
			return err
		}
		applied = existing
		if existing.Annotations[annStatefulSetTemplate] == hash {
			adopted := adoptRevisionHistoryLimit(existing, desired.Spec.RevisionHistoryLimit)
			moved := ownerGatewayReplicas(existing) != ownerGatewayReplicas(desired)
			if moved {
				existing.Spec.Replicas = desired.Spec.Replicas
				// UNIT_BOUNDARY_DESCRIPTION: a gateway that goes to sleep has no roll left to finish, so the mark of one would hold a place in the budget until it woke.
				if ownerGatewayReplicas(desired) == 0 {
					delete(existing.Annotations, annRunnerRolledAt)
				}
			}
			settled := existing.Annotations[annRunnerRolledAt] != "" && runnerPodRolledOut(existing)
			if settled {
				delete(existing.Annotations, annRunnerRolledAt)
			}
			if !settled && !adopted && !moved {
				return nil
			}
			_, err = cli.Update(ctx, existing, metav1.UpdateOptions{})
			return err
		}
		// UNIT_BOUNDARY_DESCRIPTION: nothing is serving at zero replicas and nothing will serve at zero, so a template change there waits for no place and marks no roll.
		if ownerGatewayReplicas(existing) == 0 || ownerGatewayReplicas(desired) == 0 {
			existing.Spec.Template = desired.Spec.Template
			existing.Spec.Strategy = desired.Spec.Strategy
			existing.Spec.Replicas = desired.Spec.Replicas
			existing.Spec.RevisionHistoryLimit = desired.Spec.RevisionHistoryLimit
			delete(existing.Annotations, annRunnerRolledAt)
			metav1.SetMetaDataAnnotation(&existing.ObjectMeta, annStatefulSetTemplate, hash)
			_, err = cli.Update(ctx, existing, metav1.UpdateOptions{})
			return err
		}
		r.runnerRollMu.Lock()
		defer r.runnerRollMu.Unlock()
		rolling, total, err := r.ownerGatewaysMidRoll(ctx)
		if err != nil {
			return err
		}
		limit := runnerRollWidth(r.config.VM.Runner, total)
		// UNIT_BOUNDARY_DESCRIPTION: a gateway already mid-roll takes a corrective template change in the place it holds: a share of a shrunken fleet can be smaller than the number of gateways on it, and counting those would leave each of them stuck behind the others.
		midRoll := slices.Contains(rolling, existing.Name)
		if others := slices.DeleteFunc(rolling, func(n string) bool { return n == existing.Name }); !midRoll && len(others) >= limit {
			// UNIT_BOUNDARY_DESCRIPTION: a wake scales the gateway up even while the template waits for its place: the old template serves it, and a replica count is no roll.
			if ownerGatewayReplicas(existing) != ownerGatewayReplicas(desired) {
				existing.Spec.Replicas = desired.Spec.Replicas
				_, err = cli.Update(ctx, existing, metav1.UpdateOptions{})
				return err
			}
			slog.Info("owner gateway: the template changed, waiting for other owner gateways to finish rolling", "deployment", existing.Name, "rolling", others)
			return nil
		}
		metav1.SetMetaDataAnnotation(&existing.ObjectMeta, annRunnerRolledAt, time.Now().UTC().Format(time.RFC3339))
		existing.Spec.Template = desired.Spec.Template
		existing.Spec.Strategy = desired.Spec.Strategy
		existing.Spec.Replicas = desired.Spec.Replicas
		existing.Spec.RevisionHistoryLimit = desired.Spec.RevisionHistoryLimit
		metav1.SetMetaDataAnnotation(&existing.ObjectMeta, annStatefulSetTemplate, hash)
		_, err = cli.Update(ctx, existing, metav1.UpdateOptions{})
		return err
	})
	return applied, err
}

// UNIT_BOUNDARY_DESCRIPTION: how many owner gateways a roll counts: every one that carries replicas, so a gateway asleep at zero holds no place a waking one would have to wait for. A gateway at zero is never mid-roll either: a mark it was left with by a roll its own sleep cut short would hold a place until it woke, and nothing is left there to roll out.
func (r *AgentReconciler) ownerGatewaysMidRoll(ctx context.Context) (rolling []string, total int, err error) {
	list, err := r.client.AppsV1().Deployments(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent})
	if err != nil {
		return nil, 0, err
	}
	for _, dep := range list.Items {
		if ownerGatewayReplicas(&dep) == 0 {
			continue
		}
		if dep.Annotations[annRunnerRolledAt] != "" && !runnerPodRolledOut(&dep) {
			rolling = append(rolling, dep.Name)
		}
		total++
	}
	return rolling, total, nil
}

// UNIT_BOUNDARY_DESCRIPTION: how many replicas the owner gateway asks for: one while one of the owner's agents wants it up, and none while they all sleep. A served agent counts when its Service records it up, whether or not the owner's gateway is on for it, because it still reaches that pod until it moves back to a gateway of its own. An agent not served yet counts while the owner's gateway is on for it and it should run by its own annotations — a new agent's first start, which would otherwise sit on a gateway pod of its own for a pass — or its own gateway is desired up, which keeps the pod a turn running past its idle timeout migrates onto. A parked agent is the exception: its activity is fresh because the parked tick keeps asking, and its own gateway is down, so it counts nothing. So is the agent this pass is taking down (`resting`), whose Ready reason is only published at the end of it: it counts through its served record alone, since a park or a stop records it down after this recompute.
func (r *AgentReconciler) ownerGatewayWanted(ctx context.Context, owner string, agents []*apiv1.Agent, services []corev1.Service, resting string) (int32, error) {
	byName := map[string]corev1.Service{}
	for _, svc := range services {
		// UNIT_BOUNDARY_DESCRIPTION: the render appends a copy of a Service it just recorded a slot on, and that copy carries those two annotations alone; the first copy is the one read from the cluster, so it is what says whether the agent is served and recorded up.
		if _, seen := byName[svc.Name]; !seen {
			byName[svc.Name] = svc
		}
	}
	for _, agent := range agents {
		svc, ok := byName[GatewayName(agent.Name)]
		if !ok || svc.Spec.ClusterIP == "" || svc.Spec.ClusterIP == corev1.ClusterIPNone {
			continue
		}
		if svc.Annotations[annOwnerGatewayServed] == "true" {
			if svc.Annotations[annDesiredUp] == "true" {
				return 1, nil
			}
			continue
		}
		if !r.ownerGatewayOn(owner) || agent.Name == resting {
			continue
		}
		if shouldRun(agent.Annotations, effectiveIdleTimeout(agent.Spec.HibernationTimeout, r.config.AgentBase), r.clockNow()) && !parkedReadyReason(readReason(agent.Status.Conditions, apiv1.ConditionReady)) {
			return 1, nil
		}
		up, err := r.gatewayDesiredUp(ctx, agent.Name)
		if err != nil {
			return 0, err
		}
		if up {
			return 1, nil
		}
	}
	return 0, nil
}

// UNIT_BOUNDARY_DESCRIPTION: writes the replicas a Deployment asks for and nothing else, so a scale-down after a park or a stop costs one read and one write: the files the pod serves were written by the reconcile that decided the agent runs. A Deployment that is not there yet is left to the render that creates it, replicas and all.
func (r *AgentReconciler) scaleOwnerGateway(ctx context.Context, owner string, replicas int32) error {
	cli := r.client.AppsV1().Deployments(r.config.Namespace)
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		dep, err := cli.Get(ctx, ownerGatewayName(r.config.ReleaseName, owner), metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if ownerGatewayReplicas(dep) == replicas {
			return nil
		}
		dep.Spec.Replicas = &replicas
		// UNIT_BOUNDARY_DESCRIPTION: a gateway nothing will serve has no roll to finish, so the mark of one would only hold a place in the roll budget.
		if replicas == 0 {
			delete(dep.Annotations, annRunnerRolledAt)
		}
		_, err = cli.Update(ctx, dep, metav1.UpdateOptions{})
		return err
	})
}

// UNIT_BOUNDARY_DESCRIPTION: a served agent's wake scales its owner gateway up before the runner call, since the pod's start is most of a warm wake: the record goes first, so the render that follows the start reads the agent as up, and the replicas after it. Both are written under the owner's lock, the only place replicas are written. It answers false and writes nothing for an Agent a reclaim holds down, which a pass that read the Agent earlier must not record up.
func (r *AgentReconciler) wakeOwnerGateway(ctx context.Context, owner string, agent *apiv1.Agent) (bool, error) {
	lock := r.ownerLock(owner)
	lock.Lock()
	defer lock.Unlock()
	live, err := r.liveAgent(ctx, agent)
	if err != nil {
		return false, err
	}
	holds, err := r.reclaimHolds(ctx, agent, live, true)
	if err != nil || holds {
		return false, err
	}
	if err := recordDesiredUp(ctx, r.client, r.config.Namespace, agent.Name, true); err != nil {
		return false, err
	}
	// UNIT_BOUNDARY_DESCRIPTION: a gateway taken to zero by a park or a stop has had no render at zero, so it still holds the repairs and answers of the pod that is gone; they are settled before the replica rises, since no render after it sees the gateway at zero, and a woken agent must not wait for a repair its fresh pod does not need. An owner whose state is not read yet keeps its debts, which the first answer of the new pod settles.
	atZero, err := r.ownerGatewayAtZero(ctx, owner)
	if err != nil {
		return false, err
	}
	if atZero {
		r.seedOwnerGatewayOffers(ctx, owner)
		if r.ownerGatewaySeeded(owner) {
			known := r.ownerGatewayKnownAgents(owner)
			r.settleOwnerGatewayRepairs(owner, known)
			r.settleOwnerGatewayOffers(owner, nil, known)
		}
	}
	return true, r.scaleOwnerGateway(ctx, owner, 1)
}

// UNIT_BOUNDARY_DESCRIPTION: every agent the owner's repair state names, with a repair entry or an offer.
func (r *AgentReconciler) ownerGatewayKnownAgents(owner string) []string {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	known := map[string]bool{}
	for name := range set.agents {
		known[name] = true
	}
	for name := range set.offers {
		known[name] = true
	}
	return slices.Sorted(maps.Keys(known))
}

// UNIT_BOUNDARY_DESCRIPTION: recomputes the replica count in the reconcile that took an agent's pair down, so an owner's last awake agent leaving it takes the gateway with it at once rather than on the next reconcile of a sibling. The agent this pass is taking down (`resting`) counts through its served record alone. The files are left as they are: a sleeping owner's agents render no change while no pod reads them, and the next render writes them anyway.
func (r *AgentReconciler) syncOwnerGatewayReplicas(ctx context.Context, owner, resting string) {
	lock := r.ownerLock(owner)
	lock.Lock()
	defer lock.Unlock()
	agents, services, err := r.ownerGatewayFacts(ctx, owner)
	if err != nil {
		slog.Warn("owner gateway: reading its agents to follow them failed; it keeps the count it had", "owner", owner, "error", err)
		return
	}
	wanted, err := r.ownerGatewayWanted(ctx, owner, agents, services, resting)
	if err != nil {
		slog.Warn("owner gateway: deciding its replicas failed; it keeps the count it had", "owner", owner, "error", err)
		return
	}
	if err := r.scaleOwnerGateway(ctx, owner, wanted); err != nil {
		slog.Warn("owner gateway: scaling it to follow its agents failed", "owner", owner, "error", err)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the owner's vm Agents and their gateway Services, read live under the owner's lock, which is what decides its gateway's replicas.
func (r *AgentReconciler) ownerGatewayFacts(ctx context.Context, owner string) (agents []*apiv1.Agent, services []corev1.Service, err error) {
	owned, err := r.ownerAgents(ctx, owner, true)
	if err != nil {
		return nil, nil, err
	}
	var names []string
	for _, agent := range owned {
		if agent.DeletionTimestamp == nil {
			agents = append(agents, agent)
			names = append(names, agent.Name)
		}
	}
	services, err = r.ownerGatewayServices(ctx, owner, names)
	if err != nil {
		return nil, nil, err
	}
	return agents, services, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether the owner gateway is at zero: its Deployment asks for no replicas and no pod at all carries its selector, a terminating one included, since a pod in preStop still answers its listeners. A Deployment not written yet with no pod is the same state, the one an owner's gateway starts in.
func (r *AgentReconciler) ownerGatewayAtZero(ctx context.Context, owner string) (bool, error) {
	dep, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName(r.config.ReleaseName, owner), metav1.GetOptions{})
	if err != nil && !k8serrors.IsNotFound(err) {
		return false, fmt.Errorf("reading the owner gateway's replicas: %w", err)
	}
	if err == nil && ownerGatewayReplicas(dep) > 0 {
		return false, nil
	}
	pods, err := r.client.CoreV1().Pods(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + envoyOwnerLabel + "=" + owner})
	if err != nil {
		return false, fmt.Errorf("listing the owner gateway's pods: %w", err)
	}
	return len(pods.Items) == 0, nil
}

// UNIT_BOUNDARY_DESCRIPTION: an owner gateway pod that cannot serve — crash-looping, out of memory, an image that does not pull — is the reason every agent of the owner has no gateway, so each agent's GatewayPodReady carries that pod's own account, the warning the UI already shows for a failed gateway pod.
func (r *AgentReconciler) ownerGatewayFailure(ctx context.Context, owner string) (string, string, bool) {
	pods, err := r.client.CoreV1().Pods(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + envoyOwnerLabel + "=" + owner})
	if err != nil {
		return "", "", false
	}
	for i := range pods.Items {
		if pods.Items[i].DeletionTimestamp == nil && isPodReady(pods.Items[i]) {
			return "", "", false
		}
	}
	for i := range pods.Items {
		if reason, msg, ok := terminationReason(&pods.Items[i]); ok {
			return reason, msg, true
		}
	}
	return "", "", false
}

// UNIT_BOUNDARY_DESCRIPTION: removes everything an owner gateway is made of, once the owner has no vm Agent left. Its objects all carry the owner gateway's labels and name, so this is one delete each; the legacy files Secret, which this controller no longer creates, is the exception, and deleteLabelled deletes it. Its NetworkPolicies go last, once no pod of it is left and every other delete is confirmed: a pod still terminating keeps the policies it ran under, and the policies left name the owner to the rollout sweep until the teardown is done. It answers whether any of them was still there and whether every delete was confirmed, for the caller that stops sending them.
func (r *AgentReconciler) deleteOwnerGateway(ctx context.Context, owner string) (found, complete bool) {
	name, ns := ownerGatewayName(r.config.ReleaseName, owner), r.config.Namespace
	files := ownerGatewayFilesName(r.config.ReleaseName, owner)
	r.ownerGatewayOffers.Delete(owner)
	secrets := r.client.CoreV1().Secrets(ns)
	r.forgetSecretKey(name)
	// UNIT_BOUNDARY_DESCRIPTION: the legacy Secret goes before the NetworkPolicies, since the policies left are what brings the rollout sweep back to an unfinished teardown.
	found, complete = deleteLabelled(ctx, name, ownerGatewayLabels(r.config.ReleaseName, owner), secrets.Get, secrets.Delete)
	podsGone := false
	opts := metav1.DeleteOptions{}
	legacy := legacyGatewayPolicyNames(name, "-ingress")
	for _, del := range []struct {
		kind   string
		name   string
		remove func() error
	}{
		{"Deployment", name, func() error { return r.client.AppsV1().Deployments(ns).Delete(ctx, name, opts) }},
		{"Secret", files, func() error { return r.deleteSecret(ctx, files, opts) }},
		{"Certificate", name + ownerGatewayLeafSuffix, func() error {
			return r.dynamic.Resource(CertificateGVR).Namespace(ns).Delete(ctx, name+ownerGatewayLeafSuffix, opts)
		}},
		{"Secret", name + ownerGatewayLeafSuffix, func() error { return r.deleteSecret(ctx, name+ownerGatewayLeafSuffix, opts) }},
		{"ServiceAccount", name, func() error { return r.client.CoreV1().ServiceAccounts(ns).Delete(ctx, name, opts) }},
		{"NetworkPolicy", name + "-gateway-policy", func() error {
			return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, name+"-gateway-policy", opts)
		}},
		{"NetworkPolicy", legacy[0], func() error { return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, legacy[0], opts) }},
		{"NetworkPolicy", legacy[1], func() error { return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, legacy[1], opts) }},
	} {
		if del.kind == "NetworkPolicy" && (!podsGone || !complete) {
			complete = false
			continue
		}
		err := del.remove()
		if del.kind == "Deployment" && (err == nil || k8serrors.IsNotFound(err)) {
			// UNIT_BOUNDARY_DESCRIPTION: a ReplicaSet outlives its background-deleted Deployment and can still start a pod, so the pods count as gone only once their ReplicaSets are.
			sel := metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + envoyOwnerLabel + "=" + owner}
			sets, setsErr := r.client.AppsV1().ReplicaSets(ns).List(ctx, sel)
			pods, podsErr := r.client.CoreV1().Pods(ns).List(ctx, sel)
			podsGone = setsErr == nil && podsErr == nil && len(sets.Items) == 0 && len(pods.Items) == 0
		}
		if err == nil || k8serrors.IsNotFound(err) {
			r.forgotChild(ns, del.kind, del.name)
		}
		if err == nil {
			found = true
			continue
		}
		if !k8serrors.IsNotFound(err) {
			slog.Warn("removing an owner gateway", "owner", owner, "error", err)
			complete = false
		}
	}
	return found, complete
}

// UNIT_BOUNDARY_DESCRIPTION: an object this controller owns — one it no longer creates, as the legacy names are, or a copy of the owner's credentials that outlived its Deployment — may share its name with an operator's object, so it goes only when it still carries the labels the controller sets on it, and only at the UID and resource version it was read at: an object that is not ours, or that was written between the read and the delete, stays. A conflict means the object changed under the delete — its metadata as much as its content — so it is read once more and the delete is retried at what that read saw, and only the second conflict, or any other failure, is reported as unfinished. A read that found none, or one that is not ours, leaves nothing to delete; a read or a delete that failed holds the deletes open, so the sweep comes back rather than settle over an object that is still there.
func deleteLabelled[T metav1.Object](ctx context.Context, name string, labels map[string]string, get func(context.Context, string, metav1.GetOptions) (T, error), remove func(context.Context, string, metav1.DeleteOptions) error) (found, complete bool) {
	for attempt := range 2 {
		legacy, err := get(ctx, name, metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			return false, true
		}
		if err != nil {
			slog.Warn("removing a labelled object", "name", name, "error", err)
			return false, false
		}
		if !equality.Semantic.DeepDerivative(labels, legacy.GetLabels()) {
			return false, true
		}
		uid, resourceVersion := legacy.GetUID(), legacy.GetResourceVersion()
		preconditions := metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &resourceVersion}}
		err = remove(ctx, name, preconditions)
		if err == nil {
			return true, true
		}
		if k8serrors.IsNotFound(err) {
			return false, true
		}
		if !k8serrors.IsConflict(err) {
			slog.Warn("removing a labelled object", "name", name, "error", err)
			return false, false
		}
		if attempt == 1 {
			slog.Warn("removing a labelled object: it changed under every delete, leaving it to the next pass", "name", name, "error", err)
		}
	}
	return false, false
}

// UNIT_BOUNDARY_DESCRIPTION: how a gateway's deletes stop. A delete does not stop an issuance cert-manager already started, and that issuance writes the leaf Secret back after the delete; cert-manager gives an issuance ten seconds, so they stop once two passes at least gatewayDeletesQuiet apart find nothing. A queued issuance reading a stale cache can still write later, which no wait bounds, so a stopped cleanup runs one confirming pass every gatewayDeletesRecheck: an object written back is gone within that interval, at one pass per interval instead of one per reconcile.
const (
	gatewayDeletesQuiet   = time.Minute
	gatewayDeletesRecheck = 30 * time.Minute
	gatewayPodGoneRecheck = 2 * time.Second
)

// UNIT_BOUNDARY_DESCRIPTION: when a gateway's deletes first found nothing, or, once settled, when a pass last confirmed it.
type gatewayDeletesQuietSince struct {
	since   time.Time
	settled bool
}

// UNIT_BOUNDARY_DESCRIPTION: records one pass of a gateway's deletes against its key. A pass that found something, or could not confirm every delete, forgets the key, so the deletes go on. The first pass that finds nothing starts the quiet period, and the deletes stop only after a pass at its end finds nothing too: anything written back in between is found and deleted by that pass, however long it comes after. A confirming pass after the recheck interval settles the key again from its own time.
func recordGatewayDeletes(marks *sync.Map, key string, found, complete bool, now time.Time) {
	if found || !complete {
		marks.Delete(key)
		return
	}
	held, loaded := marks.LoadOrStore(key, gatewayDeletesQuietSince{since: now})
	if quiet := held.(gatewayDeletesQuietSince); loaded && now.Sub(quiet.since) >= gatewayDeletesQuiet {
		marks.Store(key, gatewayDeletesQuietSince{since: now, settled: true})
	}
}

// UNIT_BOUNDARY_DESCRIPTION: whether a pass is skipped. Inside the quiet period a pass is skipped too: only the pass at its end can stop the deletes, and it finds anything written back before it, so the passes in between only repeat deletes, several per agent after every restart.
func gatewayDeletesSettled(marks *sync.Map, key string, now time.Time) bool {
	held, ok := marks.Load(key)
	quiet, _ := held.(gatewayDeletesQuietSince)
	wait := gatewayDeletesQuiet
	if quiet.settled {
		wait = gatewayDeletesRecheck
	}
	return ok && now.Sub(quiet.since) < wait
}

const (
	annOwnerGatewayServed = "agent-platform.ai/owner-gateway"
	ownerListenerRecheck  = 2 * time.Second
	// UNIT_BOUNDARY_DESCRIPTION: how soon a render comes back to a starting owner gateway pod to ask the kubelet for the files it mounted too early.
	ownerGatewayPodStartRecheck = time.Second
)

// UNIT_BOUNDARY_DESCRIPTION: reconciles an agent's gateway Service from one live read: creates it when absent, keeps its ClusterIP in place, and brings its selector, ports, owner reference and owner-gateway annotations to the desired state in a single write. A Service served by its owner gateway keeps selecting that pod on its own slot until the flag is off or the owner is refused and the agent's own gateway pod is ready again, or the agent is recorded asleep — nothing to serve, so it moves back and its wake uses its own gateway normally — when the move back keeps the slot and owner and clears the served and desired-up marks in that same write. A Service still selecting the owner gateway without the served mark records its owner (and recoverable slot) in the same write that replaces the selector, so no reader sees the own-gateway selector without the reservation.
func (r *AgentReconciler) reconcileGatewayService(ctx context.Context, desired *corev1.Service, owner string) (*corev1.Service, error) {
	cli := r.client.CoreV1().Services(desired.Namespace)
	var live *corev1.Service
	movedBack := false
	err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		movedBack = false
		existing, err := cli.Get(ctx, desired.Name, metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			created, err := cli.Create(ctx, desired, metav1.CreateOptions{})
			if err != nil {
				return fmt.Errorf("creating gateway Service: %w", err)
			}
			live = created
			return nil
		}
		if err != nil {
			return fmt.Errorf("getting gateway Service: %w", err)
		}
		target := desired
		recordOwner, recordSlot := false, false
		slot := 0
		if owner == "" {
			if existing.Annotations[annOwnerGatewayServed] == "true" {
				return fmt.Errorf("gateway Service %s is served by an owner gateway, but the Agent carries no owner label", desired.Name)
			}
		} else {
			var holds bool
			slot, holds = heldOwnerGatewaySlot(existing, owner)
			if !holds || existing.Annotations[annOwnerGatewayServed] != "true" {
				if existing.Spec.Selector[envoyOwnerLabel] == owner {
					recordOwner = existing.Annotations[annOwnerGatewayOwner] != owner
					recordSlot = holds && existing.Annotations[annOwnerGatewaySlot] != strconv.Itoa(slot)
				}
			} else if !r.ownerGatewayOn(owner) && (r.podCurrentAndReady(ctx, desired.Name) || existing.Annotations[annDesiredUp] != "true") {
				movedBack = true
			} else {
				target = retargetedGatewayService(desired, owner, slot)
			}
		}
		ownerAdopted := r.anchors && len(desired.OwnerReferences) > 0 &&
			!slices.ContainsFunc(existing.OwnerReferences, func(ref metav1.OwnerReference) bool { return ref.UID == desired.OwnerReferences[0].UID })
		if !movedBack && !recordOwner && !recordSlot && !ownerAdopted &&
			sameServicePorts(existing.Spec.Ports, target.Spec.Ports) &&
			maps.Equal(existing.Spec.Selector, target.Spec.Selector) {
			live = existing
			return nil
		}
		updated := existing.DeepCopy()
		updated.Spec.Ports = target.Spec.Ports
		updated.Spec.Selector = target.Spec.Selector
		if ownerAdopted {
			updated.OwnerReferences = adoptOwnerRefs(existing.OwnerReferences, desired.OwnerReferences[0])
		}
		if movedBack {
			metav1.SetMetaDataAnnotation(&updated.ObjectMeta, annOwnerGatewayOwner, owner)
			metav1.SetMetaDataAnnotation(&updated.ObjectMeta, annOwnerGatewaySlot, strconv.Itoa(slot))
			delete(updated.Annotations, annOwnerGatewayServed)
			delete(updated.Annotations, annDesiredUp)
		} else {
			if recordOwner {
				metav1.SetMetaDataAnnotation(&updated.ObjectMeta, annOwnerGatewayOwner, owner)
			}
			if recordSlot {
				metav1.SetMetaDataAnnotation(&updated.ObjectMeta, annOwnerGatewaySlot, strconv.Itoa(slot))
			}
		}
		out, err := cli.Update(ctx, updated, metav1.UpdateOptions{})
		if err != nil {
			return err
		}
		live = out
		return nil
	})
	if err != nil {
		return nil, err
	}
	if movedBack {
		slog.Info("owner gateway: the agent's Service selects its own gateway again", "agent", desired.Labels[LabelAgent], "owner", owner)
	}
	return live, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether the agent's Service selects its owner gateway, whatever the flag says: until the agent has moved back, its policies must keep admitting the owner gateway, or the pod its traffic still reaches is refused at the harness.
func (r *AgentReconciler) onOwnerGateway(ctx context.Context, name string) (bool, error) {
	_, ok, err := r.servedDesiredUp(ctx, name)
	return ok, err
}

// UNIT_BOUNDARY_DESCRIPTION: removes what an agent's own gateway was made of once its owner gateway serves it. The gateway Service stays: it is the agent's identity, and its selector now names the owner gateway. The ext-authz Service is not this step's: the release-namespace sweep retires it once no gateway pod can still dial it. The ServiceAccount goes once the agent's policies no longer name it, which they stop doing on the same reconcile. The gateway's NetworkPolicies go only once its pod is gone and every other delete is confirmed; until then the agent is requeued.
// UNIT_BOUNDARY_DESCRIPTION: this runs on every reconcile of a moved agent, so the deletes stop once two passes a quiet period apart have found nothing. Only a reconcile that does not find the agent moved writes these objects, and that reconcile clears the mark; the mark lives as long as the controller's leadership, so a restart sends them once more.
func (r *AgentReconciler) deleteOwnGateway(ctx context.Context, name string) {
	if gatewayDeletesSettled(&r.ownGatewayGone, name, r.clockNow()) {
		return
	}
	ns, opts := r.config.Namespace, metav1.DeleteOptions{}
	configMaps := r.client.CoreV1().ConfigMaps(ns)
	found, complete := deleteLabelled(ctx, legacyEnvoyBootstrapName(name), map[string]string{LabelAgent: name}, configMaps.Get, configMaps.Delete)
	podGone := false
	legacy := legacyGatewayPolicyNames(name, "-gateway-ingress")
	for _, del := range []struct {
		kind   string
		name   string
		remove func() error
	}{
		{"StatefulSet", GatewayName(name), func() error { return r.client.AppsV1().StatefulSets(ns).Delete(ctx, GatewayName(name), opts) }},
		{"ConfigMap", EnvoyBootstrapName(name), func() error { return r.client.CoreV1().ConfigMaps(ns).Delete(ctx, EnvoyBootstrapName(name), opts) }},
		{"Certificate", EnvoyLeafSecretName(name), func() error {
			return r.dynamic.Resource(CertificateGVR).Namespace(ns).Delete(ctx, EnvoyLeafSecretName(name), opts)
		}},
		{"Secret", EnvoyLeafSecretName(name), func() error { return r.deleteSecret(ctx, EnvoyLeafSecretName(name), opts) }},
		{"ServiceAccount", name, func() error { return r.client.CoreV1().ServiceAccounts(ns).Delete(ctx, name, opts) }},
		{"NetworkPolicy", name + "-gateway-policy", func() error {
			return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, name+"-gateway-policy", opts)
		}},
		{"NetworkPolicy", legacy[0], func() error {
			return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, legacy[0], opts)
		}},
		{"NetworkPolicy", legacy[1], func() error {
			return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, legacy[1], opts)
		}},
	} {
		if del.kind == "NetworkPolicy" && (!podGone || !complete) {
			complete = false
			continue
		}
		err := del.remove()
		if del.kind == "StatefulSet" && (err == nil || k8serrors.IsNotFound(err)) {
			_, getErr := r.client.CoreV1().Pods(ns).Get(ctx, GatewayName(name)+"-0", metav1.GetOptions{})
			podGone = k8serrors.IsNotFound(getErr)
		}
		if err == nil || k8serrors.IsNotFound(err) {
			r.forgotChild(ns, del.kind, del.name)
		}
		if err == nil {
			found = true
			continue
		}
		if !k8serrors.IsNotFound(err) {
			slog.Warn("owner gateway: removing the agent's own gateway", "agent", name, "error", err)
			complete = false
		}
	}
	recordGatewayDeletes(&r.ownGatewayGone, name, found, complete, r.clockNow())
	if !complete && r.requeue != nil {
		r.requeue(name, gatewayPodGoneRecheck)
	}
}

func retargetedGatewayService(svc *corev1.Service, owner string, slot int) *corev1.Service {
	out := svc.DeepCopy()
	out.Spec.Selector = map[string]string{"app.kubernetes.io/component": ownerGatewayComponent, envoyOwnerLabel: owner}
	proxy, resolver := intstr.FromInt(ownerGatewayProxyPort(slot)), intstr.FromInt(ownerGatewayResolverPort(slot))
	for i := range out.Spec.Ports {
		if out.Spec.Ports[i].Name == "dns" || out.Spec.Ports[i].Name == "dns-tcp" {
			out.Spec.Ports[i].TargetPort = resolver
		} else {
			out.Spec.Ports[i].TargetPort = proxy
		}
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: an agent's listener is current when its health path answers with the revision rendered for it last. Envoy applies a changed file about a second after the kubelet syncs it, and a file that does not load leaves the last good one running, so a stale or missing listener reads as not current rather than as an outage. The controller probes through the same port the agent's traffic takes.
const (
	// UNIT_BOUNDARY_DESCRIPTION: two things make an owner rewrite its files, and neither is a guess about how long a volume takes to reach the pod. A pod that answers the revision rendered for an agent has proven it read the files, so the owner offers them once more: everything Envoy refused the first time is offered again with the file that names it and the file itself already on disk. A pod that answers an older revision has not read them, so the owner offers them again on a wait that doubles from four seconds, six times, the last about two minutes after the first; that covers the documented fallback of a projected Secret, a kubelet sync period plus its cache delay. Past it the pod keeps the listener it has and a warning names the agent.
	ownerGatewayOfferWait  = 4 * time.Second
	ownerGatewayOfferTries = 6
	// UNIT_BOUNDARY_DESCRIPTION: one owner's files are one object, so one write carries every agent that is owed an offer, whatever their number, and no two writes land closer than this.
	ownerGatewayWritePace = 2 * time.Second
)

// UNIT_BOUNDARY_DESCRIPTION: what an owner owes one agent: the rendering the pod's answer is matched against, whether the files were offered again since the pod read them, when its next offer is due, how many it has had, and whether giving up has been logged. A new rendering of the agent replaces this with a fresh one, so a file that names a new credential is never repaired on an older episode's leftovers.
type ownerGatewayOffer struct {
	revision  string
	reoffered bool
	next      time.Time
	tries     int
	warned    bool
}

// UNIT_BOUNDARY_DESCRIPTION: an owner gateway's repair state: one entry per agent that names a credential, and the sequence its arrivals draw from. The debt is `repaired < arrived`, always stored as two explicit numbers, so "published and awaiting its repair" is a value that survives a restart rather than an absence that a restart cannot tell from a settled baseline. `arrived` also goes into that agent's health revision, so the answer a repair is gated on belongs to the epoch the arrival began, and a content hash that comes back after a revoke and a regrant is a different revision.
type ownerGatewayOffers struct {
	owner    string
	mu       sync.Mutex
	next     time.Time
	seeded   bool
	seq      int
	baseline bool
	agents   map[string]*ownerGatewayRepair
	offers   map[string]*ownerGatewayOffer
	writes   int
}

// UNIT_BOUNDARY_DESCRIPTION: what one agent's listener owes: the epoch its credential key set last changed at, the epoch its internal listener was last rebuilt for, and a hash of the key set that epoch was taken at. The hash is what decides the next arrival, so it is the agent's *own* referenced keys and not the Secret's: a key a sibling already published is still new to the agent just granted it, and the pod can deliver both writes in one flip. A repair is owed exactly when `repaired < arrived`.
type ownerGatewayRepair struct {
	Arrived  int    `json:"arrived,omitempty"`
	Repaired int    `json:"repaired,omitempty"`
	Keys     string `json:"keys,omitempty"`
}

// UNIT_BOUNDARY_DESCRIPTION: that state as the Secret carries it, so a restart resumes the debt instead of inferring it from key sets. It holds one small entry per member that names a credential, and the map is pruned to the members the applied render serves, so it is the size of the live state.
type ownerGatewayGenerations struct {
	Seq    int                            `json:"seq,omitempty"`
	Agents map[string]*ownerGatewayRepair `json:"agents,omitempty"`
}

// UNIT_BOUNDARY_DESCRIPTION: one render's decision, computed without touching shared state: adopting a plan is what makes it true, so planning a render the owner goes on to discard changes nothing. `version` is what the files carry, one count per write this owner has made. `due` holds the agents whose next offer is still ahead, and when. `agents` holds each member's arrival epoch and repaired generation for this render.
type ownerGatewayRepairPlan struct {
	now      time.Time
	version  string
	due      map[string]time.Duration
	members  []string
	seq      int
	agents   map[string]*ownerGatewayRepair
	offers   map[string]*ownerGatewayOffer
	next     time.Time
	writes   int
	wrote    bool
	arrivals bool
}

// UNIT_BOUNDARY_DESCRIPTION: an owner's state, one per owner for the controller's life.
func (r *AgentReconciler) ownerGatewayOffersFor(owner string) *ownerGatewayOffers {
	v, _ := r.ownerGatewayOffers.LoadOrStore(owner, &ownerGatewayOffers{owner: owner, offers: map[string]*ownerGatewayOffer{}, agents: map[string]*ownerGatewayRepair{}})
	return v.(*ownerGatewayOffers)
}

// UNIT_BOUNDARY_DESCRIPTION: reads the owner's state once per controller run from the Secret it last applied, or from the legacy one when the files have not been written under their own name yet. The repair debt is that annotation verbatim, so a restart resumes a pending repair instead of losing it; a Secret without the annotation — a fresh owner, or one upgraded from the single-volume layout, whose pods roll onto fresh mounts anyway — is a baseline with no arrivals. A read that failed is retried, never accepted as an empty baseline.
func (r *AgentReconciler) seedOwnerGatewayOffers(ctx context.Context, owner string) {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	if set.seeded {
		return
	}
	secret, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, ownerGatewayFilesName(r.config.ReleaseName, owner), metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		secret, err = r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, ownerGatewayName(r.config.ReleaseName, owner), metav1.GetOptions{})
	}
	if k8serrors.IsNotFound(err) {
		set.seeded = true
		return
	}
	if err != nil {
		slog.Warn("owner gateway: reading the state it wrote last failed; retrying before deciding which credentials are new", "owner", owner, "error", err)
		return
	}
	set.seeded = true
	var state ownerGatewayGenerations
	// UNIT_BOUNDARY_DESCRIPTION: a Secret without this note is a baseline, not an arrival: a fresh owner, or one upgraded from the single-volume layout, whose pods roll onto fresh mounts anyway and read every file they start with. The baseline is written on the next apply, which is what makes the owner's *next* key set change an arrival; an owner that already carries the note and gains a member is where an absent entry means one.
	if json.Unmarshal([]byte(secret.Annotations[annOwnerRegenerated]), &state) != nil {
		return
	}
	set.seq, set.baseline = state.Seq, true
	maps.Copy(set.agents, state.Agents)
}

// UNIT_BOUNDARY_DESCRIPTION: whether this owner's state has been read from the Secret it wrote last. A read that failed leaves it unread, so the render that follows waits rather than treating an unknown state as an empty one.
func (r *AgentReconciler) ownerGatewaySeeded(owner string) bool {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	return set.seeded
}

// UNIT_BOUNDARY_DESCRIPTION: the credential files one member's chains name: the keys its granted Secrets carry that the files project, which are the only ones a repair for that member can be about.
func memberCredentialKeys(m ownerGatewayMember, owner string) []string {
	var keys []string
	seen := map[string]bool{}
	for _, s := range m.secrets {
		if s.Labels[envoyOwnerLabel] != owner || s.Labels[envoySecretTypeLabel] == envoySecretTypeAllowOnly {
			continue
		}
		for _, k := range gatewayDataKeys(s) {
			if key := s.Name + "." + k; !seen[key] {
				seen[key] = true
				keys = append(keys, key)
			}
		}
	}
	slices.Sort(keys)
	return keys
}

// UNIT_BOUNDARY_DESCRIPTION: a fixed-size digest of one member's sorted credential files, which is all the state needs to recognise that member's key set moving. Storing the names themselves would put every credential path into an annotation beside a Secret already near its own budget, and Kubernetes bounds all annotations of an object at 256 KiB.
func ownerGatewayKeyDigest(keys []string) string {
	if len(keys) == 0 {
		return ""
	}
	sum := sha256.Sum256([]byte(strings.Join(keys, "\x00")))
	return hex.EncodeToString(sum[:8])
}

// UNIT_BOUNDARY_DESCRIPTION: each retained agent's own credential files, restricted to the agents this render serves. The plan is built from this and not from the wider map, so a render the owner refused leaves no member state behind: an agent whose files were discarded has no arrival and keeps no repair entry, because nothing was rendered for it to repair.
func memberKeys(held map[string][]string, names []string) map[string][]string {
	out := make(map[string][]string, len(names))
	for _, name := range names {
		if keys, ok := held[name]; ok {
			out[name] = keys
		}
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: what an owner owes the members of the render it is about to write, decided from that render's own membership and key sets so a wider render the owner then refuses can never enter it. `members` is each agent's own credential files. An arrival is decided from the member's *own* key set, not the Secret's: a key a sibling already published is still new to a member that has just been granted it, and the pod may deliver both writes in one flip, so that member needs its own rebuild. Every arrival takes the next sequence number, which also enters that agent's health revision, so the answer a later repair is gated on cannot be an answer from before the arrival — not even when a revoke and a regrant have returned the rendering to the same content hash. `repaired` catches up only on an answer to that arrival's own revision, and only when the member had no arrival in this plan: a repair that shared a write with an arrival would stay in the flip it was meant to repair. This function mutates nothing; `adopt` is what makes a plan true.
func (r *AgentReconciler) ownerGatewayRepairPlan(owner string, members map[string][]string, receipts map[string]string, now time.Time) *ownerGatewayRepairPlan {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	p := &ownerGatewayRepairPlan{now: now, due: map[string]time.Duration{}, seq: set.seq, agents: map[string]*ownerGatewayRepair{}, offers: map[string]*ownerGatewayOffer{}, next: set.next, writes: set.writes}
	for name, offer := range set.offers {
		copied := *offer
		p.offers[name] = &copied
	}
	for name, repair := range set.agents {
		copied := *repair
		p.agents[name] = &copied
	}
	p.members = slices.Sorted(maps.Keys(members))
	for _, name := range p.members {
		if len(members[name]) == 0 {
			delete(p.agents, name)
			continue
		}
		repair := p.agents[name]
		own := ownerGatewayKeyDigest(members[name])
		// UNIT_BOUNDARY_DESCRIPTION: an owner whose state has never been written records this render's key sets as its baseline, at epoch zero, so nothing rebuilds for a set the pod read at startup. From the next write on, an entry that is absent or whose digest moved is an arrival.
		if !set.baseline && repair == nil {
			p.agents[name] = &ownerGatewayRepair{Keys: own}
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: an arrival is this agent's own key set differing from the one its last state was taken at, an absent entry included — and it is decided by the hash, not by whether the Secret gained a key, so an agent granted a key a sibling already published still gets its own rebuild. A removal is an arrival too, which costs one rebuild and keeps the rule to a single comparison.
		if repair == nil || repair.Keys != own {
			p.seq++
			arrived, repaired := p.seq, 0
			if repair != nil {
				repaired = repair.Repaired
			}
			p.agents[name] = &ownerGatewayRepair{Arrived: arrived, Repaired: repaired, Keys: own}
			p.arrivals = true
		}
	}
	for name := range p.agents {
		if !slices.Contains(p.members, name) {
			delete(p.agents, name)
		}
	}
	for _, name := range p.members {
		repair := p.agents[name]
		revision := r.ownerGatewayRevisionOf(name)
		// UNIT_BOUNDARY_DESCRIPTION: a member whose rendering the controller has not recorded yet — one that just joined, or the first render after a restart — has nothing that can prove it loaded anything, so it owes no offer; the render that writes its files records the revision, and the offers start from there.
		if revision == "" || repair == nil {
			continue
		}
		offer := p.offers[name]
		if offer == nil || offer.revision != revision {
			offer = &ownerGatewayOffer{revision: revision, next: now}
			p.offers[name] = offer
		}
		// UNIT_BOUNDARY_DESCRIPTION: three things must hold together, and each rules out a different way to spend a repair it has not earned. The receipt was taken by *this* plan, from the sole pod that is serving now: a cached answer proves only that some pod answered at some time, and a surged pod that mounted before the arrival would still take the arrival and its repair in one flip. The receipt answers the stored revision, which is the write that published this arrival — the arrival's own write is the one that failed if it is not. And that stored revision encodes the current arrival epoch, so an answer kept from before the arrival cannot match a rendering that has since returned to the same content hash. An arrival taken in this plan cannot pass the last of these: it draws a sequence past every applied one, so the epoch stored beside the revision is never its own, which is also what keeps a repair out of the write that publishes the key.
		if repair.Repaired >= repair.Arrived {
			continue
		}
		if receipts[name] != revision || receipts[name] == "" || r.ownerGatewayEpochOf(name) != repair.Arrived {
			continue
		}
		repair.Repaired = repair.Arrived
	}
	for name := range p.offers {
		if !slices.Contains(p.members, name) {
			delete(p.offers, name)
		}
	}
	var owed []string
	for _, name := range p.members {
		offer := p.offers[name]
		if offer == nil {
			continue
		}
		answered := r.ownerGatewayAnswerOf(name)
		switch {
		case answered != offer.revision && offer.tries < ownerGatewayOfferTries && !now.Before(offer.next):
			owed = append(owed, name)
		case answered == offer.revision && !offer.reoffered:
			owed = append(owed, name)
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a write that publishes a key or repairs a listener is not paced, because the pace bounds offers and a credential is what an agent needs; anything else waits its turn so a large owner is not written once per agent.
	if len(owed) > 0 && now.Before(p.next) && !p.arrivals && p.seq == set.seq {
		for _, name := range owed {
			p.due[name] = p.next.Sub(now)
		}
		p.version = ownerGatewayVersion(set.writes)
		return p
	}
	if len(owed) > 0 || p.arrivals || p.seq != set.seq {
		p.next, p.writes, p.wrote = now.Add(ownerGatewayWritePace), set.writes+1, true
	}
	p.version = ownerGatewayVersion(p.writes)
	for _, name := range owed {
		offer := p.offers[name]
		if r.ownerGatewayAnswerOf(name) != offer.revision {
			offer.tries++
			offer.next = now.Add(ownerGatewayOfferWait << (offer.tries - 1))
			if offer.tries < ownerGatewayOfferTries {
				p.due[name] = max(offer.next.Sub(now), p.next.Sub(now))
				continue
			}
			if !offer.warned {
				offer.warned = true
				slog.Warn("owner gateway: its pod has not loaded the files rendered for its agents; it keeps the listener it has", "agent", name, "owner", owner, "tries", offer.tries)
			}
			continue
		}
		offer.reoffered = true
	}
	return p
}

// UNIT_BOUNDARY_DESCRIPTION: the epoch an agent's health revision encodes this render, which is the epoch its own key set last changed at.
func (p *ownerGatewayRepairPlan) arrivedOf(name string) int {
	if p == nil || p.agents[name] == nil {
		return 0
	}
	return p.agents[name].Arrived
}

// UNIT_BOUNDARY_DESCRIPTION: whether this agent still owes its owner gateway a repair, which readiness reports while the rollout that blocks it is pending: an answer to the arrival's own revision proves the pod read the files, not that the provider it could not build has been rebuilt, so a gateway carrying that debt is not ready for the agent however current its listener looks.
func (r *AgentReconciler) ownerGatewayOwesThisRepair(owner, name string) bool {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	if !set.seeded {
		return false
	}
	repair := set.agents[name]
	return repair != nil && repair.Repaired < repair.Arrived
}

// UNIT_BOUNDARY_DESCRIPTION: settles a plan made at zero replicas: no pod is left to answer a repair or to read an offer, and the pod that starts next reads every file it mounts, so every entry is repaired up to its arrival and no offer is due.
func (p *ownerGatewayRepairPlan) settle() {
	for _, repair := range p.agents {
		repair.Repaired = repair.Arrived
	}
	p.due = map[string]time.Duration{}
}

// UNIT_BOUNDARY_DESCRIPTION: settles the owner's repair state in memory, so a debt a pod that is gone never answered is not read as owing, probed or requeued, and so an offer it never took is not read as owed either: no pod is there to read the files, and a plan that saw the offer as owed would warn of a pod that has not loaded them and write the files again. In memory only: the render this pass applies is what writes it down.
func (r *AgentReconciler) settleOwnerGatewayRepairs(owner string, members []string) {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	for _, repair := range set.agents {
		repair.Repaired = repair.Arrived
	}
	for _, name := range members {
		if revision := r.ownerGatewayRevisionOf(name); revision != "" {
			set.offers[name] = &ownerGatewayOffer{revision: revision, reoffered: true, tries: ownerGatewayOfferTries, warned: true}
		}
	}
}

// UNIT_BOUNDARY_DESCRIPTION: settles every member's offer for an owner at zero, so nothing is re-offered to a pod that is not there, and forgets the answer a pod that is gone gave: a new pod must not be credited with it.
func (r *AgentReconciler) settleOwnerGatewayOffers(owner string, revisions map[string]string, members []string) {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	for _, name := range members {
		r.ownerGatewayAnswered.Delete(name)
	}
	for name, revision := range revisions {
		set.offers[name] = &ownerGatewayOffer{revision: revision, reoffered: true, tries: ownerGatewayOfferTries, warned: true}
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the members of this render that owe a repair, which is exactly the set to be probed before the plan is made, once each on its own port.
func (r *AgentReconciler) ownerGatewayOwesRepair(owner string, held map[string][]string, names []string) []string {
	set := r.ownerGatewayOffersFor(owner)
	set.mu.Lock()
	defer set.mu.Unlock()
	var owing []string
	if !set.seeded {
		return owing
	}
	for _, name := range names {
		if len(held[name]) == 0 {
			continue
		}
		repair := set.agents[name]
		if repair == nil {
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: a member whose own key set has moved already owes a fresh arrival, which this render will assign; its repair belongs to a later write whatever the pod says now.
		if repair.Keys != ownerGatewayKeyDigest(held[name]) {
			continue
		}
		if repair.Repaired < repair.Arrived {
			owing = append(owing, name)
		}
	}
	return owing
}

// UNIT_BOUNDARY_DESCRIPTION: takes the answer a repair is gated on, and returns it keyed by agent: only an answer obtained here, from the sole owner gateway pod that is not terminating, can settle a repair. While a rollout has two pods the newer one may have mounted before the arrival and would receive the arrival and its repair in one flip, so nothing is returned and the render requeues every owing member it keeps; a list, address or transport failure is the same, because an unanswered debt must stay owed rather than be settled on evidence this plan did not gather. Each owing member is asked once, on its own proxy port, and no settled sibling is probed.
func (r *AgentReconciler) probeOwnerGatewayForRepair(ctx context.Context, owner string, members map[string]ownerGatewayMember, owing []string) map[string]string {
	receipts := map[string]string{}
	pods, err := r.client.CoreV1().Pods(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + envoyOwnerLabel + "=" + owner})
	if err != nil {
		return receipts
	}
	serving, pods_ := "", 0
	for _, pod := range pods.Items {
		if pod.DeletionTimestamp != nil {
			continue
		}
		if pods_++; pods_ > 1 {
			return receipts
		}
		serving = pod.Status.PodIP
	}
	if serving == "" {
		return receipts
	}
	// UNIT_BOUNDARY_DESCRIPTION: the owing members are asked together under one shared deadline, so a pod that drops probes costs a render one probe timeout rather than one per owing member, which stalled a first wake past its deadline.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	answers := make([]string, len(owing))
	var wg sync.WaitGroup
	for i, name := range owing {
		m, ok := members[name]
		if !ok {
			continue
		}
		wg.Go(func() {
			if revision, ok := r.ownerListenerAnswers(ctx, name, serving, ownerGatewayProxyPort(m.slot)); ok {
				answers[i] = revision
			}
		})
	}
	wg.Wait()
	for i, name := range owing {
		if answers[i] != "" {
			receipts[name] = answers[i]
		}
	}
	return receipts
}

// UNIT_BOUNDARY_DESCRIPTION: the epoch the revision the owner last published for this agent encodes. It is recorded beside that revision, so a probe answer can only be spent on a repair when the write that produced the revision being answered is the write that carried the arrival; an arrival whose write failed left the older revision and its older epoch in place, so the debt stays.
func (r *AgentReconciler) ownerGatewayEpochOf(name string) int {
	v, _ := r.ownerGatewayEpochs.Load(name)
	n, _ := v.(int)
	return n
}

func (r *AgentReconciler) ownerGatewayRevisionOf(name string) string {
	v, _ := r.ownerGatewayRevisions.Load(name)
	s, _ := v.(string)
	return s
}

func (r *AgentReconciler) ownerGatewayAnswerOf(name string) string {
	v, _ := r.ownerGatewayAnswered.Load(name)
	s, _ := v.(string)
	return s
}

// UNIT_BOUNDARY_DESCRIPTION: that state as the Secret records it, pruned to the members this render serves, so nothing retired is carried forward. A member that owes a repair is written with both numbers, which is what lets a restart tell it from a settled one.
func (p *ownerGatewayRepairPlan) regenerated() string {
	if p == nil {
		return ""
	}
	raw, _ := json.Marshal(ownerGatewayGenerations{Seq: p.seq, Agents: p.agents})
	return string(raw)
}

// UNIT_BOUNDARY_DESCRIPTION: adopts this render's state once the Secret carrying it is written, wholesale: what was applied is the new truth, whether the write was an offer, a rotation, a revocation or a grant.
func (p *ownerGatewayRepairPlan) adopt(set *ownerGatewayOffers) {
	if p == nil || set == nil {
		return
	}
	set.mu.Lock()
	defer set.mu.Unlock()
	set.seq = p.seq
	set.agents, set.offers, set.next, set.writes = p.agents, p.offers, p.next, p.writes
	// UNIT_BOUNDARY_DESCRIPTION: an applied write is when the owner's baseline becomes real, so a member that joins later is an arrival rather than another baseline entry.
	set.baseline, set.seeded = true, true
}

// UNIT_BOUNDARY_DESCRIPTION: the generation an agent's internal listener carries this render, 0 for the template's.
func (p *ownerGatewayRepairPlan) generation(name string) int {
	if p == nil || p.agents[name] == nil {
		return 0
	}
	return p.agents[name].Repaired
}

// UNIT_BOUNDARY_DESCRIPTION: the version the owner's files carry: the template's revision, and a count of the writes this owner has made, so every write is a file the pod has not read and a render that owes nothing repeats the last one byte for byte.
func ownerGatewayVersion(writes int) string {
	return fmt.Sprintf("%s-repair-%d", ownerGatewayTemplateRev, writes)
}

func (p *ownerGatewayRepairPlan) xdsVersion() string {
	if p == nil {
		return ""
	}
	return p.version
}

// UNIT_BOUNDARY_DESCRIPTION: the revision this gateway answers for this agent when it matches what was rendered last.
func (r *AgentReconciler) ownerListenerAnswers(ctx context.Context, agent, host string, port int) (string, bool) {
	want, ok := r.ownerGatewayRevisions.Load(agent)
	if !ok {
		return "", false
	}
	serving, ok := r.ownerListenerRaw(ctx, host, port)
	if !ok || serving != want.(string) {
		return "", false
	}
	return want.(string), true
}

// UNIT_BOUNDARY_DESCRIPTION: whether the gateway at this address serves this agent's current listener, for readiness, and the record that it read the files, which is what lets the owner stop offering them. That record is offer bookkeeping, never the receipt a repair is spent on.
func (r *AgentReconciler) ownerListenerCurrent(ctx context.Context, agent, host string, port int) (bool, string) {
	want, ok := r.ownerGatewayRevisions.Load(agent)
	if !ok {
		return false, "the owner gateway has not rendered this agent's listener yet"
	}
	serving, ok := r.ownerListenerRaw(ctx, host, port)
	if !ok {
		return false, "the owner gateway does not answer on this agent's listener"
	}
	if serving == want.(string) {
		r.ownerGatewayAnswered.Store(agent, want.(string))
		return true, ""
	}
	// UNIT_BOUNDARY_DESCRIPTION: a stale answer clears the record rather than leaving it for a later render to read as "the pod has the files".
	r.ownerGatewayAnswered.Delete(agent)
	return false, fmt.Sprintf("the owner gateway still serves an older listener for this agent (has %q, want %q)", serving, want)
}

// UNIT_BOUNDARY_DESCRIPTION: the body this gateway answers on this listener, whatever it is, and whether the gateway answered at all.
func (r *AgentReconciler) ownerListenerRaw(ctx context.Context, host string, port int) (string, bool) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://%s%s", net.JoinHostPort(host, strconv.Itoa(port)), platformGatewayHealthPath), nil)
	if err != nil {
		return "", false
	}
	resp, err := r.ownerGatewayProbe().Do(req)
	if err != nil {
		return "", false
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
	if resp.StatusCode != http.StatusOK {
		return "", false
	}
	return string(body), true
}

func (r *AgentReconciler) ownerGatewayProbe() *http.Client {
	if r.ownerProbeClient != nil {
		return r.ownerProbeClient
	}
	return &http.Client{Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
}

// UNIT_BOUNDARY_DESCRIPTION: an agent moves to its owner gateway from its own pass and from nowhere else, so no pass of a sibling or of the rollout sweep can race the agent's own: the workqueue serializes one agent's passes, and a move made inside its own pass cannot record a desired-up another pass is about to write. The move renders the owner gateway first, under the same lock: this pass's own copy of the render runs before the pass knows it, so a move that trusted it would take the agent onto a listener whose files were never written, or onto an owner this same pass refused. It happens only after that render succeeded and kept the owner on, and only once that pod serves the agent's current listener, probed at the pod's own address because its Service still selects the agent's own gateway pod, and only while the owner gateway asks for a replica: nothing moves onto a pod on its way out. The move rewrites only the Service's selector and target ports, keeps its ClusterIP and so changes no machine spec, and is marked on the Service, so every later reconcile renders the moved form. Readiness after the move is probed through the Service. An asleep agent not being moved stays on a gateway of its own until its own pass moves it, while the owner gateway pod runs for a sibling.
func (r *AgentReconciler) moveOntoOwnerGateway(ctx context.Context, owner string, agent *apiv1.Agent, running bool) (bool, error) {
	name := agent.Name
	lock := r.ownerLock(owner)
	lock.Lock()
	defer lock.Unlock()
	members, err := r.ensureOwnerGateway(ctx, owner)
	if err != nil {
		slog.Info("owner gateway: its files were not applied, so no agent moves onto it this pass", "owner", owner, "agent", name, "error", err)
		return false, nil
	}
	if _, ok := members[name]; !ok || !r.ownerGatewayOn(owner) {
		return false, nil
	}
	svc, err := r.client.CoreV1().Services(r.config.Namespace).Get(ctx, GatewayName(name), metav1.GetOptions{})
	if err != nil {
		return false, nil
	}
	slot, err := strconv.Atoi(svc.Annotations[annOwnerGatewaySlot])
	if err != nil {
		return false, nil
	}
	deployment, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName(r.config.ReleaseName, owner), metav1.GetOptions{})
	if err != nil || ownerGatewayReplicas(deployment) < 1 {
		return false, nil
	}
	pods, err := r.client.CoreV1().Pods(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent + "," + envoyOwnerLabel + "=" + owner})
	if err != nil {
		return false, nil
	}
	podIP := ""
	for _, p := range pods.Items {
		if p.DeletionTimestamp == nil && isPodReady(p) && p.Status.PodIP != "" {
			podIP = p.Status.PodIP
		}
	}
	if podIP == "" {
		return false, nil
	}
	if ok, _ := r.ownerListenerCurrent(ctx, name, podIP, ownerGatewayProxyPort(slot)); !ok {
		return false, nil
	}
	// UNIT_BOUNDARY_DESCRIPTION: the move records the agent up when this pass has it running, the wake its reconcile would record, and otherwise carries over whether its own gateway was up, since its reconcile records only a wake: a moved agent with no record would read as asleep, and a turn running past the idle timeout would lose its machine. The own gateway is read here, under the same lock, so the count it carries is the one its Service would have had.
	// UNIT_BOUNDARY_DESCRIPTION: the Agent is read again under the lock, so a reclaim or a sleep since the pass read it is carried over as the agent being down rather than as this pass's wake, and the up count of a reclaimed own gateway whose scale-down failed is not.
	live, err := r.liveAgent(ctx, agent)
	if errors.Is(err, errAgentDeleted) {
		return false, err
	}
	if err != nil {
		return false, nil
	}
	held, err := r.reclaimHolds(ctx, agent, live, true)
	if err != nil {
		return false, nil
	}
	awake := running && !held
	if !awake {
		if awake, err = r.gatewayDesiredUp(ctx, name); err != nil {
			return false, nil
		}
		if held, err = r.reclaimHolds(ctx, agent, live, false); err != nil {
			return false, nil
		}
		awake = awake && !held
	}
	if err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		svc, err := r.client.CoreV1().Services(r.config.Namespace).Get(ctx, GatewayName(name), metav1.GetOptions{})
		if err != nil {
			return err
		}
		moved := retargetedGatewayService(svc, owner, slot)
		metav1.SetMetaDataAnnotation(&moved.ObjectMeta, annOwnerGatewayServed, "true")
		metav1.SetMetaDataAnnotation(&moved.ObjectMeta, annDesiredUp, strconv.FormatBool(awake))
		_, err = r.client.CoreV1().Services(r.config.Namespace).Update(ctx, moved, metav1.UpdateOptions{})
		return err
	}); err != nil {
		slog.Warn("owner gateway: moving the agent's Service failed; it keeps its own gateway", "agent", name, "owner", owner, "error", err)
		return false, nil
	}
	slog.Info("owner gateway: the agent's Service now selects its owner gateway", "agent", name, "owner", owner, "slot", slot)
	return true, nil
}

const annDesiredUp = "agent-platform.ai/desired-up"

// UNIT_BOUNDARY_DESCRIPTION: whether a vm Agent served by its owner gateway should be up. Its own gateway pod no longer scales with it, so the decision its reconcile and the idle checker make is kept on its gateway Service instead, which lives as long as the agent. ok is false for an agent its owner gateway does not serve, which keeps reading its gateway's replica count.
func desiredUpRecord(svc *corev1.Service) (up, ok bool) {
	if svc == nil || svc.Annotations[annOwnerGatewayServed] != "true" {
		return false, false
	}
	return svc.Annotations[annDesiredUp] == "true", true
}

func recordDesiredUp(ctx context.Context, kube kubernetes.Interface, namespace, name string, up bool) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		svc, err := kube.CoreV1().Services(namespace).Get(ctx, GatewayName(name), metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, served := desiredUpRecord(svc); !served || svc.Annotations[annDesiredUp] == strconv.FormatBool(up) {
			return nil
		}
		svc.Annotations[annDesiredUp] = strconv.FormatBool(up)
		_, err = kube.CoreV1().Services(namespace).Update(ctx, svc, metav1.UpdateOptions{})
		return err
	})
}

func servedDesiredUp(ctx context.Context, kube kubernetes.Interface, namespace, name string) (up, ok bool, err error) {
	svc, err := kube.CoreV1().Services(namespace).Get(ctx, GatewayName(name), metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	up, ok = desiredUpRecord(svc)
	return up, ok, nil
}

func (r *AgentReconciler) servedDesiredUp(ctx context.Context, name string) (up, ok bool, err error) {
	return servedDesiredUp(ctx, r.client, r.config.Namespace, name)
}

// UNIT_BOUNDARY_DESCRIPTION: an owner whose agents all sleep has no reconcile to carry a new owner gateway template, so the rollout sweep offers every existing owner gateway its turn, in name order, under its owner's lock. It only updates a gateway that exists, so it never brings back one the orphan sweep removed. It renders the gateway rather than only its Deployment: a template that mounts a files Secret the old layout never wrote would leave the new pod waiting for one, and an owner whose combined files are past the limit must be refused here too, so its old pod keeps the objects it mounts while its agents move back. With the flag off the same render removes a gateway none is left on, such as one whose last agent was deleted before it moved back.
func (r *AgentReconciler) rollOwnerGateways(ctx context.Context) {
	if !r.agentCacheReady() {
		slog.Info("owner gateway rollout: waiting for the agent cache before rendering, so a half-read owner is not written as an empty one")
		return
	}
	list, err := r.client.AppsV1().Deployments(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent})
	if err != nil {
		slog.Warn("owner gateway rollout: listing owner gateways failed", "error", err)
		return
	}
	// UNIT_BOUNDARY_DESCRIPTION: a teardown that waits for its pods leaves the owner gateway's NetworkPolicies after its Deployment, and after a restart, or once no agent is on that gateway any more, nothing else names the owner, so its policies name it here. Under the owner's lock a live read confirms the Deployment is gone, since a render writes the policies before the Deployment; an owner with no vm Agent left loses the rest of its gateway, and one with vm Agents is rendered as their reconcile would, which removes a gateway none is on and writes back one that is still wanted.
	owners := map[string]bool{}
	if policies, err := r.client.NetworkingV1().NetworkPolicies(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent}); err != nil {
		slog.Warn("owner gateway rollout: listing owner gateway policies failed", "error", err)
	} else {
		for i := range policies.Items {
			if owner := policies.Items[i].Labels[envoyOwnerLabel]; owner != "" {
				owners[owner] = true
			}
		}
	}
	for i := range list.Items {
		delete(owners, list.Items[i].Labels[envoyOwnerLabel])
	}
	for owner := range owners {
		lock := r.ownerLock(owner)
		lock.Lock()
		if _, err := r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, ownerGatewayName(r.config.ReleaseName, owner), metav1.GetOptions{}); k8serrors.IsNotFound(err) {
			if owned, err := r.ownerAgents(ctx, owner, true); err != nil {
				slog.Warn("owner gateway rollout: listing the agents of an owner whose gateway is being removed failed", "owner", owner, "error", err)
			} else if slices.ContainsFunc(owned, func(a *apiv1.Agent) bool {
				return a.DeletionTimestamp == nil && (!r.specFromCustomResources() || a.Spec.IsVM())
			}) {
				if _, err := r.ensureOwnerGateway(ctx, owner); err != nil {
					slog.Warn("owner gateway rollout: applying an owner gateway failed", "owner", owner, "error", err)
				}
			} else {
				r.deleteOwnerGateway(ctx, owner)
			}
		}
		lock.Unlock()
	}
	slices.SortFunc(list.Items, func(a, b appsv1.Deployment) int { return strings.Compare(a.Name, b.Name) })
	for _, dep := range list.Items {
		owner := dep.Labels[envoyOwnerLabel]
		if owner == "" || dep.DeletionTimestamp != nil {
			continue
		}
		lock := r.ownerLock(owner)
		lock.Lock()
		var err error
		_, err = r.ensureOwnerGateway(ctx, owner)
		// UNIT_BOUNDARY_DESCRIPTION: a pass of the rollout sweep forgets which owners had no legacy Secret, so one that came back — an operator's, or an older controller's before a roll forward in the same leadership — is mirrored again at the next reconcile, while a steady reconcile still adds no read.
		r.ownerLegacyFilesGone.Delete(owner)
		lock.Unlock()
		if err != nil {
			slog.Warn("owner gateway rollout: applying an owner gateway failed", "owner", owner, "error", err)
		}
	}
	r.retireOrphanOwnerFiles(ctx, list.Items)
}

// UNIT_BOUNDARY_DESCRIPTION: an owner gateway's files Secret carries copies of the owner's credentials, and it is written before the Deployment that collects it exists, so a pass that stops between the two leaves it with the runner ServiceAccount's reference; a runner collected without the gateway cleanup — the sweep that removes an unreachable one, or a pass that died — leaves it with the reference to an object that is gone. Nothing else looks for that copy, and an owner whose last Agent is gone has no reconcile left to retire it. So this pass lists the files Secrets by their labels, and removes both names of an owner whose gateway Deployment no longer exists and who has had no Agent in either store for the same grace the other orphan sweeps use, since a runner that is merely restarting reads the same way. It deletes only what still carries the controller's labels, at the UID and resource version it read, so an operator's Secret under either name stays.
func (r *AgentReconciler) retireOrphanOwnerFiles(ctx context.Context, gateways []appsv1.Deployment) {
	if err := r.assertStoreAbsorbed(ctx); err != nil {
		slog.Warn("orphan owner files: skipped, the Agent store is not the absorbed one", "error", err)
		return
	}
	listed, err := r.meta.Resource(secretsGVR).Namespace(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + ownerGatewayComponent})
	if err != nil {
		slog.Warn("orphan owner files: listing Secrets failed", "error", err)
		return
	}
	gated := map[string]bool{}
	for i := range gateways {
		if owner := gateways[i].Labels[envoyOwnerLabel]; owner != "" {
			gated[owner] = true
		}
	}
	owners := map[string]bool{}
	for i := range listed.Items {
		owner := listed.Items[i].Labels[envoyOwnerLabel]
		if owner == "" {
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: the leaf Secret of an owner gateway carries the same labels, so a candidate is one of the two Secrets the gateway's files live under, named for the owner it serves.
		if name := listed.Items[i].Name; name != ownerGatewayFilesName(r.config.ReleaseName, owner) && name != ownerGatewayName(r.config.ReleaseName, owner) {
			continue
		}
		owners[owner] = true
	}
	for owner := range owners {
		key := orphanOwnerFilesPrefix + owner
		// UNIT_BOUNDARY_DESCRIPTION: an owner whose gateway the sweep saw is not gone, and its grace must end here: leaving the key would make the next absence delete at once on this pass's timestamp.
		if gated[owner] {
			r.orphans.clear(key)
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: the pass holds the owner's lock, which a reconcile of one of the owner's agents holds while it builds its runner and renders its gateway, so a returning owner cannot create the Deployment or rewrite the files between what this reads and what it deletes.
		lock := r.ownerLock(owner)
		lock.Lock()
		r.retireOwnerFiles(ctx, owner)
		lock.Unlock()
	}
	// UNIT_BOUNDARY_DESCRIPTION: a grace only means something while its candidate is there: a key left behind after the files themselves went would time the next absence from the first one, and delete files that came back at once.
	r.orphans.prune(orphanOwnerFilesPrefix, func(owner string) bool { return owners[owner] })
}

// UNIT_BOUNDARY_DESCRIPTION: the caller holds the owner's lock. The gateway's Deployment is read again rather than taken from the sweep's list, since a reconcile may have created it after that list, and its presence ends the owner's grace as a live Agent does, so an owner that comes back and leaves again waits the whole grace over. Only an owner with neither, and with no Agent in either store, loses its files, and only after that grace.
func (r *AgentReconciler) retireOwnerFiles(ctx context.Context, owner string) {
	key := orphanOwnerFilesPrefix + owner
	ns := r.config.Namespace
	_, err := r.client.AppsV1().Deployments(ns).Get(ctx, ownerGatewayName(r.config.ReleaseName, owner), metav1.GetOptions{})
	switch {
	case err == nil:
		r.orphans.clear(key)
		return
	case !k8serrors.IsNotFound(err):
		slog.Warn("orphan owner files: reading an owner gateway's Deployment failed", "owner", owner, "error", err)
		return
	}
	agents, err := r.backend.List(ctx, labels.SelectorFromSet(labels.Set{envoyOwnerLabel: owner}))
	if err != nil {
		slog.Warn("orphan owner files: listing an owner's Agents failed", "owner", owner, "error", err)
		return
	}
	if len(agents) > 0 || r.cachedOwnerAgents(ctx, owner) > 0 {
		r.orphans.clear(key)
		return
	}
	if _, first, expired := r.orphans.check(key, r.clockNow(), orphanGrace); first || !expired {
		if first {
			slog.Info("orphan owner files: an owner's gateway is gone and it has no Agent left; its files are removed if that lasts", "owner", owner, "grace", orphanGrace)
		}
		return
	}
	secrets := r.client.CoreV1().Secrets(ns)
	complete := true
	for _, name := range []string{ownerGatewayFilesName(r.config.ReleaseName, owner), ownerGatewayName(r.config.ReleaseName, owner)} {
		found, done := deleteLabelled(ctx, name, ownerGatewayLabels(r.config.ReleaseName, owner), secrets.Get, secrets.Delete)
		complete = complete && done
		if found {
			slog.Info("orphan owner files: removed an owner gateway's files nothing collects", "secret", name, "owner", owner)
		}
	}
	if complete {
		r.orphans.clear(key)
	}
}
