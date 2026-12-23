package reconciler

import (
	"context"
	"fmt"
	"log/slog"
	"maps"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

const annOwnerCredentialsHash = "agent-platform.ai/credentials-hash"

func ownerGatewayName(release, owner string) string {
	return fmt.Sprintf("%s-gateway-%s", release, runnerSuffix(owner))
}

// UNIT_BOUNDARY_DESCRIPTION: the Secret the owner gateway's pods mount. Only a controller that renders gateways dialling the shared ext-authz Service writes this name; the owner gateway's own name was the files Secret of controllers before it and survives only as a mirror until no pod mounts it.
func ownerGatewayFilesName(release, owner string) string {
	return ownerGatewayName(release, owner) + "-files"
}

func ownerGatewayLabels(release, owner string) map[string]string {
	return map[string]string{
		"app.kubernetes.io/component": ownerGatewayComponent,
		"app.kubernetes.io/name":      "platform",
		"app.kubernetes.io/instance":  release,
		envoyOwnerLabel:               owner,
		LabelRole:                     RoleGateway,
	}
}

const (
	ownerGatewayComponent  = "owner-gateway"
	ownerGatewayLeafSuffix = "-leaf"
)

// UNIT_BOUNDARY_DESCRIPTION: the label selector of every owner gateway's Deployment, which the controller watches to reconcile an owner's agents when a gateway pod's readiness changes.
const OwnerGatewaySelector = "app.kubernetes.io/component=" + ownerGatewayComponent

type ownerLeafAgent struct {
	Secrets []corev1.Secret
	L7Hosts []string
}

// UNIT_BOUNDARY_DESCRIPTION: one leaf certificate for the owner gateway, naming every host any of its agents intercepts. A machine trusts the platform CA for every name anyway, so one leaf per owner gives a guest nothing a per-agent leaf did not. A new host re-issues it, and Envoy reads the new files through its watched directory without a restart.
func buildOwnerLeafCertificate(owner string, cfg *config.Config, agents []ownerLeafAgent, ownerRefs []metav1.OwnerReference) *Certificate {
	name := ownerGatewayName(cfg.ReleaseName, owner)
	chainSets := make([][]envoyHostChain, 0, len(agents))
	for _, a := range agents {
		chainSets = append(chainSets, chainsFromSecrets(a.Secrets, a.L7Hosts))
	}
	hosts := leafCertificateHosts(name, cfg, chainSets...)
	return buildCertificate(name+ownerGatewayLeafSuffix, cfg.Namespace, cfg.EnvoyMitmCAIssuer, ownerGatewayLabels(cfg.ReleaseName, owner), ownerRefs, hosts, nil)
}

// UNIT_BOUNDARY_DESCRIPTION: writes the owner gateway's files only when what it mounts changed, and logs counts, never a value. Its content hash is an annotation over the credential keys alone, which is what a pod's credential sync is nudged by, so a listener change never asks for one.
func (r *AgentReconciler) applyOwnerGatewayFiles(ctx context.Context, desired *corev1.Secret) error {
	change, err := applyResource(ctx, r.client.CoreV1().Secrets(desired.Namespace), desired.Name, desired, func(existing *corev1.Secret) (*corev1.Secret, bool, error) {
		// UNIT_BOUNDARY_DESCRIPTION: the annotations are part of what this object means: the repair state lives in one of them, so a write that changes only that must still reach the cluster, or the state adopted in memory would be a state the Secret never carried.
		if equality.Semantic.DeepEqual(existing.Data, desired.Data) && equality.Semantic.DeepEqual(existing.OwnerReferences, desired.OwnerReferences) && maps.Equal(existing.Labels, desired.Labels) && maps.Equal(existing.Annotations, desired.Annotations) {
			return nil, false, nil
		}
		desired.ResourceVersion = existing.ResourceVersion
		return desired, true, nil
	}, nil)
	if err != nil {
		return err
	}
	switch change {
	case resourceCreated:
		slog.Info("owner gateway: wrote its files", "secret", desired.Name, "keys", len(desired.Data))
	case resourceUpdated:
		slog.Info("owner gateway: rewrote its files", "secret", desired.Name, "keys", len(desired.Data))
	}
	return nil
}
