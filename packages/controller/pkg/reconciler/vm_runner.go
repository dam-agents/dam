package reconciler

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// UNIT_BOUNDARY_DESCRIPTION: one claim, three directories, each its own mount. Two of them live and die with the claim — the machine disks under disks/ are an owner's agents, the bookkeeping under machines/ is rebuilt from the cluster after a pod restart — and what earns images/ a mount of its own is that it is often not on this claim at all: the install may put the cache on a node directory every runner there shares, or on a read-only host directory of staged images. Mounting it explicitly even when it does fall back here keeps the layout one shape instead of a directory that is sometimes a volume, which is what mounting the parent and nesting the cache inside it would give.
const (
	vmRunnerComponent    = "vm-runner"
	vmRunnerStatePath    = "/var/lib/platform"
	vmRunnerDisksPath    = vmRunnerStatePath + "/disks"
	vmRunnerMachinesPath = vmRunnerStatePath + "/machines"
	vmRunnerImagesPath   = vmRunnerStatePath + "/images"
	vmRunnerPort         = 4600
	vmRunnerUsageLabel   = "agent-platform.ai/vm-runner-usage"
	annRunnerClaimKept   = "agent-platform.ai/vm-runner-claim-kept"

	// UNIT_BOUNDARY_DESCRIPTION: the reasons of the Events written on what a runner left behind: its Deployment is gone by then and is where the controller's other runner Events go, so the object that survived carries its own account of why. A claim is reported rather than removed, since a claim holds every machine disk of an owner and this controller never deletes one on its own.
	reasonRunnerObjectLeftBehind = "RunnerObjectLeftBehind"
	reasonRunnerClaimLeftBehind  = "RunnerClaimLeftBehind"

	// UNIT_BOUNDARY_DESCRIPTION: where a runner pod's loader finds the runner releases. The node's staged releases are read-only, and the loader's own emptyDir holds the release the controller named over the machine API, its copies of the release it runs, and the status the runner serves.
	vmRunnerReleasesPath = vmRunnerStatePath + "/releases"
	vmRunnerLoaderPath   = "/run/vm-runner-loader"

	// UNIT_BOUNDARY_DESCRIPTION: the loader's environment, which contract/loader-env.json holds the loader to.
	vmRunnerReleasesEnv  = "VM_RUNNER_RELEASES"
	vmRunnerLoaderDirEnv = "VM_RUNNER_LOADER_DIR"
	vmRunnerBuiltinEnv   = "VM_RUNNER_BUILTIN_RELEASE"

	// UNIT_BOUNDARY_DESCRIPTION: the runner's scrape port, apart from the machine API because it carries no token, and the component of the one pod its NetworkPolicy admits to it. The collector is the platform's own and scrapes the runners because they cannot push to it: a runner is off the mesh, and the collector's export port admits only mesh identities.
	vmRunnerMetricsPort    = 4601
	vmRunnerMetricsScraper = "clickstack-collector"

	// UNIT_BOUNDARY_DESCRIPTION: the pod ports the runner publishes machines on. The NetworkPolicy opens exactly this range and the runner is told it in its args, so a machine is never published on a port the policy drops.
	vmRunnerPortMin = 31000
	vmRunnerPortMax = 31099

	// UNIT_BOUNDARY_DESCRIPTION: how long kubelet waits between SIGTERM and SIGKILL on a runner pod. The runner answers its waiting status reads at once, then drains the machine API beside its own close, which waits up to thirty seconds for machine actions that cannot be cut short, such as a VMM call, and then up to forty more while it stops every running machine, so each guest quiesces its disk before its VMM goes with the pod. The default thirty seconds would kill it in the middle of that.
	vmRunnerTerminationGraceSeconds = 90
)

type runnerConn struct {
	client *vmrunner.Client
	token  string
	caPEM  string
}

var (
	errRunnerTLSPending  = errors.New("VM runner TLS Secret not yet issued")
	errRunnerTerminating = errors.New("the owner's VM runner is being removed")
)

// UNIT_BOUNDARY_DESCRIPTION: this suffix is the whole of a runner's identity — it names the Secret, the disk and the Service — so two owners colliding here would silently share one runner's credentials and machines. 64 bits puts that out of reach while leaving a Service name, capped at 63 characters, 36 for the release's own.
func runnerSuffix(owner string) string {
	sum := sha256.Sum256([]byte(owner))
	return hex.EncodeToString(sum[:8])
}

// UNIT_BOUNDARY_DESCRIPTION: runners are per owner, so no single Agent can own them — one agent's deletion would collect a runner still holding another's disk. They are owned instead by the ServiceAccount the chart renders for them, which sits in the same namespace (an owner reference may not cross one) and is removed by uninstall, by rollback and by turning virtualization off — so the runners and their credentials go with it. The claim holding their disks is the one exception, left unowned (see applyRunnerPVC).
// UNIT_BOUNDARY_DESCRIPTION: the reference is resolved on every call rather than cached for the process: a ServiceAccount that is deleted and recreated — switching virtualization off and on does exactly that — comes back with a new UID, and objects stamped with the old one are collected the moment they are written, which reads as a runner that silently never appears.
func (r *AgentReconciler) runnerOwnerRef(ctx context.Context) []metav1.OwnerReference {
	name := r.config.VM.Runner.ServiceAccountName
	if name == "" {
		slog.Warn("vm runner: no runner ServiceAccount configured, runners will outlive the release")
		return nil
	}
	sa, err := r.client.CoreV1().ServiceAccounts(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		slog.Warn("vm runner: no owner reference, runners will outlive the release", "serviceaccount", name, "error", err)
		return nil
	}
	return []metav1.OwnerReference{{
		APIVersion: "v1", Kind: "ServiceAccount", Name: sa.Name, UID: sa.UID,
	}}
}

// UNIT_BOUNDARY_DESCRIPTION: a runner outside the cluster serves every owner, so every owner's name for it is the one the chart gives its token Secret and certificate.
func (r *AgentReconciler) runnerName(owner string) string {
	if r.config.VM.Runner.HostAddress != "" {
		return r.config.ReleaseName + "-vm-runner-host"
	}
	return fmt.Sprintf("%s-vm-runner-%s", r.config.ReleaseName, runnerSuffix(owner))
}

// UNIT_BOUNDARY_DESCRIPTION: where a runner answers. A host runner is reached at its install's own port (one Mac runs one per install); a runner pod keeps the Service port its chart renders.
func (r *AgentReconciler) runnerPort() int {
	if r.config.VM.Runner.HostAddress != "" && r.config.VM.Runner.HostPort != 0 {
		return r.config.VM.Runner.HostPort
	}
	return vmRunnerPort
}

func (r *AgentReconciler) runnerHost(owner string) string {
	if r.config.VM.Runner.HostAddress != "" {
		return r.config.VM.Runner.HostAddress
	}
	return fmt.Sprintf("%s.%s.svc", r.runnerName(owner), r.config.Namespace)
}

