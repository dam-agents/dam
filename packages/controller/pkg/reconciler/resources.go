package reconciler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net"
	"net/url"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/tools/cache"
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

// UNIT_BOUNDARY_DESCRIPTION: a steady reconcile of a running vm agent compared each of its small children — its ServiceAccount, Service, NetworkPolicies, Certificates and envoy bootstrap ConfigMap — against a live GET, ten calls the fleet size multiplies. `cached` answers that comparison from an informer's cache instead, so `sync` finding nothing to do costs no call; everything else — a kind absent from the cache, a cached copy `sync` would change, the cache not wired at all — takes the live path below exactly as before, so every Create and Update is still sent from a live read. What the write returns is recorded in the cache, so a desired value that reverts before the informer has seen the write is compared against what the cluster holds rather than the informer's older copy.
func applyResource[T runtime.Object](
	ctx context.Context,
	cli resourceClient[T],
	name string,
	desired T,
	sync func(existing T) (T, bool, error),
	cached *cachedChild[T],
) (resourceChange, error) {
	if cached != nil {
		if existing, hit := cached.get(name); hit {
			if sync == nil {
				return resourceUnchanged, nil
			}
			if _, changed, err := sync(existing); err == nil && !changed {
				return resourceUnchanged, nil
			}
		}
	}
	var change resourceChange
	createRaced := false
	err := retry.OnError(retry.DefaultRetry, func(err error) bool {
		return k8serrors.IsConflict(err) || (createRaced && k8serrors.IsAlreadyExists(err))
	}, func() error {
		change = resourceUnchanged
		createRaced = false
		existing, err := cli.Get(ctx, name, metav1.GetOptions{})
		if k8serrors.IsNotFound(err) {
			// UNIT_BOUNDARY_DESCRIPTION: a `sync` that compared a cached copy may have stamped that copy's resourceVersion onto `desired`, and the API server refuses a Create that carries one — which is exactly this case, an object deleted after the cache read.
			if m, accessErr := meta.Accessor(desired); accessErr == nil {
				m.SetResourceVersion("")
			}
			created, err := cli.Create(ctx, desired, metav1.CreateOptions{})
			if err != nil {
				createRaced = k8serrors.IsAlreadyExists(err)
				return err
			}
			if cached != nil {
				cached.wrote(created)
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
		updated, err := cli.Update(ctx, next, metav1.UpdateOptions{})
		if err != nil {
			return err
		}
		if cached != nil {
			cached.wrote(updated)
		}
		change = resourceUpdated
		return nil
	})
	return change, err
}

// UNIT_BOUNDARY_DESCRIPTION: the cached view `applyResource` compares against, and the record of what it wrote. Both are optional: a reconciler built without the cache — the tests, and every kind left out of it — reads live.
type cachedChild[T runtime.Object] struct {
	get   func(name string) (T, bool)
	wrote func(obj T)
}

// UNIT_BOUNDARY_DESCRIPTION: one child kind's cache: an informer's store wrapped so a reconcile reads its own writes, and the names this controller deleted itself, which the informer keeps holding until its own delete event arrives.
type childObjects[T runtime.Object] struct {
	writes  cache.MutationCache
	mu      sync.Mutex
	deleted map[string]time.Time
}

// UNIT_BOUNDARY_DESCRIPTION: the cache of one child kind, or nil where the reconciler has none.
func newChildObjects[T runtime.Object](informer cache.SharedIndexInformer) *childObjects[T] {
	if informer == nil {
		return nil
	}
	return &childObjects[T]{writes: readsOwnWrites(informer), deleted: map[string]time.Time{}}
}

// UNIT_BOUNDARY_DESCRIPTION: the view `applyResource` reads for one namespace. The lookup hands back a deep copy, since `sync` may change the object it is given and the informer's copy is shared with every other reconcile, and a read the cache cannot answer is a miss, so the caller takes the live path.
func (c *childObjects[T]) view(namespace string) *cachedChild[T] {
	if c == nil {
		return nil
	}
	return &cachedChild[T]{
		get:   func(name string) (T, bool) { return c.get(namespace, name) },
		wrote: c.wrote,
	}
}

func (c *childObjects[T]) get(namespace, name string) (T, bool) {
	var none T
	key := namespace + "/" + name
	if c.deletedSince(key) {
		return none, false
	}
	obj, ok, err := c.writes.GetByKey(key)
	if err != nil || !ok {
		return none, false
	}
	return obj.(T).DeepCopyObject().(T), true
}

func (c *childObjects[T]) wrote(obj T) { c.writes.Mutation(obj.DeepCopyObject()) }

// UNIT_BOUNDARY_DESCRIPTION: a delete this controller made itself, told to its cache: the informer still holds the object for as long as its own delete event takes, and a cache that answered with it would skip the create that puts it back — a runner rebuilt for its owner a moment after the sweep removed the old one would start without the NetworkPolicy that gates who reaches its machine API.
func (c *childObjects[T]) forgot(namespace, name string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for key, at := range c.deleted {
		if time.Since(at) >= childForgottenTTL {
			delete(c.deleted, key)
		}
	}
	c.deleted[namespace+"/"+name] = time.Now()
}

func (c *childObjects[T]) deletedSince(key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	at, ok := c.deleted[key]
	if !ok {
		return false
	}
	if time.Since(at) >= childForgottenTTL {
		delete(c.deleted, key)
		return false
	}
	return true
}

// UNIT_BOUNDARY_DESCRIPTION: how long a name this controller deleted stays a miss: the same minute a write of its own answers for, which is how long the informer may still hold what the delete removed.
const childForgottenTTL = time.Minute

// UNIT_BOUNDARY_DESCRIPTION: what a digested ConfigMap value starts with, so the digest of a digest is the digest, not a digest of it: client-go applies the informer's transform twice to what a watch-list hands over.
const configMapDigestPrefix = "sha256:"

// UNIT_BOUNDARY_DESCRIPTION: the envoy bootstrap ConfigMap carries the rendered Envoy YAML — tens of kilobytes per agent — and the controller would hold every agent's copy in memory only to decide whether it changed. The informer keeps a digest of each value instead, which is all `applyConfigMap` compares, and a matching digest is what tells the reconcile the live object already holds exactly what it rendered. Nothing ever writes a digested ConfigMap: a digest that matches means there is nothing to write, and anything else reads the live object. Annotations and BinaryData are dropped with it, since a `kubectl apply` annotation would hold the whole YAML and the reconcile compares neither. The transform runs twice over the same object on a watch-list startup, so a value that already carries the digest prefix is left as it is.
func DigestConfigMapData(obj interface{}) (interface{}, error) {
	if cm, ok := obj.(*corev1.ConfigMap); ok {
		digestConfigMap(cm)
	}
	return obj, nil
}

// UNIT_BOUNDARY_DESCRIPTION: what the ConfigMap cache holds of one object: a digest per value, and nothing else that could carry the render. Idempotent, since the cache and the write that fills it both pass an object through it.
func digestConfigMap(cm *corev1.ConfigMap) {
	cm.ManagedFields, cm.Annotations, cm.BinaryData = nil, nil, nil
	digests := make(map[string]string, len(cm.Data))
	for k, v := range cm.Data {
		digests[k] = valueDigest(v)
	}
	cm.Data = digests
}

func valueDigest(value string) string {
	if isValueDigest(value) {
		return value
	}
	sum := sha256.Sum256([]byte(value))
	return configMapDigestPrefix + hex.EncodeToString(sum[:])
}

// UNIT_BOUNDARY_DESCRIPTION: whether a value is already a digest, and so must not be digested again: the prefix, then exactly the characters `valueDigest` writes. A value that merely starts with the prefix is a value, since a render may carry one.
func isValueDigest(value string) bool {
	digest, ok := strings.CutPrefix(value, configMapDigestPrefix)
	if !ok || len(digest) != sha256.Size*2 {
		return false
	}
	for _, c := range digest {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// UNIT_BOUNDARY_DESCRIPTION: whether a digested ConfigMap holds the desired data: every key the render wrote, at the digest of what it rendered, and no other key. Anything less is a miss, since a key the cache does not have is one it cannot say is current.
func sameConfigMapData(digested, desired map[string]string) bool {
	if len(digested) != len(desired) {
		return false
	}
	for k, want := range desired {
		if have, ok := digested[k]; !ok || have != valueDigest(want) {
			return false
		}
	}
	return true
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
	env := []corev1.EnvVar{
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
	if port := appsRelayPort(cfg.EnvironmentsURL); port != "" {
		env = append(env, corev1.EnvVar{Name: appsRelayPortEnv, Value: port})
	}
	return env
}

const appsRelayPortEnv = "PLATFORM_APPS_RELAY_PORT"

/* UNIT_BOUNDARY_DESCRIPTION: the port an agent's machine relays to its gateway, or none. Where App addresses are plain HTTP under `.localhost`, as on a local install and in an install inside an App, every such name means the machine that asks: a tool or a browser there would look for the App on its own loopback and never reach the gateway, which holds the route to the App gate and the Agent's key. So the machine listens on that port of its loopback and hands each connection to the gateway. Any other address needs none, since its name already leaves the machine through the gateway. */
func appsRelayPort(template string) string {
	u, err := url.Parse(strings.ReplaceAll(template, "{host}", "app"))
	if err != nil || u.Scheme != "http" {
		return ""
	}
	if host := u.Hostname(); host != "localhost" && !strings.HasSuffix(host, ".localhost") {
		return ""
	}
	if port := u.Port(); port != "" {
		return port
	}
	return "80"
}

const (
	requireConnectionAddressEnv = "PLATFORM_REQUIRE_CONNECTION_ADDRESS"
	environmentOfEnv            = "PLATFORM_ENVIRONMENT_OF"
	linkFromEnv                 = "PLATFORM_LINK_FROM"
	restrictedEnv               = "PLATFORM_RESTRICTED"
)

// UNIT_BOUNDARY_DESCRIPTION: the Agent that launched this one, as its machine's env carries it: the one its spec names, or, for an Environment created before linkFrom existed, its owning Agent. It is kept as it was written so no machine's env changes; nothing admits a link by it.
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
