package reconciler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	typedcorev1 "k8s.io/client-go/kubernetes/typed/core/v1"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

const gatewayTerminationGracePeriod int64 = 5

const (
	annGatewayCredentialsRev     = "agent-platform.ai/credentials-rev"
	annGatewayCredentialsTouched = "agent-platform.ai/credentials-touched"
	annGatewayCredentialsResync  = "agent-platform.ai/credentials-resync"
	annGatewayBootstrapRev       = "agent-platform.ai/envoy-bootstrap-rev"
	gatewayCredentialsResyncWait = 5 * time.Second
)

func GatewayName(pairKey string) string {
	return pairKey + "-gateway"
}

func BuildGatewayStatefulSet(agentName, owner string, hibernated bool, machineGatewayIP string, cfg *config.Config, ownerRef metav1.OwnerReference, credentialSecrets []corev1.Secret, l7Hosts []string, choices gatewayChoices) *appsv1.StatefulSet {
	replicas := int32(1)
	if hibernated {
		replicas = 0
	}
	revisionHistoryLimit := int32(0)

	gatewayName := GatewayName(agentName)
	labels := map[string]string{
		LabelAgent: agentName,
		LabelPair:  agentName,
		LabelRole:  RoleGateway,
	}

	volumes := envoyVolumes(agentName, cfg, credentialSecrets, l7Hosts)
	containers := []corev1.Container{envoyContainer(agentName, cfg, credentialSecrets, l7Hosts)}
	if machineGatewayIP != "" {
		containers = append(containers, machineDNSContainer(cfg, machineGatewayIP))
	}

	falseVal := false
	gracePeriod := gatewayTerminationGracePeriod

	podLabels := map[string]string{envoyOwnerLabel: owner}
	for k, v := range labels {
		podLabels[k] = v
	}

	annotations := map[string]string{
		// + leaf cert. Per-agent grain: a sibling agent's rule never
		"agent-platform.ai/envoy-secrets-rev": envoyGatewayRev(cfg, credentialSecrets, l7Hosts, choices),
	}

	podSpec := corev1.PodSpec{
		ServiceAccountName:            agentName,
		TerminationGracePeriodSeconds: &gracePeriod,
		AutomountServiceAccountToken:  &falseVal,
		EnableServiceLinks:            &falseVal,
		Containers:                    containers,
		Volumes:                       volumes,
		// UNIT_BOUNDARY_DESCRIPTION: every gateway pod of the install counts toward the spread, since each agent's StatefulSet holds one pod and a spread over its own pods would spread nothing. It only prefers a node with fewer gateways: a wake never waits for a node that keeps the spread even, and a node that cannot start pods takes fewer of them.
		TopologySpreadConstraints: []corev1.TopologySpreadConstraint{{
			MaxSkew:           1,
			TopologyKey:       corev1.LabelHostname,
			WhenUnsatisfiable: corev1.ScheduleAnyway,
			LabelSelector:     &metav1.LabelSelector{MatchLabels: map[string]string{LabelRole: RoleGateway}},
		}},
	}

	return &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{
			Name:            gatewayName,
			Namespace:       cfg.Namespace,
			Labels:          labels,
			OwnerReferences: []metav1.OwnerReference{ownerRef},
		},
		Spec: appsv1.StatefulSetSpec{
			Replicas:             &replicas,
			RevisionHistoryLimit: &revisionHistoryLimit,
			ServiceName:          gatewayName,
			Selector:             &metav1.LabelSelector{MatchLabels: labels},
			UpdateStrategy: appsv1.StatefulSetUpdateStrategy{
				Type: appsv1.RollingUpdateStatefulSetStrategyType,
				RollingUpdate: &appsv1.RollingUpdateStatefulSetStrategy{
					MaxUnavailable: new(intstr.FromInt(1)),
				},
			},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{
					Labels:      podLabels,
					Annotations: annotations,
				},
				Spec: podSpec,
			},
		},
	}
}