func vmRunnerSelector(owner string) map[string]string {
	return map[string]string{
		"app.kubernetes.io/component": vmRunnerComponent,
		envoyOwnerLabel:               owner,
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the Deployment selects its own pods with these, so the selector has to stay a subset of the labels — it is built from it rather than repeated.
func vmRunnerLabels(owner, release string) map[string]string {
	labels := vmRunnerSelector(owner)
	labels["app.kubernetes.io/name"] = "platform"
	labels["app.kubernetes.io/instance"] = release
	return labels
}

// UNIT_BOUNDARY_DESCRIPTION: every vm agent of one owner shares one runner, so a guest escape reaches only that owner's machines. The controller owns those runners: it mints their tokens, asks cert-manager for their serving certificates, renders their objects, and hands the caller a client once the pod reports ready. The caller holds the owner's lock, which the sweep also takes before it removes a runner, so a runner is never rebuilt from objects the sweep is deleting. An object still terminating from such a removal stops the build with errRunnerTerminating rather than being adopted: a claim that is going away would take every new machine disk with it.
// UNIT_BOUNDARY_DESCRIPTION: a runner outside the cluster has no objects here to build: the chart renders its credentials and the install starts it, so it counts as ready once it can be dialled, and a runner that is down fails the machine's ensure as unreachable.
// UNIT_BOUNDARY_DESCRIPTION: `up` is the demand of a caller that needs the runner's pod now — a machine of this owner that should run, or one that must be deleted — and it is what scales a runner the idle rule took to zero back up, sized for the machines the owner is about to hold. A caller that needs no pod, such as the rollout sweep, passes nil and a scaled-down runner is left down.
func (r *AgentReconciler) ensureRunner(ctx context.Context, owner string, up *runnerDemand) (*vmrunner.Client, bool, error) {
	if r.config.VM.Runner.HostAddress != "" {
		token, tls, tlsErr, err := r.runnerSecrets(ctx, owner)
		if err != nil {
			return nil, false, err
		}
		client, err := r.runnerClientOf(owner, token, tls, tlsErr)
		if err != nil {
			return nil, false, err
		}
		if err := r.applyRunnerUsageSecret(ctx, "", token, tls, r.runnerOwnerRef(ctx)); err != nil {
			slog.Warn("vm runner: writing the usage Secret the api-server reads the host runner's use with; will retry on next reconcile", "error", err)
		}
		return client, true, nil
	}
	name := r.runnerName(owner)
	ns := r.config.Namespace
	refs := r.runnerOwnerRef(ctx)

	token, err := r.ensureRunnerToken(ctx, owner, refs)
	if err != nil {
		return nil, false, err
	}
	np := buildRunnerNetworkPolicy(owner, r.config.ReleaseName, r.config.APIServerInstanceLabel, ns, r.config.ReleaseNamespace, r.config.EnvoyPort)
	np.OwnerReferences = refs
	if r.config.VM.Gateway.PerOwner {
		admitOwnerGatewayEgress(np, ns, owner)
	}
	if err := concurrently(
		func() error {
			if err := r.applyCertificate(ctx, r.buildRunnerCertificate(owner, refs)); err != nil {
				return fmt.Errorf("applying the runner's certificate: %w", err)
			}
			return nil
		},
		func() error { return r.applyRunnerPVC(ctx, owner) },
		func() error { return r.applyService(ctx, r.buildRunnerService(owner, refs)) },
		func() error { return applyNetworkPolicy(ctx, r.client, np) },
	); err != nil {
		return nil, false, err
	}
	if err := r.applyRunnerDeployment(ctx, owner, refs, true, up); err != nil {
		return nil, false, err
	}
	var tls *corev1.Secret
	var tlsErr error
	var dep *appsv1.Deployment
	var depErr error
	_ = concurrently(
		func() error {
			tls, tlsErr = r.client.CoreV1().Secrets(ns).Get(ctx, r.runnerTLSName(owner), metav1.GetOptions{})
			return nil
		},
		func() error { dep, depErr = r.runnerDeployment(ctx, name, true); return nil },
	)
	if tlsErr == nil {
		for _, ref := range refs {
			if err := r.ensureSecretOwnerReference(ctx, r.runnerTLSName(owner), tls, ref); err != nil {
				slog.Warn("vm runner: owning the issued TLS Secret; will retry on next reconcile", "owner", owner, "error", err)
			}
		}
	}
	client, err := r.runnerClientOf(owner, token, tls, tlsErr)
	if err != nil {
		return client, false, err
	}
	if err := r.applyRunnerUsageSecret(ctx, owner, token, tls, refs); err != nil {
		slog.Warn("vm runner: writing the usage Secret the api-server reads the runner's use with; will retry on next reconcile", "owner", owner, "error", err)
	}
	if depErr != nil && !k8serrors.IsNotFound(depErr) {
		return client, false, depErr
	}
	ready := depErr == nil && dep.Status.ReadyReplicas > 0
	if ready {
		ready = r.runnerPastWake(ctx, owner, dep)
	}
	return client, ready, nil
}

// UNIT_BOUNDARY_DESCRIPTION: what the api-server reads an owner's runner with to show their pools and refuse an agent their storage cannot hold: the runner's URL, the CA its certificate chains to, and a usage capability derived from its token, which the runner accepts on its usage read alone. Neither the token, which creates and deletes machines, nor the TLS Secret, which holds the runner's key, is ever given to the api-server. The Secret carries the runner's labels, so the sweep and an uninstall collect it with the runner, and a label of its own the api-server selects it by; it is written again whenever the token or the CA it was built from changes. What was last written is remembered, so a reconcile whose token and CA have not changed reads nothing more. A runner outside the cluster serves every owner, so its one Secret is written for no owner and carries no owner label.
func (r *AgentReconciler) applyRunnerUsageSecret(ctx context.Context, owner string, token *corev1.Secret, tls *corev1.Secret, refs []metav1.OwnerReference) error {
	name, ns := r.runnerUsageName(owner), r.config.Namespace
	labels := vmRunnerLabels(owner, r.config.ReleaseName)
	if owner == "" {
		delete(labels, envoyOwnerLabel)
	}
	labels[vmRunnerUsageLabel] = "true"
	data := map[string][]byte{
		"url":        fmt.Appendf(nil, "https://%s:%d", r.runnerHost(owner), r.runnerPort()),
		"ca.crt":     tls.Data["ca.crt"],
		"capability": []byte(vmrunner.MintUsageCapability(string(token.Data["token"]))),
	}
	sum := sha256.New()
	for _, k := range []string{"url", "ca.crt", "capability"} {
		sum.Write(data[k])
		sum.Write([]byte{0})
	}
	digest := hex.EncodeToString(sum.Sum(nil))
	if last, ok := r.usageSecrets.Load(owner); ok && last == digest {
		return nil
	}
	if err := r.writeRunnerUsageSecret(ctx, name, ns, labels, data, refs); err != nil {
		return err
	}
	r.usageSecrets.Store(owner, digest)
	return nil
}

func (r *AgentReconciler) writeRunnerUsageSecret(ctx context.Context, name, ns string, labels map[string]string, data map[string][]byte, refs []metav1.OwnerReference) error {
	secrets := r.client.CoreV1().Secrets(ns)
	existing, err := secrets.Get(ctx, name, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		_, err = secrets.Create(ctx, &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns, Labels: labels, OwnerReferences: refs},
			Data:       data,
		}, metav1.CreateOptions{})
		if !k8serrors.IsAlreadyExists(err) {
			return err
		}
		existing, err = secrets.Get(ctx, name, metav1.GetOptions{})
	}
	if err != nil {
		return err
	}
	if existing.DeletionTimestamp != nil {
		return errRunnerTerminating
	}
	/* UNIT_BOUNDARY_DESCRIPTION: a Secret already at this name that does not carry the runner's own marker belongs to someone else, and writing would overwrite its data: the controller leaves it alone and reports the name it could not take. */
	if existing.Labels[vmRunnerUsageLabel] != "true" {
		return fmt.Errorf("secret %s already exists and is not a runner usage Secret", name)
	}
	unchanged := maps.EqualFunc(existing.Data, data, bytes.Equal)
	repaired := repairRunnerMeta(&existing.ObjectMeta, labels, refs)
	if unchanged && !repaired {
		return nil
	}
	existing.Data = data
	_, err = secrets.Update(ctx, existing, metav1.UpdateOptions{})
	return err
}

func (r *AgentReconciler) runnerUsageName(owner string) string {
	return r.runnerName(owner) + "-usage"
}

