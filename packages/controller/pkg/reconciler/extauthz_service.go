package reconciler

import (
	"context"
	"maps"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

func BuildExtAuthzService(agentName string, cfg *config.Config) *corev1.Service {
	extAuthzPort := portInt32(cfg.ExtAuthzPort)
	return &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      cfg.ExtAuthzServiceName(agentName),
			Namespace: cfg.ReleaseNamespace,
			Labels: map[string]string{
				LabelAgent:                     agentName,
				"app.kubernetes.io/component":  "apiserver",
				"app.kubernetes.io/managed-by": "platform-controller",
			},
		},
		Spec: corev1.ServiceSpec{
			Type: corev1.ServiceTypeClusterIP,
			Selector: map[string]string{
				"app.kubernetes.io/component": "apiserver",
				"app.kubernetes.io/instance":  cfg.APIServerInstanceLabel,
			},
			Ports: []corev1.ServicePort{{
				Name:        "ext-authz",
				Port:        extAuthzPort,
				TargetPort:  intstr.FromString("ext-authz"),
				Protocol:    corev1.ProtocolTCP,
				AppProtocol: new("grpc"),
			}},
		},
	}
}

func (r *AgentReconciler) applyExtAuthzService(ctx context.Context, desired *corev1.Service) error {
	_, err := applyResource(ctx, r.client.CoreV1().Services(desired.Namespace), desired.Name, desired, func(existing *corev1.Service) (*corev1.Service, bool, error) {
		if existing.Spec.Type == desired.Spec.Type && maps.Equal(existing.Spec.Selector, desired.Spec.Selector) &&
			len(desired.Spec.Ports) == len(existing.Spec.Ports) && equality.Semantic.DeepDerivative(desired.Spec.Ports, existing.Spec.Ports) && objectMetaCurrent(existing.ObjectMeta, desired.ObjectMeta) {
			return nil, false, nil
		}
		desired.Spec.ClusterIP = existing.Spec.ClusterIP
		desired.ResourceVersion = existing.ResourceVersion
		return desired, true, nil
	}, nil)
	return err
}