func BuildGatewayService(agentName string, cfg *config.Config, ownerRef metav1.OwnerReference) *corev1.Service {
	gatewayName := GatewayName(agentName)
	envoyPort := portInt32(cfg.EnvoyPort)
	selector := map[string]string{LabelPair: agentName, LabelRole: RoleGateway}
	ports := []corev1.ServicePort{{
		Name:       "proxy",
		Port:       envoyPort,
		TargetPort: intstr.FromInt32(envoyPort),
	}}
	ports = append(ports, machineGatewayServicePorts(cfg)...)
	return &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:            gatewayName,
			Namespace:       cfg.Namespace,
			Labels:          map[string]string{LabelAgent: agentName, LabelPair: agentName, LabelRole: RoleGateway},
			OwnerReferences: []metav1.OwnerReference{ownerRef},
		},
		Spec: corev1.ServiceSpec{
			Selector: selector,
			Ports:    ports,
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: Envoy reads the bootstrap from --config-path once, at start, so a changed one reaches the pod only through a restart. The template carries a digest of the bytes the ConfigMap holds, which are the rendered static configuration and none of the mounted Secret files Envoy watches.
func stampBootstrapRev(ss *appsv1.StatefulSet, bootstrap *corev1.ConfigMap) {
	sum := sha256.Sum256([]byte(bootstrap.Data["envoy.yaml"]))
	ss.Spec.Template.Annotations[annGatewayBootstrapRev] = hex.EncodeToString(sum[:8])
}

func gatewayCredentialsRev(secrets []corev1.Secret) string {
	h := sha256.New()
	for _, s := range secrets {
		if gatewayMountsSecret(s) {
			fmt.Fprintf(h, "%s@%s\n", s.Name, s.ResourceVersion)
		}
	}
	return hex.EncodeToString(h.Sum(nil)[:8])
}

// UNIT_BOUNDARY_DESCRIPTION: a credential rewritten in place reaches the gateway's mounted files only when the kubelet next syncs the pod, which on its own is the periodic sync about a minute later. Any change to a pod's annotations makes the kubelet sync it at once and refresh its Secret volumes, so the gateway pod carries the resource versions of the credential Secrets it mounts, and a rotation changes them. The pod's spec and its StatefulSet's template stay as they are, so nothing restarts.
func (r *AgentReconciler) refreshGatewayCredentials(ctx context.Context, ssName string, secrets []corev1.Secret, now time.Time) (time.Duration, error) {
	pod, err := r.readPod(ctx, ssName)
	if err != nil || pod == nil || pod.DeletionTimestamp != nil {
		return 0, err
	}
	return r.nudgeCredentialSync(ctx, pod, gatewayCredentialsRev(secrets), now)
}

// UNIT_BOUNDARY_DESCRIPTION: the kubelet refreshes a Secret volume from its own copy of the Secret, which a watch keeps current, so the sync one annotation change causes can come before that copy has the new version, and the old value then stays until the periodic sync. So a gateway pod is synced twice for each revision: once when the revision changes, and once more a few seconds later, by a second annotation, when the kubelet's copy has caught up. A pod that carries no revision yet mounted its Secrets when it started, so it takes both at once and needs no second sync. The first change also records when it was made, so the second waits the same time after a controller restart, and the returned delay is when to come back for it. A revision both changes have seen writes nothing, so the pod updates this causes do not loop the reconcile.
func (r *AgentReconciler) nudgeCredentialSync(ctx context.Context, pod *corev1.Pod, rev string, now time.Time) (time.Duration, error) {
	var annotations map[string]string
	var recheck time.Duration
	switch {
	case pod.Annotations[annGatewayCredentialsRev] == "":
		annotations = map[string]string{annGatewayCredentialsRev: rev, annGatewayCredentialsResync: rev}
	case pod.Annotations[annGatewayCredentialsRev] != rev:
		annotations = map[string]string{annGatewayCredentialsRev: rev, annGatewayCredentialsTouched: now.UTC().Format(time.RFC3339Nano)}
		recheck = gatewayCredentialsResyncWait
	case pod.Annotations[annGatewayCredentialsResync] != rev:
		touched, _ := time.Parse(time.RFC3339Nano, pod.Annotations[annGatewayCredentialsTouched])
		if wait := touched.Add(gatewayCredentialsResyncWait).Sub(now); wait > 0 {
			return wait, nil
		}
		annotations = map[string]string{annGatewayCredentialsResync: rev}
	default:
		return 0, nil
	}
	patch, err := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": annotations}})
	if err != nil {
		return 0, err
	}
	if _, err := r.client.CoreV1().Pods(pod.Namespace).Patch(ctx, pod.Name, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return 0, err
	}
	return recheck, nil
}

func ensureGatewayService(ctx context.Context, client kubernetes.Interface, desired *corev1.Service, _, _ string, adopt bool) (*corev1.Service, error) {
	cli := client.CoreV1().Services(desired.Namespace)

	existing, err := cli.Get(ctx, desired.Name, metav1.GetOptions{})
	switch {
	case k8serrors.IsNotFound(err):
	case err != nil:
		return nil, fmt.Errorf("getting gateway Service: %w", err)
	default:
		return syncGatewayServicePorts(ctx, cli, existing, desired, adopt)
	}

	created, err := cli.Create(ctx, desired, metav1.CreateOptions{})
	if err != nil {
		return nil, fmt.Errorf("creating gateway Service: %w", err)
	}
	return created, nil
}

// UNIT_BOUNDARY_DESCRIPTION: an existing gateway Service keeps its ClusterIP, which a machine's allowlist and resolver both name, so only its ports and selector are brought to what is desired — a vm Agent cut over to its owner gateway selects that pod on its own ports — an Agent that moves to the vm Backend, or a gateway created before machines reached it transparently, gains the transparent ports in place.
func syncGatewayServicePorts(ctx context.Context, cli typedcorev1.ServiceInterface, existing, desired *corev1.Service, adopt bool) (*corev1.Service, error) {
	ownerAdopted := false
	if adopt && len(desired.OwnerReferences) > 0 &&
		!slices.ContainsFunc(existing.OwnerReferences, func(ref metav1.OwnerReference) bool { return ref.UID == desired.OwnerReferences[0].UID }) {
		ownerAdopted = true
	}
	if !ownerAdopted && sameServicePorts(existing.Spec.Ports, desired.Spec.Ports) && maps.Equal(existing.Spec.Selector, desired.Spec.Selector) {
		return existing, nil
	}
	updated := existing.DeepCopy()
	updated.Spec.Ports = desired.Spec.Ports
	updated.Spec.Selector = desired.Spec.Selector
	if ownerAdopted {
		updated.OwnerReferences = adoptOwnerRefs(existing.OwnerReferences, desired.OwnerReferences[0])
	}
	out, err := cli.Update(ctx, updated, metav1.UpdateOptions{})
	if err != nil {
		return nil, fmt.Errorf("updating gateway Service ports: %w", err)
	}
	return out, nil
}

func sameServicePorts(have, want []corev1.ServicePort) bool {
	if len(have) != len(want) {
		return false
	}
	key := func(p corev1.ServicePort) string {
		proto := p.Protocol
		if proto == "" {
			proto = corev1.ProtocolTCP
		}
		return fmt.Sprintf("%s/%s/%d/%s", p.Name, proto, p.Port, p.TargetPort.String())
	}
	seen := map[string]bool{}
	for _, p := range have {
		seen[key(p)] = true
	}
	for _, p := range want {
		if !seen[key(p)] {
			return false
		}
	}
	return true
}