func (r *AgentReconciler) runnerDeployment(ctx context.Context, name string, fromCache bool) (*appsv1.Deployment, error) {
	c := r.runnerDeploys
	if !fromCache {
		c = nil
	}
	return cachedGet(c, appsv1.Resource("deployments"), r.config.Namespace, name, func() (*appsv1.Deployment, error) {
		return r.client.AppsV1().Deployments(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
	})
}

func (r *AgentReconciler) runnerTLSName(owner string) string {
	return r.runnerName(owner) + "-tls"
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's serving certificate comes from the runners' own CA issuer, so cert-manager holds the only CA key and renews what it issued. It is not the gateways' MITM CA: that one signs leaves for hostnames taken from users' credential hosts, and one naming a runner's Service host would pass for the runner, since the controller trusts whatever that CA signed. It names only the Service host the controller dials, and is good for serving alone. The Secret carries the runner's labels so the sweep's one List of runner Secrets finds it too.
func (r *AgentReconciler) buildRunnerCertificate(owner string, ownerRefs []metav1.OwnerReference) *Certificate {
	name := r.runnerTLSName(owner)
	labels := vmRunnerLabels(owner, r.config.ReleaseName)
	return &Certificate{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: r.config.Namespace, Labels: labels, OwnerReferences: ownerRefs},
		Spec: CertificateSpec{
			SecretName:     name,
			SecretTemplate: &CertificateSecretTemplate{Labels: labels},
			DNSNames:       []string{r.runnerHost(owner)},
			Usages:         []string{"digital signature", "server auth"},
			IssuerRef: IssuerReference{
				Name:  r.config.VMRunnerCAIssuer,
				Kind:  "ClusterIssuer",
				Group: "cert-manager.io",
			},
			PrivateKey: &CertificatePrivateKey{Algorithm: "ECDSA", Size: 256},
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: every caller reaches an owner's runner the same way — read its token and the CA that issued its certificate, then dial it — so the credential is never handled anywhere but here. A runner whose certificate cert-manager has not issued yet cannot be dialled, and its pod cannot start either, so the caller requeues as it does for a gateway's leaf.
func (r *AgentReconciler) runnerFor(ctx context.Context, owner string) (*vmrunner.Client, error) {
	token, tls, tlsErr, err := r.runnerSecrets(ctx, owner)
	if err != nil {
		return nil, err
	}
	return r.runnerClientOf(owner, token, tls, tlsErr)
}

func (r *AgentReconciler) runnerSecrets(ctx context.Context, owner string) (token, tls *corev1.Secret, tlsErr, err error) {
	secrets := r.client.CoreV1().Secrets(r.config.Namespace)
	var tokenErr error
	_ = concurrently(
		func() error { token, tokenErr = secrets.Get(ctx, r.runnerName(owner), metav1.GetOptions{}); return nil },
		func() error { tls, tlsErr = secrets.Get(ctx, r.runnerTLSName(owner), metav1.GetOptions{}); return nil },
	)
	if tokenErr != nil {
		return nil, nil, nil, fmt.Errorf("reading the runner's token: %w", tokenErr)
	}
	return token, tls, tlsErr, nil
}

func (r *AgentReconciler) runnerClientOf(owner string, token, tls *corev1.Secret, tlsErr error) (*vmrunner.Client, error) {
	if k8serrors.IsNotFound(tlsErr) {
		return nil, errRunnerTLSPending
	}
	if tlsErr != nil {
		return nil, fmt.Errorf("reading the runner's TLS Secret: %w", tlsErr)
	}
	return r.runnerClient(owner, string(token.Data["token"]), string(tls.Data["ca.crt"]))
}

// UNIT_BOUNDARY_DESCRIPTION: a client is kept per owner until the token or the CA it was built with changes. An empty CA is refused, because the HTTP client would then trust the system roots, which vouch for any public name.
func (r *AgentReconciler) runnerClient(owner, token, caPEM string) (*vmrunner.Client, error) {
	r.runnerMu.Lock()
	defer r.runnerMu.Unlock()
	if conn, ok := r.runners[owner]; ok && conn.token == token && conn.caPEM == caPEM {
		return conn.client, nil
	}
	endpoint, trust := fmt.Sprintf("https://%s:%d", r.runnerHost(owner), r.runnerPort()), caPEM
	if r.runnerEndpoint != nil {
		endpoint, trust = r.runnerEndpoint(owner), ""
	} else if caPEM == "" {
		return nil, fmt.Errorf("the runner's TLS Secret %s has no ca.crt", r.runnerTLSName(owner))
	}
	client, err := vmrunner.NewClient(endpoint, token, trust)
	if err != nil {
		return nil, err
	}
	if r.runnerEndpoint == nil && r.config.VM.Runner.HostAddress == "" {
		if transport, ok := client.HTTP.Transport.(*http.Transport); ok {
			transport.DialContext = r.runnerDialer(owner, transport.DialContext)
		}
	}
	client.WithTokenReload(func(ctx context.Context) (string, error) {
		sec, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, r.runnerName(owner), metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		return string(sec.Data["token"]), nil
	})
	if r.runners == nil {
		r.runners = map[string]runnerConn{}
	}
	r.runners[owner] = runnerConn{client: client, token: token, caPEM: caPEM}
	return client, nil
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's Service is headless and the mesh answers for it, and after a pod is replaced ztunnel keeps handing back the deleted pod for up to a minute — 57 s measured — while every call to it hangs for the TLS handshake timeout. So a runner pod is dialled at the address of the ready pod the controller already watches, and at the Service's name only where the cache knows no such pod: no pod is the runner being replaced, and the failure the caller then sees is the one it would have seen anyway. TLS is untouched: the certificate is verified against the host name the URL carries, so a wrong address cannot pass for the runner.
func (r *AgentReconciler) runnerDialer(owner string, fallback func(ctx context.Context, network, addr string) (net.Conn, error)) func(ctx context.Context, network, addr string) (net.Conn, error) {
	selector := labels.SelectorFromSet(vmRunnerSelector(owner))
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if r.runnerPodCache == nil {
			return fallback(ctx, network, addr)
		}
		pods, err := r.runnerPodCache.Pods(r.config.Namespace).List(selector)
		if err != nil {
			return fallback(ctx, network, addr)
		}
		for i := range pods {
			pod := pods[i]
			if pod.DeletionTimestamp != nil || pod.Status.Phase != corev1.PodRunning || pod.Status.PodIP == "" || !isPodReady(*pod) {
				continue
			}
			return fallback(ctx, network, net.JoinHostPort(pod.Status.PodIP, strconv.Itoa(vmRunnerPort)))
		}
		return fallback(ctx, network, addr)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the bearer token is the machine API's only credential besides the network policy, so it comes from the operating system's CSPRNG and carries 256 bits; a math/rand token is seeded from the clock and can be guessed from the Secret's creation time. A token already minted is kept rather than rotated. One that changes anyway — a Secret deleted and minted again — is picked up by the runner, which re-reads its token file, and by the client, which re-reads the Secret when the runner refuses it.
func newRunnerToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (r *AgentReconciler) ensureRunnerToken(ctx context.Context, owner string, refs []metav1.OwnerReference) (*corev1.Secret, error) {
	name, ns := r.runnerName(owner), r.config.Namespace
	existing, err := r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
	if err == nil && existing.DeletionTimestamp != nil {
		return nil, errRunnerTerminating
	}
	if !k8serrors.IsNotFound(err) {
		return existing, err
	}
	sec := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns, Labels: vmRunnerLabels(owner, r.config.ReleaseName), OwnerReferences: refs},
		Data:       map[string][]byte{"token": []byte(newRunnerToken())},
	}
	created, err := r.client.CoreV1().Secrets(ns).Create(ctx, sec, metav1.CreateOptions{})
	if k8serrors.IsAlreadyExists(err) {
		existing, err = r.client.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
		if err == nil && existing.DeletionTimestamp != nil {
			return nil, errRunnerTerminating
		}
		return existing, err
	}
	return created, err
}

// UNIT_BOUNDARY_DESCRIPTION: what the node's cached images may occupy, which the runner reports in its metrics. A node directory shares its filesystem with everything else the node runs, so it cannot be given a share of the filesystem without letting the images eat something that is not theirs. A value the controller cannot read is refused rather than replaced with a guess, because the guess is a cache quietly growing until the node runs out.
func imageBudgetBytes(spec config.VMRunnerSpec) (int64, error) {
	size, err := resource.ParseQuantity(spec.ImageCacheBudget)
	if err != nil {
		return 0, fmt.Errorf("vm runner image cache budget %q is not a quantity: %w", spec.ImageCacheBudget, err)
	}
	if size.Value() <= 0 {
		return 0, fmt.Errorf("vm runner image cache budget %q leaves the cached images no room at all", spec.ImageCacheBudget)
	}
	return size.Value(), nil
}

// UNIT_BOUNDARY_DESCRIPTION: a claim already bound is grown when its owner's pool rises, which is the same rule the machine disks on it already follow: a size that rises is applied in place, a size that falls is ignored because Kubernetes refuses to shrink a claim at all.
// UNIT_BOUNDARY_DESCRIPTION: a class without volume expansion rejects that update, and a size the install mistyped cannot be worked out at all. Both are reported and reconciliation continues, because the runner serves every one of the owner's agents and works exactly as before at the size it has — a values typo costs a warning, not a fleet that no longer reconciles.
// UNIT_BOUNDARY_DESCRIPTION: the claim is applied on the reconcile of every one of the owner's agents, so a refusal nobody can act on yet is said once per size the claim is asked for rather than once per reconcile: QA read the same line three times in one burst, which buries whatever the next reconcile says. The notice is held per owner and keeps the size that was refused, so a pool that falls and rises again says it again; a grow that succeeds clears it, and so does a size that no longer needs one.
func (r *AgentReconciler) growRunnerPVC(ctx context.Context, owner string, claim *corev1.PersistentVolumeClaim, size resource.Quantity) {
	current := claim.Spec.Resources.Requests[corev1.ResourceStorage]
	if size.Cmp(current) <= 0 {
		r.claimNotices.Delete(owner)
		return
	}
	if claim.Spec.Resources.Requests == nil {
		claim.Spec.Resources.Requests = corev1.ResourceList{}
	}
	claim.Spec.Resources.Requests[corev1.ResourceStorage] = size
	if _, err := r.client.CoreV1().PersistentVolumeClaims(claim.Namespace).Update(ctx, claim, metav1.UpdateOptions{}); err != nil {
		if said, told := r.claimNotices.Load(owner); !told || said != size.String() {
			r.claimNotices.Store(owner, size.String())
			slog.Warn("vm runner: the claim was not grown, the runner keeps the size it has", "owner", owner, "from", current.String(), "to", size.String(), "error", err)
		}
		return
	}
	r.claimNotices.Delete(owner)
	slog.Info("vm runner: grew the claim", "owner", owner, "from", current.String(), "to", size.String())
}

// UNIT_BOUNDARY_DESCRIPTION: every machine disk of the owner may grow to their whole storage pool, so the claim under them is sized at the pool from the start and grows when the pool does; the runner's storage guard watches its use.
// UNIT_BOUNDARY_DESCRIPTION: unlike every other runner object, the claim has no owner: it holds every machine disk of the owner, and an owner reference to the runner ServiceAccount let one deletion of that account — a recreate, a rollback, a failed upgrade — collect every user's disks at once. Like a StatefulSet's volume claims, nothing deletes it but the orphan sweep, or an operator by label after an uninstall. A claim written by an older controller still carries the account's reference, so it is stripped here, which protects an existing install after one reconcile.
func (r *AgentReconciler) applyRunnerPVC(ctx context.Context, owner string) error {
	name, ns := r.runnerName(owner), r.config.Namespace
	size, sizeErr := r.runnerStorageCeiling(ctx, owner)
	if existing, err := r.client.CoreV1().PersistentVolumeClaims(ns).Get(ctx, name, metav1.GetOptions{}); err == nil {
		if existing.DeletionTimestamp != nil {
			return errRunnerTerminating
		}
		kept := slices.DeleteFunc(slices.Clone(existing.OwnerReferences), func(ref metav1.OwnerReference) bool {
			return ref.APIVersion == "v1" && ref.Kind == "ServiceAccount"
		})
		disowned := len(kept) != len(existing.OwnerReferences)
		existing.OwnerReferences = kept
		_, reclaimed := existing.Annotations[annRunnerClaimKept]
		delete(existing.Annotations, annRunnerClaimKept)
		if repairRunnerMeta(&existing.ObjectMeta, vmRunnerLabels(owner, r.config.ReleaseName), nil) || disowned || reclaimed {
			updated, err := r.client.CoreV1().PersistentVolumeClaims(ns).Update(ctx, existing, metav1.UpdateOptions{})
			if err != nil {
				return fmt.Errorf("restoring the runner claim's labels and removing its owner: %w", err)
			}
			existing = updated
		}
		if reclaimed {
			slog.Info("vm runner: the owner's runner is built again on the claim an unreachable runner left", "owner", owner, "claim", name)
		}
		if sizeErr != nil {
			slog.Warn("vm runner: the claim's size cannot be worked out, it keeps the size it has", "owner", owner, "error", sizeErr)
			return nil
		}
		r.growRunnerPVC(ctx, owner, existing, size)
		return nil
	} else if !k8serrors.IsNotFound(err) {
		return err
	}
	r.refreshVMPool(ctx, owner)
	if size, sizeErr = r.runnerStorageCeiling(ctx, owner); sizeErr != nil {
		return sizeErr
	}
	pvc := &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns, Labels: vmRunnerLabels(owner, r.config.ReleaseName)},
		Spec: corev1.PersistentVolumeClaimSpec{
			AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
			Resources:   corev1.VolumeResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceStorage: size}},
		},
	}
	if sc := r.config.VM.Runner.StorageClass; sc != "" {
		pvc.Spec.StorageClassName = &sc
	}
	_, err := r.client.CoreV1().PersistentVolumeClaims(ns).Create(ctx, pvc, metav1.CreateOptions{})
	if k8serrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

func (r *AgentReconciler) buildRunnerService(owner string, ownerRefs []metav1.OwnerReference) *corev1.Service {
	return &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: r.runnerName(owner), Namespace: r.config.Namespace, Labels: vmRunnerLabels(owner, r.config.ReleaseName), OwnerReferences: ownerRefs},
		Spec: corev1.ServiceSpec{
			ClusterIP: corev1.ClusterIPNone,
			Selector:  vmRunnerSelector(owner),
			Ports:     []corev1.ServicePort{{Name: "machine-api", Port: vmRunnerPort, TargetPort: intstr.FromInt(vmRunnerPort)}},
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the peers are chart-rendered pods, which carry the Helm release name in app.kubernetes.io/instance — not the chart's fullname, which is what names the runner's own objects. The two are equal only when the release is called `platform`.
func buildRunnerNetworkPolicy(owner, release, instanceLabel, ns, releaseNS string, envoyPort int) *networkingv1.NetworkPolicy {
	tcp := corev1.ProtocolTCP
	api := intstr.FromInt(vmRunnerPort)
	scrape := intstr.FromInt(vmRunnerMetricsPort)
	first := intstr.FromInt(vmRunnerPortMin)
	last := int32(vmRunnerPortMax)
	peer := func(component string) networkingv1.NetworkPolicyPeer {
		return networkingv1.NetworkPolicyPeer{
			NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": releaseNS}},
			PodSelector: &metav1.LabelSelector{MatchLabels: map[string]string{
				"app.kubernetes.io/component": component,
				"app.kubernetes.io/instance":  instanceLabel,
			}},
		}
	}
	return &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{
			Name:      fmt.Sprintf("%s-vm-runner-%s-ingress", release, runnerSuffix(owner)),
			Namespace: ns,
			Labels:    vmRunnerLabels(owner, release),
		},
		Spec: networkingv1.NetworkPolicySpec{
			PodSelector: metav1.LabelSelector{MatchLabels: vmRunnerSelector(owner)},
			PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeIngress, networkingv1.PolicyTypeEgress},
			Ingress: []networkingv1.NetworkPolicyIngressRule{{
				From: []networkingv1.NetworkPolicyPeer{peer("apiserver"), peer("controller")},
				Ports: []networkingv1.NetworkPolicyPort{
					{Protocol: &tcp, Port: &api},
					{Protocol: &tcp, Port: &first, EndPort: &last},
				},
			}, {
				From:  []networkingv1.NetworkPolicyPeer{peer(vmRunnerMetricsScraper)},
				Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &scrape}},
			}},
			Egress: runnerEgress(ns, owner, envoyPort),
		},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: a machine's egress allowlist is enforced by smolvm inside the very process an escaped guest would own, so this is the kernel gate behind it — without it such a guest reaches the platform's own datastores. Gateways are admitted by owner and on their proxy port and machine resolver alone, the same pinning each gateway's ingress policy makes from its side. No DNS is admitted: the node's image cache service resolves and fetches every image, the runner reaches its gateways by ClusterIP and is dialled rather than dialling out, so it resolves nothing, and port 53 open anywhere would be a two-way channel to any host that listens there. Nothing else is admitted: the runner dials nothing but its gateways.
