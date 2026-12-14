package reconciler

import (
	"context"
	"fmt"
	"slices"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

func BuildServiceAccount(agentName string, cfg *config.Config, ownerRef metav1.OwnerReference) *corev1.ServiceAccount {
	falseVal := false
	return &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{
			Name:      agentName,
			Namespace: cfg.Namespace,
			Labels: map[string]string{
				LabelAgent:                     agentName,
				"agent-platform.ai/managed-by": "platform",
			},
			OwnerReferences: []metav1.OwnerReference{ownerRef},
		},
		AutomountServiceAccountToken: &falseVal,
	}
}

func (r *AgentReconciler) ensureServiceAccount(ctx context.Context, agentName string, ownerRef metav1.OwnerReference) error {
	desired := BuildServiceAccount(agentName, r.config, ownerRef)
	cached := r.agentAccountCache.view(desired.Namespace)
	_, err := applyResource(ctx, r.client.CoreV1().ServiceAccounts(desired.Namespace), desired.Name, desired, func(existing *corev1.ServiceAccount) (*corev1.ServiceAccount, bool, error) {
		changed := false
		if existing.Labels == nil {
			existing.Labels = map[string]string{}
		}
		for k, v := range desired.Labels {
			if existing.Labels[k] != v {
				existing.Labels[k] = v
				changed = true
			}
		}
		if !slices.ContainsFunc(existing.OwnerReferences, func(ref metav1.OwnerReference) bool { return ref.UID == desired.OwnerReferences[0].UID }) {
			if r.anchors {
				existing.OwnerReferences = adoptOwnerRefs(existing.OwnerReferences, desired.OwnerReferences[0])
			} else {
				existing.OwnerReferences = append(existing.OwnerReferences, desired.OwnerReferences[0])
			}
			changed = true
		}
		if existing.AutomountServiceAccountToken == nil ||
			*existing.AutomountServiceAccountToken != *desired.AutomountServiceAccountToken {
			existing.AutomountServiceAccountToken = desired.AutomountServiceAccountToken
			changed = true
		}
		return existing, changed, nil
	}, cached)
	if err != nil {
		return fmt.Errorf("applying serviceaccount: %w", err)
	}
	return nil
}
