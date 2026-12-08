package reconciler

import (
	"context"
	"fmt"
	"net"
	"strings"

	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/util/retry"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

// UNIT_BOUNDARY_DESCRIPTION: the agent home. platform-init, which is Rust and runs inside the guest, bind-mounts the machine's disk here, so the path is stated in the vm runner's contract fixtures and a test here holds this constant to them, because nothing else would notice the two drifting.
const agentHomeDir = "/home/agent"

func portInt32(p int) int32 {
	if p < 0 || p > 65535 {
		panic(fmt.Sprintf("port out of range: %d (must be 0..65535)", p))
	}
	return int32(p)
}

const (
	LabelAgent  = "agent-platform.ai/agent"
	LabelPair   = "agent-platform.ai/pair"
	LabelRole   = "agent-platform.ai/role"
	RoleAgent   = "agent"
	RoleGateway = "gateway"
)

const (
	annRollRev             = apiv1.AnnRollRev
	annStatefulSetTemplate = "agent-platform.ai/statefulset-template"
)

// UNIT_BOUNDARY_DESCRIPTION: an Agent's secretRef names a Secret by name alone, in the namespace that also holds every other owner's credentials, the runners' tokens and the gateways' keys, and every key of it lands in the machine's environment. So only a Secret carrying the Agent's own owner label is honoured, and never one the platform manages — the credential and pull Secrets the api-server writes carry the managed-by label, and a runner's token and certificate, and an owner gateway's credentials and leaf, their component — because those are meant for everything except the agent. The refusal names the label to add rather than the Secret's contents, so an operator's Secret that predates the rule is one label away from working.
func (r *AgentReconciler) ownedSecretRef(ctx context.Context, agent *apiv1.Agent) (*corev1.Secret, error) {
	name := agent.Spec.SecretRef
	if name == "" {
		return nil, nil
	}
	sec, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("reading secretRef %s: %w", name, err)
	}
	owner := agent.Labels[envoyOwnerLabel]
	if owner == "" || sec.Labels[envoyOwnerLabel] != owner {
		return nil, secretRefRefused(fmt.Sprintf("secretRef %s does not carry this agent's owner label (%s), so its keys are not given to the agent; label the Secret with its owner to use it", name, envoyOwnerLabel))
	}
	if component := sec.Labels["app.kubernetes.io/component"]; hasLabel(sec.Labels, envoyManagedByLabel) || component == vmRunnerComponent || (component == ownerGatewayComponent && sec.Labels[LabelRole] == RoleGateway) {
		return nil, secretRefRefused(fmt.Sprintf("secretRef %s is a Secret the platform manages, which is never given to an agent", name))
	}
	return sec, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether a Secret carries a label at all, whatever its value: the platform's managed-by marker refuses a Secret by being there, and Kubernetes allows it empty.
func hasLabel(labels map[string]string, name string) bool {
	_, ok := labels[name]
	return ok
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent's imagePullSecretRef names a Secret by name alone, in the namespace that also holds every other owner's credentials, and the runner fetches the image with what it holds. So it is used only when the Secret belongs to no owner — the install's own, which the chart renders for a harness template and an operator may name — or to this Agent's owner, which is where the api-server writes the one it makes for a private-registry credential. A Secret carrying another owner's label is that person's credential: it is left out with a warning, so the fetch falls back to the install's defaults or fails as a refused credential would, and a stop still reaches the machine.
func pullSecretUsableBy(sec *corev1.Secret, owner string) bool {
	labelled, hasLabel := sec.Labels[envoyOwnerLabel]
	return !hasLabel || labelled == owner
}

// UNIT_BOUNDARY_DESCRIPTION: a secretRef the agent may not have, as against one that could not be read. A refusal is final for the Secret as it stands, so the agent is rendered without it — which also takes it off an agent that already had it — and the reconcile reports it; a read that failed is retried instead.
type secretRefRefused string

func (e secretRefRefused) Error() string { return string(e) }

type resourceClient[T any] interface {
	Get(ctx context.Context, name string, opts metav1.GetOptions) (T, error)
	Create(ctx context.Context, obj T, opts metav1.CreateOptions) (T, error)
	Update(ctx context.Context, obj T, opts metav1.UpdateOptions) (T, error)
}

type resourceChange int

const (
	resourceUnchanged resourceChange = iota
	resourceCreated
	resourceUpdated
)

func applyResource[T any](
	ctx context.Context,
	cli resourceClient[T],
	name string,
	desired T,
	sync func(existing T) (T, bool, error),
) (resourceChange, error) {
	var change resourceChange
	createRaced := false
	err := retry.OnError(retry.DefaultRetry, func(err error) bool {
		return k8serrors.IsConflict(err) || (createRaced && k8serrors.IsAlreadyExists(err))
	}, func() error {
		change = resourceUnchanged
		createRaced = false
		existing, err := cli.Get(ctx, name, metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			if _, err = cli.Create(ctx, desired, metav1.CreateOptions{}); err != nil {
				createRaced = k8serrors.IsAlreadyExists(err)
				return err
			}
			change = resourceCreated
			return nil
		}
		if err != nil {
			return err
		}
		if sync == nil {
			return nil
		}
		next, changed, err := sync(existing)
		if err != nil || !changed {
			return err
		}
		if _, err = cli.Update(ctx, next, metav1.UpdateOptions{}); err != nil {
			return err
		}
		change = resourceUpdated
		return nil
	})
	return change, err
}

type unstructuredClient struct{ dynamic.ResourceInterface }

func (c unstructuredClient) Get(ctx context.Context, name string, opts metav1.GetOptions) (*unstructured.Unstructured, error) {
	return c.ResourceInterface.Get(ctx, name, opts)
}

func (c unstructuredClient) Create(ctx context.Context, obj *unstructured.Unstructured, opts metav1.CreateOptions) (*unstructured.Unstructured, error) {
	return c.ResourceInterface.Create(ctx, obj, opts)
}

func (c unstructuredClient) Update(ctx context.Context, obj *unstructured.Unstructured, opts metav1.UpdateOptions) (*unstructured.Unstructured, error) {
	return c.ResourceInterface.Update(ctx, obj, opts)
}

func agentProxyAddr(cfg *config.Config, gatewayClusterIP string) string {
	return fmt.Sprintf("http://%s:%d", gatewayClusterIP, cfg.EnvoyPort)
}

func agentPlatformEnv(name string, cfg *config.Config, agentHome, proxyAddr string) []corev1.EnvVar {
	proxyHost, proxyPort := strings.TrimPrefix(proxyAddr, "http://"), "80"
	if h, p, err := net.SplitHostPort(proxyHost); err == nil {
		proxyHost, proxyPort = h, p
	}
	javaToolOptions := fmt.Sprintf(
		"-Duser.home=%s -Dhttp.proxyHost=%s -Dhttp.proxyPort=%s -Dhttps.proxyHost=%s -Dhttps.proxyPort=%s",
		agentHome, proxyHost, proxyPort, proxyHost, proxyPort,
	)
	return []corev1.EnvVar{
		{Name: "JAVA_TOOL_OPTIONS", Value: javaToolOptions},
		{Name: "HTTPS_PROXY", Value: proxyAddr},
		{Name: "HTTP_PROXY", Value: proxyAddr},
		{Name: "https_proxy", Value: proxyAddr},
		{Name: "http_proxy", Value: proxyAddr},
		{Name: "NODE_EXTRA_CA_CERTS", Value: "/etc/platform/ca/ca.crt"},
		{Name: "NODE_USE_SYSTEM_CA", Value: "1"},
		{Name: "SSL_CERT_DIR", Value: "/etc/platform/ca"},
		{Name: "NODE_USE_ENV_PROXY", Value: "1"},
		{Name: "GIT_HTTP_PROXY_AUTHMETHOD", Value: "basic"},
		{Name: "NO_PROXY", Value: "localhost,127.0.0.1,::1"},
		{Name: "no_proxy", Value: "localhost,127.0.0.1,::1"},
		{Name: "PLATFORM_AGENT_ID", Value: name},
		{Name: "API_SERVER_URL", Value: fmt.Sprintf("http://%s:%d", cfg.HarnessHost(), cfg.HarnessServerPort)},
		{Name: "HOME", Value: agentHome},
		{Name: "PLATFORM_MCP_URL", Value: fmt.Sprintf("%s/api/agents/%s/mcp", cfg.HarnessServerURL, name)},
	}
}

const (
	requireConnectionAddressEnv = "PLATFORM_REQUIRE_CONNECTION_ADDRESS"
	environmentOfEnv            = "PLATFORM_ENVIRONMENT_OF"
	linkFromEnv                 = "PLATFORM_LINK_FROM"
)

// UNIT_BOUNDARY_DESCRIPTION: the one Agent that may open the link into this Agent's machine: the one its spec names, or, for an Environment created before linkFrom existed, its owning Agent.
func linkFrom(spec *apiv1.AgentSpec) string {
	if spec.LinkFrom != "" {
		return spec.LinkFrom
	}
	return spec.EnvironmentOf
}

func requireConnectionAddressValue(spec *apiv1.AgentSpec) string {
	if spec.RequireConnectionAddress {
		return "true"
	}
	return "false"
}
func resolveSpecMounts(agentSpec *apiv1.AgentSpec, defaults config.HarnessTemplateDefaults) []apiv1.Mount {
	if len(agentSpec.Mounts) > 0 {
		return agentSpec.Mounts
	}
	var out []apiv1.Mount
	for _, m := range defaults.Mounts {
		out = append(out, apiv1.Mount{Path: m.Path, Persist: m.Persist, Size: m.Size})
	}
	return out
}