func runnerEgress(agentNS, owner string, envoyPort int) []networkingv1.NetworkPolicyEgressRule {
	tcp := corev1.ProtocolTCP
	proxy := intstr.FromInt(envoyPort)
	return []networkingv1.NetworkPolicyEgressRule{{
		To: []networkingv1.NetworkPolicyPeer{{
			NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": agentNS}},
			PodSelector:       &metav1.LabelSelector{MatchLabels: map[string]string{LabelRole: RoleGateway, envoyOwnerLabel: owner}},
		}},
		Ports: append([]networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &proxy}}, machineGatewayPolicyPorts()...),
	}}
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's env also has smolvm check every VMM against the syscalls a running microVM needs (SMOLVM_SECCOMP), from after the VMM's device setup, in the install's mode and by default in enforce: a call outside the allowlist kills the VMM, which stops its machine. Audit only logs such a call; it is the switch back for a node whose kernel or libc makes a call the allowlist lacks. The runtime's default profile still bounds every VMM in each mode. smolvm applies the filter under its own serve by default, and an embedder only when asked.
// UNIT_BOUNDARY_DESCRIPTION: the runner's env also confines every VMM's filesystem with Landlock (SMOLVM_LANDLOCK=enforce), applied before the VMM loads libkrun: the shared guest rootfs and the image tree are read-only to it, and it may write only its own machine's disks, sockets and logs and its own readiness marker. Without it a guest's root virtiofs export writes through to the agent rootfs every machine of the owner boots from. smolvm refuses to boot a VMM it fails to confine.
// UNIT_BOUNDARY_DESCRIPTION: smolvm can give each machine's VMM its own unprivileged uid, and the runner's env turns that off (SMOLVM_VM_UID_DROP=off). A VMM with its own uid reaches the image tree through an idmapped mount that maps on-disk uid 0 to it, so every file the image gives another uid reaches the guest as nobody, and the workload exits as it starts.
// UNIT_BOUNDARY_DESCRIPTION: the capabilities the runner container adds. None is for the network: smolvm runs each machine's network in user space, over a socket pair to its VMM, with no tun device, route or NAT of its own. DAC_OVERRIDE is for the VMMs: each runs as the runner's uid and serves the image tree to its guest over virtiofs, opening every file with its own credentials, so a file the image keeps from root — a 0000 /etc/shadow, or anything under another uid's 0700 directory — cannot be read without it. That is where the list ends, and SYS_RESOURCE is not on it: the kernel refuses to move a process's own OOM score below the one the kubelet gave the container without that capability in its own initial user namespace, and the runner pod's own namespace (hostUsers false) is never that one, so a request for it reaches no score and costs every cluster that admits the pod an allowance. Nothing else is added either: the node's image cache service unpacks every image, and the runner only reads the trees. This list is part of the pod's shape, so a change to it rolls every runner pod onto the configured image
var runnerCapabilities = []corev1.Capability{"DAC_OVERRIDE"}

