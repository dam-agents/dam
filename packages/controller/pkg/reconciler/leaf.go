package reconciler

import (
	"slices"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

const (
	envoyLeafSecretSuffix = "-envoy-tls"
	labelEnvoyLeaf        = "agent-platform.ai/envoy-leaf"
)

type Certificate struct {
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              CertificateSpec `json:"spec"`
	Status            struct{}        `json:"status"`
}

type CertificateSpec struct {
	DNSNames       []string                   `json:"dnsNames,omitempty"`
	SecretName     string                     `json:"secretName"`
	SecretTemplate *CertificateSecretTemplate `json:"secretTemplate,omitempty"`
	IssuerRef      IssuerReference            `json:"issuerRef"`
	Usages         []string                   `json:"usages,omitempty"`
	PrivateKey     *CertificatePrivateKey     `json:"privateKey,omitempty"`
}

type CertificateSecretTemplate struct {
	Labels map[string]string `json:"labels,omitempty"`
}

type IssuerReference struct {
	Name  string `json:"name"`
	Kind  string `json:"kind,omitempty"`
	Group string `json:"group,omitempty"`
}

type CertificatePrivateKey struct {
	Algorithm string `json:"algorithm,omitempty"`
	Size      int    `json:"size,omitempty"`
}

func EnvoyLeafSecretName(instanceName string) string {
	return instanceName + envoyLeafSecretSuffix
}

func buildCertificate(name, namespace, issuer string, labels map[string]string, ownerRefs []metav1.OwnerReference, dnsNames, usages []string) *Certificate {
	return &Certificate{
		ObjectMeta: metav1.ObjectMeta{
			Name:            name,
			Namespace:       namespace,
			Labels:          labels,
			OwnerReferences: ownerRefs,
		},
		Spec: CertificateSpec{
			SecretName:     name,
			SecretTemplate: &CertificateSecretTemplate{Labels: labels},
			DNSNames:       dnsNames,
			Usages:         usages,
			IssuerRef: IssuerReference{
				Name:  issuer,
				Kind:  "ClusterIssuer",
				Group: "cert-manager.io",
			},
			PrivateKey: &CertificatePrivateKey{
				Algorithm: "ECDSA",
				Size:      256,
			},
		},
	}
}

func leafCertificateHosts(placeholderPrefix string, cfg *config.Config, chainSets ...[]envoyHostChain) []string {
	var hosts []string
	for _, chains := range chainSets {
		for _, c := range chains {
			if !slices.Contains(hosts, c.Host) {
				hosts = append(hosts, c.Host)
			}
		}
	}
	if cfg.TelemetryEnabled() && !slices.Contains(hosts, cfg.TelemetryCollectorHost) {
		hosts = append(hosts, cfg.TelemetryCollectorHost)
	}
	slices.Sort(hosts)
	if len(hosts) == 0 {
		hosts = []string{placeholderPrefix + ".mitm-placeholder.invalid"}
	}
	return hosts
}

func BuildEnvoyLeafCertificate(instanceName string, cfg *config.Config, ownerRef metav1.OwnerReference, secrets []corev1.Secret, l7Hosts []string) *Certificate {
	hosts := leafCertificateHosts(instanceName, cfg, chainsFromSecrets(secrets, l7Hosts))
	labels := map[string]string{LabelAgent: instanceName, labelEnvoyLeaf: instanceName}
	return buildCertificate(EnvoyLeafSecretName(instanceName), cfg.Namespace, cfg.EnvoyMitmCAIssuer, labels, []metav1.OwnerReference{ownerRef}, hosts, nil)
}