// UNIT_BOUNDARY_DESCRIPTION: the runner is uid 0 only inside its pod's user namespace (hostUsers false), so a guest that escapes into it is an unprivileged uid on the node and its capabilities stop at the namespace. It holds exactly the capabilities above and none of the runtime's defaults, cannot gain more through exec, and runs under the runtime's default seccomp profile — the shape the chart's OpenShift SCC already forces on it. None of the dropped defaults is used: every VMM runs as the runner's own uid, so signalling one needs no KILL, and smolvm's own default runs each VMM on a uid with no capabilities at all, so virtiofs needs no SETUID. The default seccomp profile allows every ioctl, so KVM works; what it refuses without CAP_SYS_ADMIN is new namespaces, mounts and keyrings, which smolvm only reaches for when it gives each VMM a uid of its own, and the runner turns that off. AppArmor alone stays unconfined: the container runtime's default profile denies mount and more, and under it no guest boots.
func runnerSecurityContext() *corev1.SecurityContext {
	root := int64(0)
	return &corev1.SecurityContext{
		RunAsUser:                &root,
		AllowPrivilegeEscalation: new(false),
		Capabilities: &corev1.Capabilities{
			Drop: []corev1.Capability{"ALL"},
			Add:  runnerCapabilities,
		},
		SeccompProfile:  &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
		AppArmorProfile: &corev1.AppArmorProfile{Type: corev1.AppArmorProfileTypeUnconfined},
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the node image cache service's socket, inside the node directory it shares with the runners. The chart's DaemonSet binds it at this same path in its own mount. A runner mounts the directory read-only, which still lets it connect to the socket but not replace it.
const vmImageCacheSocket = vmRunnerImagesPath + "/.cache.sock"

// UNIT_BOUNDARY_DESCRIPTION: the ephemeral storage a runner pod requests unless the install sets its own. A runner writes almost nothing outside its hostPaths and claim, but a pod with no request is over it at any use, and a node short of disk evicts such pods first: one runner evicted is every machine of its owner killed mid-turn. A request above what it uses puts it behind every pod that is over its own.
var vmRunnerEphemeralRequest = resource.MustParse("1Gi")

// UNIT_BOUNDARY_DESCRIPTION: renders the owner's runner Deployment and hands it to the roll. Only an agent's reconcile may create one (create); the rollout sweep only offers an existing runner its turn, so a runner the orphan sweep has just removed is never brought back by it.
// UNIT_BOUNDARY_DESCRIPTION: an owner whose UserBudget cannot be read keeps the runner pod it has. Its limits and its memory came from the pool, and what the install's default would render is another pod: the roll would cut the limit under the machines already running on it and reboot every one of them. Only building a runner waits for the read, so a cold controller creates no runner and the owner's next start is refused until the budget reads again.
func (r *AgentReconciler) applyRunnerDeployment(ctx context.Context, owner string, refs []metav1.OwnerReference, create bool, up *runnerDemand) error {
	name, ns := r.runnerName(owner), r.config.Namespace
	spec := r.config.VM.Runner
	imageBudget, err := imageBudgetBytes(spec)
	if err != nil {
		return err
	}
	labels := vmRunnerLabels(owner, r.config.ReleaseName)
	podLabels := map[string]string{"istio.io/dataplane-mode": "none"}
	for k, v := range labels {
		podLabels[k] = v
	}
	replicas := int32(1)
	// UNIT_BOUNDARY_DESCRIPTION: every wake of a runner writes the pod template with a new start marker, so each wake is a rollout, and the default history keeps ten ReplicaSets per owner for as long as it wakes. None of them is ever read back: a roll decides from the stored template and its hash, not from an older ReplicaSet, so the runner keeps none of them. The Recreate strategy still stops the old pod before the new one starts.
	revisionHistoryLimit := int32(0)
	var resources corev1.ResourceRequirements
	if spec.Resources != nil {
		resources = *spec.Resources.DeepCopy()
	}
	if resources.Limits == nil {
		resources.Limits = corev1.ResourceList{}
	}
	pool, err := r.vmPoolOf(ctx, owner)
	if err != nil {
		_, getErr := r.runnerDeployment(ctx, name, create)
		switch {
		case getErr == nil:
			slog.Warn("vm runner: the owner's UserBudget is unread, the runner keeps the pod it has", "owner", owner, "error", err)
			return nil
		case !k8serrors.IsNotFound(getErr):
			return getErr
		case !create:
			return nil
		}
		return err
	}
	if pool.memory != nil {
		resources.Limits[corev1.ResourceMemory] = *pool.memory
		if req, ok := resources.Requests[corev1.ResourceMemory]; ok && req.Cmp(*pool.memory) > 0 {
			resources.Requests[corev1.ResourceMemory] = *pool.memory
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: the pod is created with the whole CPU pool as its limit, which is the most the resize path can ever give it, so the runner is bounded from its first second instead of waiting for the first resize to land, and a cluster that never applies one leaves it at the pool rather than at a limit of one machine's worth. That pool is a ceiling on the pod, not a promise per guest: a pool below a machine's vCPUs caps that machine, and machines admitted after the pool is warm share it. Where the install sets no CPU pool of its own the limit comes from the memory pool instead (runnerCPUCeiling), since a runner with no limit is one runaway VMM away from the node's every core. An explicit zero CPU request goes with it, because the API defaults a missing request to the limit, which would reserve every one of those vCPUs on the node and could change the pod's QoS class, which a resize may not do.
	if _, ok := resources.Requests[corev1.ResourceCPU]; !ok {
		if resources.Requests == nil {
			resources.Requests = corev1.ResourceList{}
		}
		resources.Requests[corev1.ResourceCPU] = resource.Quantity{Format: resource.DecimalSI}
	}
	cpuCeiling, err := r.runnerCPUCeiling(ctx, owner)
	if err != nil {
		return err
	}
	if cpuCeiling != nil {
		resources.Limits[corev1.ResourceCPU] = *cpuCeiling
		// UNIT_BOUNDARY_DESCRIPTION: a request above its limit is a pod the API refuses, so an owner's CPU pool below the install's CPU request would strand their first runner, or the next real roll of it. The request follows the pool down, as the memory request does.
		if request, ok := resources.Requests[corev1.ResourceCPU]; ok && request.Cmp(*cpuCeiling) > 0 {
			resources.Requests[corev1.ResourceCPU] = *cpuCeiling
		}
	}
	if _, ok := resources.Requests[corev1.ResourceEphemeralStorage]; !ok {
		if resources.Requests == nil {
			resources.Requests = corev1.ResourceList{}
		}
		request := vmRunnerEphemeralRequest
		if limit, ok := resources.Limits[corev1.ResourceEphemeralStorage]; ok && limit.Cmp(request) < 0 {
			request = limit
		}
		resources.Requests[corev1.ResourceEphemeralStorage] = request
	}
	for k, v := range spec.Devices {
		q, err := resource.ParseQuantity(v)
		if err != nil {
			return fmt.Errorf("vm runner device %s: %w", k, err)
		}
		resources.Limits[corev1.ResourceName(k)] = q
	}
	mounts := []corev1.VolumeMount{
		{Name: "state", MountPath: vmRunnerDisksPath, SubPath: "disks"},
		{Name: "state", MountPath: vmRunnerMachinesPath, SubPath: "machines"},
		{Name: "credentials", MountPath: "/etc/vm-runner", ReadOnly: true},
	}
	volumes := []corev1.Volume{
		{Name: "state", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: name}}},
		{Name: "credentials", VolumeSource: corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{
			DefaultMode: new(int32(0o400)),
			Sources: []corev1.VolumeProjection{
				{Secret: &corev1.SecretProjection{LocalObjectReference: corev1.LocalObjectReference{Name: name}, Items: []corev1.KeyToPath{{Key: "token", Path: "token"}}}},
				{Secret: &corev1.SecretProjection{LocalObjectReference: corev1.LocalObjectReference{Name: r.runnerTLSName(owner)}, Items: []corev1.KeyToPath{{Key: "tls.crt", Path: "tls.crt"}, {Key: "tls.key", Path: "tls.key"}}}},
			},
		}}},
	}
	cacheDir := corev1.HostPathDirectoryOrCreate
	mounts = append(mounts, corev1.VolumeMount{Name: "image-cache", MountPath: vmRunnerImagesPath, ReadOnly: true})
	volumes = append(volumes, corev1.Volume{Name: "image-cache", VolumeSource: corev1.VolumeSource{
		HostPath: &corev1.HostPathVolumeSource{Path: spec.ImageCacheHostPath, Type: &cacheDir},
	}})
	env := []corev1.EnvVar{{
		Name: "SMOLVM_VM_UID_DROP", Value: "off",
	}, {
		Name: "SMOLVM_SECCOMP", Value: cmp.Or(spec.Seccomp, "enforce"),
	}, {
		Name: "SMOLVM_LANDLOCK", Value: "enforce",
	}, {
		Name: "RUST_LOG", Value: "info",
	}, {
		Name: "SMOLVM_LOG_FORMAT", Value: "json",
	}, {
		Name: "RUNNER_MEMORY_MIB",
		ValueFrom: &corev1.EnvVarSource{ResourceFieldRef: &corev1.ResourceFieldSelector{
			ContainerName: vmRunnerComponent, Resource: "limits.memory", Divisor: resource.MustParse("1Mi"),
		}},
	}}
	releasesDir := corev1.HostPathDirectoryOrCreate
	mounts = append(mounts,
		corev1.VolumeMount{Name: "releases", MountPath: vmRunnerReleasesPath, ReadOnly: true},
		corev1.VolumeMount{Name: "loader", MountPath: vmRunnerLoaderPath},
	)
	volumes = append(volumes,
		corev1.Volume{Name: "releases", VolumeSource: corev1.VolumeSource{
			HostPath: &corev1.HostPathVolumeSource{Path: spec.ReleaseHostPath, Type: &releasesDir},
		}},
		corev1.Volume{Name: "loader", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
	)
	env = append(env,
		corev1.EnvVar{Name: vmRunnerReleasesEnv, Value: vmRunnerReleasesPath},
		corev1.EnvVar{Name: vmRunnerLoaderDirEnv, Value: vmRunnerLoaderPath},
		corev1.EnvVar{Name: vmRunnerBuiltinEnv, Value: spec.Image},
	)
	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns, Labels: labels, OwnerReferences: refs},
		Spec: appsv1.DeploymentSpec{
			Replicas:             &replicas,
			RevisionHistoryLimit: &revisionHistoryLimit,
			Strategy:             appsv1.DeploymentStrategy{Type: appsv1.RecreateDeploymentStrategyType},
			Selector:             &metav1.LabelSelector{MatchLabels: vmRunnerSelector(owner)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: podLabels},
				Spec: corev1.PodSpec{
					DNSPolicy:                     corev1.DNSDefault,
					HostUsers:                     new(false),
					PriorityClassName:             spec.PriorityClassName,
					TerminationGracePeriodSeconds: new(int64(vmRunnerTerminationGraceSeconds)),
					ServiceAccountName:            spec.ServiceAccountName,
					AutomountServiceAccountToken:  new(false),
					EnableServiceLinks:            new(false),
					NodeSelector:                  spec.NodeSelector,
					Tolerations:                   spec.Tolerations,
					Affinity:                      spec.Affinity,
					// UNIT_BOUNDARY_DESCRIPTION: a pod with no spread of its own gets the scheduler's default spread, which selects only the pods of its own Deployment, one runner, so it counts nothing; its zone term still scores a node with no zone label above every node that has one, and that pulled every new runner onto the unlabelled nodes. An explicit spread replaces the default. It selects the same pods, this owner's runner, so it counts nothing either and adds no preference of its own: placement is left to the scheduler's resource scoring, which weighs a node's size, and to the install's own affinity.
					TopologySpreadConstraints: []corev1.TopologySpreadConstraint{{
						MaxSkew:           1,
						TopologyKey:       corev1.LabelHostname,
						WhenUnsatisfiable: corev1.ScheduleAnyway,
						LabelSelector:     &metav1.LabelSelector{MatchLabels: vmRunnerSelector(owner)},
					}},
					ImagePullSecrets: spec.ImagePullSecrets,
					Containers: []corev1.Container{{
						Name:            vmRunnerComponent,
						Image:           spec.Image,
						ImagePullPolicy: corev1.PullPolicy(spec.ImagePullPolicy),
						Args: append([]string{
							fmt.Sprintf("--listen=:%d", vmRunnerPort),
							fmt.Sprintf("--port-min=%d", vmRunnerPortMin),
							fmt.Sprintf("--port-max=%d", vmRunnerPortMax),
							"--token-file=/etc/vm-runner/token",
							"--state-dir=" + vmRunnerMachinesPath,
							fmt.Sprintf("--metrics-listen=:%d", vmRunnerMetricsPort),
							"--image-dir=" + vmRunnerImagesPath,
							"--image-cache-socket=" + vmImageCacheSocket,
							fmt.Sprintf("--image-budget-bytes=%d", imageBudget),
							"--memory-mib=$(RUNNER_MEMORY_MIB)",
							fmt.Sprintf("--reserve-mib=%d", spec.ReserveMiB),
							fmt.Sprintf("--headroom-mib=%d", spec.HeadroomMiB),
							fmt.Sprintf("--boot-mib=%d", spec.BootMiB),
							"--tls-cert=/etc/vm-runner/tls.crt",
							"--tls-key=/etc/vm-runner/tls.key",
						}, nestedRunnerArgs(spec)...),
						Env: env,
						Ports: []corev1.ContainerPort{
							{Name: "machine-api", ContainerPort: vmRunnerPort},
							{Name: "metrics", ContainerPort: vmRunnerMetricsPort},
						},
						ReadinessProbe: &corev1.Probe{
							ProbeHandler: corev1.ProbeHandler{HTTPGet: &corev1.HTTPGetAction{
								Path:   "/healthz",
								Port:   intstr.FromString("machine-api"),
								Scheme: corev1.URISchemeHTTPS,
							}},
							TimeoutSeconds: 5,
						},
						SecurityContext: runnerSecurityContext(),
						Resources:       resources,
						VolumeMounts:    mounts,
					}},
					Volumes: volumes,
				},
			},
		},
	}
	if woke, err := r.rollRunnerDeployment(ctx, owner, dep, create, up); err != nil {
		return err
	} else if woke {
		return nil
	}
	return r.applyRunnerRelease(ctx, owner, dep)
}

type runnerRef struct {
	owner  string
	client *vmrunner.Client
	// UNIT_BOUNDARY_DESCRIPTION: the runner has no pod, so a sweep that asks it anything would wait out a dial to nothing, and there is nothing to collect or to delete on it until its next start.
	scaledDown bool
}

// UNIT_BOUNDARY_DESCRIPTION: one object a runner owns, as the removal and the leftover inventory both name it: its kind for the Event written when it cannot be deleted, the reason that Event carries, and the delete itself.
type runnerObject struct {
	apiVersion  string
	kind        string
	name        string
	reason      string
	usageSecret bool
	checkedUID  *types.UID
	remove      func() error
}

// UNIT_BOUNDARY_DESCRIPTION: the sweep needs a client for every runner, and each client needs that runner's token and TLS Secrets. Reading them one at a time is two Gets per runner on every sweep, so the runners' Secrets are listed once by their component label, which both carry. A runner whose Secrets are not both in that list, because the list failed or they were written after it, is resolved the ordinary way, which reads them by name. A runner that cannot be resolved at all is still returned, with no client, so the sweep can tell an unreachable runner from one that does not exist.
func (r *AgentReconciler) knownRunners(ctx context.Context) ([]runnerRef, error) {
	selector := metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + vmRunnerComponent}
	list, err := r.client.AppsV1().Deployments(r.config.Namespace).List(ctx, selector)
	if err != nil {
		return nil, err
	}
	secrets := map[string]corev1.Secret{}
	if listed, err := r.client.CoreV1().Secrets(r.config.Namespace).List(ctx, selector); err == nil {
		for _, sec := range listed.Items {
			secrets[sec.Name] = sec
		}
	} else {
		slog.Warn("vm runner: listing runner Secrets failed; reading each one instead", "error", err)
	}
	var out []runnerRef
	for i := range list.Items {
		owner := list.Items[i].Labels[envoyOwnerLabel]
		if owner == "" || list.Items[i].Name != r.runnerName(owner) {
			continue
		}
		var client *vmrunner.Client
		token, tls := secrets[r.runnerName(owner)], secrets[r.runnerTLSName(owner)]
		if len(token.Data["token"]) > 0 && len(tls.Data["ca.crt"]) > 0 {
			client, err = r.runnerClient(owner, string(token.Data["token"]), string(tls.Data["ca.crt"]))
		} else {
			client, err = r.runnerFor(ctx, owner)
		}
		if err != nil {
			client = nil
		}
		out = append(out, runnerRef{owner: owner, client: client, scaledDown: runnerScaledDown(&list.Items[i])})
	}
	return out, nil
}

// UNIT_BOUNDARY_DESCRIPTION: a runner's objects are removed after its own Deployment, so a delete that failed leaves something the sweep finds nothing by: the Deployment is how it lists runners. This lists what carries the runner component label, and for each owner whose runner is not there it asks, under the owner's lock, whether one is coming back: the Deployment is read again by name, an Agent in the cache keeps everything, and so does a live read that finds one. Only when neither answers is anything removed, and then only the objects this controller gives that owner's runner, never another object that happens to carry the label.
// UNIT_BOUNDARY_DESCRIPTION: a claim is never removed here. It holds every machine disk of an owner, and a claim without its runner is as likely to be one a restore wrote before its Agents, or one a switch to the host runner left on purpose, as one a failed delete left. A leftover claim of an owner with no Agent is reported in one Event instead, its name fixed so a sweep every ten minutes leaves one, and an operator decides what happens to the disks.
// UNIT_BOUNDARY_DESCRIPTION: every list is label-selected, only the runner's own names survive it, and a list that fails ends its kind rather than being read as an empty one. A delete names the object that was listed, so an object replaced meanwhile is left alone.
func (r *AgentReconciler) ReconcileOrphanRunnerLeftovers(ctx context.Context) {
	ns := r.config.Namespace
	list := metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + vmRunnerComponent}
	runners, err := r.client.AppsV1().Deployments(ns).List(ctx, list)
	if err != nil {
		slog.Warn("runner leftovers: listing the runners failed", "error", err)
		return
	}
	live := map[string]bool{}
	for i := range runners.Items {
		if owner := runners.Items[i].Labels[envoyOwnerLabel]; owner != "" && runners.Items[i].Name == r.runnerName(owner) {
			live[owner] = true
		}
	}
	for owner, left := range r.runnerLeftovers(ctx, list, live) {
		lock := r.ownerLock(owner)
		lock.Lock()
		_, err := r.client.AppsV1().Deployments(ns).Get(ctx, r.runnerName(owner), metav1.GetOptions{})
		switch {
		case err == nil:
			slog.Info("runner leftovers: the owner's runner is there after all, so nothing of the owner's is removed", "owner", owner)
		case err != nil && !k8serrors.IsNotFound(err):
			slog.Warn("runner leftovers: reading the owner's runner failed, nothing of the owner's is removed", "owner", owner, "error", err)
		case r.cachedOwnerAgents(ctx, owner) > 0:
			slog.Info("runner leftovers: the owner has an Agent, so its runner's objects are kept for the runner built around them", "owner", owner)
		case !r.runnerPodsAreGone(ctx, owner):
			slog.Info("runner leftovers: a pod or a ReplicaSet of the runner is still there, so nothing of the owner's is removed", "owner", owner)
		default:
			agents, err := r.backend.List(ctx, labels.SelectorFromSet(labels.Set{envoyOwnerLabel: owner}))
			if err != nil {
				slog.Warn("runner leftovers: reading the owner's agents failed, nothing of the owner's is removed", "owner", owner, "error", err)
			} else if len(agents) > 0 {
				slog.Info("runner leftovers: the owner has an Agent, so its runner's objects are kept for the runner built around them", "owner", owner, "agents", len(agents))
			} else {
				if left.claim != nil {
					r.claimLeftBehindEvent(ctx, ns, *left.claim)
				}
				if left.usageSecret {
					r.usageSecrets.Delete(owner)
				}
				for _, object := range left.objects {
					if err := object.remove(); err != nil && !k8serrors.IsNotFound(err) {
						if k8serrors.IsConflict(err) {
							slog.Info("runner leftovers: object changed before delete, leaving it to the next sweep", "owner", owner, "kind", object.kind, "name", object.name, "error", err)
							continue
						}
						slog.Warn("runner leftovers: an object was not removed", "owner", owner, "kind", object.kind, "name", object.name, "error", err)
						r.leftoverEvent(ctx, object, ns, "the owner's VM runner was deleted and this object refuses its delete; an operator removes it when the runner's owner has no Agent left")
					}
				}
				slog.Info("runner leftovers: removed what a deleted runner left of an owner with no agents", "owner", owner, "objects", len(left.objects), "claim", left.claim != nil)
			}
		}
		lock.Unlock()
	}
}

// UNIT_BOUNDARY_DESCRIPTION: what one owner's runner left: the claim, which is reported rather than removed and is nil when the owner has none, the objects that go, and whether the usage Secret is one of them, since what the controller remembers of its contents must be forgotten with it.
type ownerRunnerLeftovers struct {
	claim       *corev1.ObjectReference
	objects     []runnerObject
	usageSecret bool
}

// UNIT_BOUNDARY_DESCRIPTION: a Deployment that is gone does not prove its pod is gone: a background delete leaves its ReplicaSet, and a pod that is still running or terminating behind it, and those Secrets and that NetworkPolicy are what the pod runs on. So the runner's ReplicaSets and pods are listed live, and a read that fails defers too, since a pass that cannot see them removes nothing.
func (r *AgentReconciler) runnerPodsAreGone(ctx context.Context, owner string) bool {
	selector := labels.SelectorFromSet(vmRunnerSelector(owner)).String()
	sets, err := r.client.AppsV1().ReplicaSets(r.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		slog.Warn("runner leftovers: listing the runner's ReplicaSets failed", "owner", owner, "error", err)
		return false
	}
	if len(sets.Items) > 0 {
		return false
	}
	pods, err := r.runnerPods(ctx, owner, false)
	if err != nil {
		slog.Warn("runner leftovers: listing the runner's pods failed", "owner", owner, "error", err)
		return false
	}
	return len(pods) == 0
}

// UNIT_BOUNDARY_DESCRIPTION: a Warning Event on what a runner left behind, since the runner's Deployment, which carries the controller's other runner Events, is gone by then: the object itself is what an operator finds it by. The name is the caller's, and one already taken is an Event an earlier pass wrote about the same object, so it is left as it is; an Event that cannot be written never fails a removal.
func (r *AgentReconciler) writeLeftoverEvent(ctx context.Context, name string, target corev1.ObjectReference, reason, message string) {
	now := metav1.Now()
	event := &corev1.Event{
		ObjectMeta:     metav1.ObjectMeta{Name: name, Namespace: target.Namespace},
		InvolvedObject: target,
		Reason:         reason,
		Message:        message,
		Type:           corev1.EventTypeWarning,
		Source:         corev1.EventSource{Component: "platform-controller"},
		FirstTimestamp: now,
		LastTimestamp:  now,
		Count:          1,
	}
	if _, err := r.client.CoreV1().Events(target.Namespace).Create(ctx, event, metav1.CreateOptions{}); err != nil && !k8serrors.IsAlreadyExists(err) {
		slog.Warn("writing an event on what a VM runner left behind failed", "object", target.Name, "reason", reason, "error", err)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the Event written on a claim a runner left behind, keyed by the claim's name and UID, so an operator finds the disks and decides about them, and a claim of the same name gets a warning of its own.
func (r *AgentReconciler) claimLeftBehindEvent(ctx context.Context, namespace string, claim corev1.ObjectReference) {
	name := claim.Name + ".claim-left-behind"
	if claim.UID != "" {
		name = fmt.Sprintf("%s.%s.claim-left-behind", claim.Name, claim.UID)
	}
	r.writeLeftoverEvent(ctx, name, claim, reasonRunnerClaimLeftBehind, "no VM runner is left for this claim and its owner has no Agent; this controller never deletes a claim, so an operator removes it when the disks on it are not needed")
}

// UNIT_BOUNDARY_DESCRIPTION: what the runner component label finds of one release, by owner: the objects this controller gives an owner's runner and nothing else that carries the label, such as a Secret someone copied out of one of them, and the claim it never removes. A Secret list carries its payloads, which is what the sweep's other Secret list already costs, and every other list is small.
func (r *AgentReconciler) runnerLeftovers(ctx context.Context, list metav1.ListOptions, live map[string]bool) map[string]ownerRunnerLeftovers {
	ns := r.config.Namespace
	type listed struct {
		owner           string
		name            string
		uid             types.UID
		resourceVersion string
		usageMarked     bool
	}
	owned := func(kind string, item listed) bool {
		switch kind {
		case "Service":
			return item.name == r.runnerName(item.owner)
		case "Certificate":
			return item.name == r.runnerTLSName(item.owner)
		case "Secret":
			return item.name == r.runnerName(item.owner) || item.name == r.runnerTLSName(item.owner) || (item.name == r.runnerUsageName(item.owner) && item.usageMarked)
		case "NetworkPolicy":
			return item.name == r.runnerName(item.owner)+"-ingress"
		}
		return false
	}
	byUID := func(item listed) metav1.DeleteOptions {
		uid := item.uid
		return metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid}}
	}
	leftovers := map[string]ownerRunnerLeftovers{}
	leave := func(owner string, left ownerRunnerLeftovers) {
		existing := leftovers[owner]
		if left.claim != nil {
			existing.claim = left.claim
		}
		existing.usageSecret = existing.usageSecret || left.usageSecret
		existing.objects = append(existing.objects, left.objects...)
		leftovers[owner] = existing
	}
	claim := func() {
		claims, err := r.client.CoreV1().PersistentVolumeClaims(ns).List(ctx, list)
		if err != nil {
			slog.Warn("runner leftovers: listing claims failed, so none is reported", "error", err)
			return
		}
		for i := range claims.Items {
			c := &claims.Items[i]
			owner := c.Labels[envoyOwnerLabel]
			if owner == "" || live[owner] || c.Name != r.runnerName(owner) || c.DeletionTimestamp != nil {
				continue
			}
			leave(owner, ownerRunnerLeftovers{claim: &corev1.ObjectReference{
				APIVersion: "v1",
				Kind:       "PersistentVolumeClaim",
				Name:       c.Name,
				Namespace:  ns,
				UID:        c.UID,
			}})
		}
	}
	claim()
	kinds := []struct {
		apiVersion string
		kind       string
		list       func() ([]listed, error)
		remove     func(listed) error
	}{
		{"cert-manager.io/v1", "Certificate", func() ([]listed, error) {
			certs, err := r.dynamic.Resource(certificateGVR).Namespace(ns).List(ctx, list)
			if err != nil {
				return nil, err
			}
			var out []listed
			for i := range certs.Items {
				out = append(out, listed{owner: certs.Items[i].GetLabels()[envoyOwnerLabel], name: certs.Items[i].GetName(), uid: certs.Items[i].GetUID()})
			}
			return out, nil
		}, func(item listed) error {
			return r.dynamic.Resource(certificateGVR).Namespace(ns).Delete(ctx, item.name, byUID(item))
		}},
		{"v1", "Secret", func() ([]listed, error) {
			secrets, err := r.client.CoreV1().Secrets(ns).List(ctx, list)
			if err != nil {
				return nil, err
			}
			var out []listed
			for i := range secrets.Items {
				s := &secrets.Items[i]
				out = append(out, listed{
					owner:           s.Labels[envoyOwnerLabel],
					name:            s.Name,
					uid:             s.UID,
					resourceVersion: s.ResourceVersion,
					usageMarked:     s.Labels[vmRunnerUsageLabel] == "true",
				})
			}
			return out, nil
		}, func(item listed) error {
			if item.name == r.runnerUsageName(item.owner) {
				uid, rv := item.uid, item.resourceVersion
				return r.client.CoreV1().Secrets(ns).Delete(ctx, item.name, metav1.DeleteOptions{
					Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &rv},
				})
			}
			return r.client.CoreV1().Secrets(ns).Delete(ctx, item.name, byUID(item))
		}},
		{"v1", "Service", func() ([]listed, error) {
			services, err := r.client.CoreV1().Services(ns).List(ctx, list)
			if err != nil {
				return nil, err
			}
			var out []listed
			for i := range services.Items {
				out = append(out, listed{owner: services.Items[i].Labels[envoyOwnerLabel], name: services.Items[i].Name, uid: services.Items[i].UID})
			}
			return out, nil
		}, func(item listed) error {
			return r.client.CoreV1().Services(ns).Delete(ctx, item.name, byUID(item))
		}},
		{"networking.k8s.io/v1", "NetworkPolicy", func() ([]listed, error) {
			policies, err := r.client.NetworkingV1().NetworkPolicies(ns).List(ctx, list)
			if err != nil {
				return nil, err
			}
			var out []listed
			for i := range policies.Items {
				out = append(out, listed{owner: policies.Items[i].Labels[envoyOwnerLabel], name: policies.Items[i].Name, uid: policies.Items[i].UID})
			}
			return out, nil
		}, func(item listed) error {
			return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, item.name, byUID(item))
		}},
	}
	for _, kind := range kinds {
		items, err := kind.list()
		if err != nil {
			slog.Warn("runner leftovers: listing failed, so none of that kind is removed", "kind", kind.kind, "error", err)
			continue
		}
		for _, item := range items {
			if item.owner == "" || live[item.owner] || !owned(kind.kind, item) {
				continue
			}
			isUsage := kind.kind == "Secret" && item.name == r.runnerUsageName(item.owner)
			obj := runnerObject{
				apiVersion:  kind.apiVersion,
				kind:        kind.kind,
				name:        item.name,
				reason:      reasonRunnerObjectLeftBehind,
				usageSecret: isUsage,
				remove: func() error {
					return kind.remove(item)
				},
			}
			if isUsage {
				uid := item.uid
				obj.checkedUID = &uid
			}
			leave(item.owner, ownerRunnerLeftovers{
				objects:     []runnerObject{obj},
				usageSecret: isUsage,
			})
		}
	}
	return leftovers
}

// UNIT_BOUNDARY_DESCRIPTION: everything a runner owns is named after it, so this removes the lot. The caller holds the owner's lock and has just found the runner holding no machine, or could not ask it and passes keepClaim. The Deployment goes first and only if it is still the one the caller checked — its UID and resourceVersion are preconditions — so a runner that a roll or a reconcile changed since is kept, with its claim, and looked at again on the next sweep.
// UNIT_BOUNDARY_DESCRIPTION: a claim nobody could see into is kept and marked with annRunnerClaimKept, never deleted: on a cluster that shares its CRDs, a CRD event can make even a live List of Agents read empty, so "the owner has no Agents" is never proof that its disks are unused. The owner's next vm Agent builds its runner on that same claim, which drops the mark, and the sweep removes it as usual once that runner lists no machine. An owner who never comes back leaves the claim to an operator, who finds it by the mark.
func (r *AgentReconciler) deleteRunner(ctx context.Context, owner string, keepClaim bool) bool {
	r.unwatchRunnerPressure(owner)
	name, ns := r.runnerName(owner), r.config.Namespace
	opts := metav1.DeleteOptions{}
	deps := r.client.AppsV1().Deployments(ns)
	dep, err := deps.Get(ctx, name, metav1.GetOptions{})
	switch {
	case err == nil:
		uid, rv := dep.UID, dep.ResourceVersion
		guarded := metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &rv}}
		if err := deps.Delete(ctx, name, guarded); err != nil && !k8serrors.IsNotFound(err) {
			slog.Warn("removing a VM runner: the deployment changed since it was checked, the runner is kept", "owner", owner, "error", err)
			return false
		}
	case !k8serrors.IsNotFound(err):
		slog.Warn("removing a VM runner: deployment", "owner", owner, "error", err)
		return false
	}
	r.forgetRunnerHandoffUnstaged(name)
	var checkedUsageUID types.UID
	for _, left := range []runnerObject{
		{apiVersion: "cert-manager.io/v1", kind: "Certificate", name: r.runnerTLSName(owner), reason: reasonRunnerObjectLeftBehind, remove: func() error {
			return r.dynamic.Resource(certificateGVR).Namespace(ns).Delete(ctx, r.runnerTLSName(owner), opts)
		}},
		{apiVersion: "v1", kind: "Secret", name: name, reason: reasonRunnerObjectLeftBehind, remove: func() error { return r.client.CoreV1().Secrets(ns).Delete(ctx, name, opts) }},
		{apiVersion: "v1", kind: "Secret", name: r.runnerTLSName(owner), reason: reasonRunnerObjectLeftBehind, remove: func() error {
			return r.client.CoreV1().Secrets(ns).Delete(ctx, r.runnerTLSName(owner), opts)
		}},
		{apiVersion: "v1", kind: "Secret", name: r.runnerUsageName(owner), reason: reasonRunnerObjectLeftBehind, usageSecret: true, checkedUID: &checkedUsageUID, remove: func() error {
			secrets := r.client.CoreV1().Secrets(ns)
			usage, err := secrets.Get(ctx, r.runnerUsageName(owner), metav1.GetOptions{})
			if err != nil {
				return err
			}
			if usage.Labels[vmRunnerUsageLabel] != "true" {
				return nil
			}
			uid, rv := usage.UID, usage.ResourceVersion
			checkedUsageUID = uid
			return secrets.Delete(ctx, usage.Name, metav1.DeleteOptions{
				Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &rv},
			})
		}},
		{apiVersion: "v1", kind: "Service", name: name, reason: reasonRunnerObjectLeftBehind, remove: func() error { return r.client.CoreV1().Services(ns).Delete(ctx, name, opts) }},
		{apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", name: name + "-ingress", reason: reasonRunnerObjectLeftBehind, remove: func() error {
			return r.client.NetworkingV1().NetworkPolicies(ns).Delete(ctx, name+"-ingress", opts)
		}},
		{apiVersion: "v1", kind: "PersistentVolumeClaim", name: name, reason: reasonRunnerObjectLeftBehind, remove: func() error {
			if keepClaim {
				return r.markRunnerClaimKept(ctx, owner)
			}
			return r.client.CoreV1().PersistentVolumeClaims(ns).Delete(ctx, name, opts)
		}},
	} {
		if err := left.remove(); err != nil && !k8serrors.IsNotFound(err) {
			if k8serrors.IsConflict(err) {
				slog.Info("removing a VM runner: object changed before delete, leaving it to the next sweep", "owner", owner, "kind", left.kind, "name", left.name, "error", err)
				continue
			}
			slog.Warn("removing a VM runner left an object behind", "owner", owner, "kind", left.kind, "name", left.name, "error", err)
			r.leftoverEvent(ctx, left, ns, "the owner's VM runner was deleted, so this object was left behind; the runner sweep removes it once the owner has no Agent left, and a claim it only reports")
		}
	}
	r.runnerMu.Lock()
	delete(r.runners, owner)
	r.runnerMu.Unlock()
	r.ownerless.Delete(owner)
	r.usageSecrets.Delete(owner)
	r.runnerWakes.Delete(owner)
	slog.Info("removed the VM runner of an owner with no vm agents left", "owner", owner)
	return true
}

// UNIT_BOUNDARY_DESCRIPTION: the mark that keeps a claim out of every automatic removal, written with a merge patch so it is written again harmlessly: it is what an operator finds an owner's disks by, and what says a claim is nobody's to delete.
func (r *AgentReconciler) markRunnerClaimKept(ctx context.Context, owner string) error {
	patch := fmt.Sprintf(`{"metadata":{"annotations":{%q:%q}}}`, annRunnerClaimKept, time.Now().UTC().Format(time.RFC3339))
	_, err := r.client.CoreV1().PersistentVolumeClaims(r.config.Namespace).Patch(ctx, r.runnerName(owner), types.MergePatchType, []byte(patch), metav1.PatchOptions{})
	return err
}

// UNIT_BOUNDARY_DESCRIPTION: the UID an Event on a leftover names, read back from the object's own resource on the failure path alone: the removal deletes by name, and an operator matches an Event to an object by that object's UID. An object that has gone answers NotFound, and there is nothing left to report; one that cannot be read for another reason is not reported at all, so the next pass writes the Event this one could not name.
func (r *AgentReconciler) leftoverUID(ctx context.Context, left runnerObject, namespace string) (types.UID, error) {
	core := r.client.CoreV1()
	switch left.kind {
	case "PersistentVolumeClaim":
		claim, err := core.PersistentVolumeClaims(namespace).Get(ctx, left.name, metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		return claim.UID, nil
	case "Secret":
		if left.usageSecret && (left.checkedUID == nil || *left.checkedUID == "") {
			return "", nil
		}
		secret, err := core.Secrets(namespace).Get(ctx, left.name, metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		if left.usageSecret && (secret.Labels[vmRunnerUsageLabel] != "true" || secret.UID != *left.checkedUID) {
			return "", nil
		}
		return secret.UID, nil
	case "Service":
		service, err := core.Services(namespace).Get(ctx, left.name, metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		return service.UID, nil
	case "NetworkPolicy":
		policy, err := r.client.NetworkingV1().NetworkPolicies(namespace).Get(ctx, left.name, metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		return policy.UID, nil
	case "Certificate":
		cert, err := r.dynamic.Resource(certificateGVR).Namespace(namespace).Get(ctx, left.name, metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		return cert.GetUID(), nil
	}
	return "", nil
}

// UNIT_BOUNDARY_DESCRIPTION: the Event written on an object that refused its delete, keyed by the object's kind and UID: the removal writes it too, and a sweep every ten minutes that finds the same object still there writes nothing more. Its identity is read back here, so an object that cannot be read is reported by the next pass that can read it, and one that has gone has nothing left to report.
func (r *AgentReconciler) leftoverEvent(ctx context.Context, left runnerObject, namespace, message string) {
	uid, err := r.leftoverUID(ctx, left, namespace)
	if k8serrors.IsNotFound(err) {
		return
	}
	if err != nil {
		slog.Warn("an event on an object a VM runner left behind is written on the next pass, its identity could not be read", "object", left.name, "reason", left.reason, "error", err)
		return
	}
	if uid == "" {
		return
	}
	r.writeLeftoverEvent(ctx, fmt.Sprintf("%s-%s.left-behind", strings.ToLower(left.kind), uid), corev1.ObjectReference{
		APIVersion: left.apiVersion,
		Kind:       left.kind,
		Name:       left.name,
		Namespace:  namespace,
		UID:        uid,
	}, left.reason, message)
}

// UNIT_BOUNDARY_DESCRIPTION: an owner whose runner cannot be scheduled waits forever, and the Deployment only reports zero ready replicas — the pod holds the one account of why, so the agent's status carries it rather than "still starting" until someone reads the cluster by hand. An unschedulable runner gets a reason of its own, which the api-server reads as a failed start rather than one still coming up, and so does a runner on a node the cluster has lost, which no wait outgrows; a node that only blips is not lost, so its owners keep waiting for a runner that comes back with it. The node is not named: the message reaches the owner, who can do nothing with a hostname, while the Warning Event on their agents and the shipped alert carry it for the operator. A pod that has finished is not that runner: an evicted one is what a lost node leaves behind, and it must not speak over the replacement that is waiting for its claim.
func (r *AgentReconciler) runnerNotReady(ctx context.Context, owner string) (string, string) {
	const starting = "the owner's VM runner is still starting"
	pods, err := r.runnerPods(ctx, owner, true)
	if err != nil || len(pods) == 0 {
		return vmrunner.ReasonNotReady, starting
	}
	for i := range pods {
		pod := &pods[i]
		if pod.Status.Phase == corev1.PodSucceeded || pod.Status.Phase == corev1.PodFailed {
			continue
		}
		if lost, _ := r.nodeLostFor(ctx, pod); lost {
			return apiv1.ReasonMachineRunnerNodeLost, "the owner's VM runner is on a node the cluster has lost; its machines cannot start until that node comes back"
		}
	}
	for i := range pods {
		pod := &pods[i]
		for _, c := range pod.Status.Conditions {
			if c.Type == corev1.PodScheduled && c.Status == corev1.ConditionFalse && c.Message != "" && !awaitingVolume(pod, c.Message) {
				return apiv1.ReasonMachineRunnerUnschedulable, "the owner's VM runner cannot be scheduled: " + c.Message
			}
		}
		for _, cs := range pod.Status.ContainerStatuses {
			if w := cs.State.Waiting; w != nil && w.Reason != "" && w.Reason != "ContainerCreating" {
				return vmrunner.ReasonNotReady, "the owner's VM runner is not starting: " + strings.TrimSpace(w.Reason+": "+w.Message)
			}
		}
	}
	return vmrunner.ReasonNotReady, starting
}

// UNIT_BOUNDARY_DESCRIPTION: a new owner's runner pod is created with its state claim, so the scheduler first sees the claim unbound while the volume is still provisioned — every first VM agent hit this and read as one that cannot start. Only a claim still unbound past the grace is a storage fault.
func awaitingVolume(pod *corev1.Pod, msg string) bool {
	return strings.Contains(msg, "unbound immediate PersistentVolumeClaims") && time.Since(pod.CreationTimestamp.Time) < runnerVolumeBindGrace
}

const runnerVolumeBindGrace = 3 * time.Minute

// UNIT_BOUNDARY_DESCRIPTION: runnerNodeLostGrace is the kubelet's default eviction toleration — a node that comes back inside it keeps its pods, and one that does not has begun evicting them — so that is where a not-ready node turns into a lost one, and a blip stays a blip.
const runnerNodeLostGrace = 5 * time.Minute

// UNIT_BOUNDARY_DESCRIPTION: the latest OOM kill of the owner's runner, from its pods' container statuses; zero when it never was or the pods cannot be read. A pod keeps only its container's last termination, so a kill older than the restart after it is forgotten, which the rule that reads this allows for.
func (r *AgentReconciler) runnerOOMKill(ctx context.Context, owner string) runnerKill {
	pods, err := r.runnerPods(ctx, owner, true)
	if err != nil {
		return runnerKill{}
	}
	var latest runnerKill
	for i := range pods {
		if kill := runnerOOMKillOf(&pods[i]); kill.At.After(latest.At) {
			latest = kill
		}
	}
	return latest
}

// UNIT_BOUNDARY_DESCRIPTION: what cert-manager says about a Certificate it has not issued yet — a missing issuer, a CA that is not ready, a rate limit — from its Ready condition. Empty when it says nothing, or the Certificate cannot be read.
func (r *AgentReconciler) certificateNotReady(ctx context.Context, name string) string {
	cert, err := r.dynamic.Resource(certificateGVR).Namespace(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return ""
	}
	conds, _, _ := unstructured.NestedSlice(cert.Object, "status", "conditions")
	for _, c := range conds {
		m, ok := c.(map[string]interface{})
		if !ok || m["type"] != "Ready" || m["status"] != "False" {
			continue
		}
		msg, _ := m["message"].(string)
		return msg
	}
	return ""
}

// UNIT_BOUNDARY_DESCRIPTION: the args that let a runner give its machines the node's virtualization extensions. Nesting is the kernel's default on Intel and AMD and turning it off takes a module reload, so the install chooses it with virtualization.runner.nestedVirtualization. An install that does not gets no extra args, so its runner pods, and the machines they host, stay as they were.
func nestedRunnerArgs(spec config.VMRunnerSpec) []string {
	if !spec.NestedVirtualization {
		return nil
	}
	return []string{"--nested-virtualization"}
}
