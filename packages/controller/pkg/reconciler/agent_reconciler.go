package reconciler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	stderrors "errors"
	"github.com/go-logr/logr"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"

	"k8s.io/apimachinery/pkg/api/equality"
	"k8s.io/apimachinery/pkg/api/errors"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	corelisters "k8s.io/client-go/listers/core/v1"
	"k8s.io/client-go/metadata"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/util/retry"
	"log/slog"
	"net/http"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

type AgentReconciler struct {
	client  kubernetes.Interface
	dynamic dynamic.Interface
	meta    metadata.Interface
	config  *config.Config

	budgetMu              sync.Mutex
	ownerLocks            ownerLocker
	parkedRetry           map[string]struct{}
	memoryGraces          map[string]memoryGrace
	memoryWaitWrites      sync.Map
	podStatus             func(ctx context.Context, agentName string) (idle, answered bool)
	runnerMu              sync.Mutex
	runners               map[string]runnerConn
	runnerEndpoint        func(owner string) string
	runnerRollMu          sync.Mutex
	runnerRoll            runnerRollView
	runnerRollWaitLogged  map[string]string
	runnerStagerMu        sync.Mutex
	runnerStagerWaits     map[string]runnerStagerWait
	rollViewTTL           time.Duration
	requeue               func(name string, after time.Duration)
	lifetime              context.Context
	podResize             atomic.Int32
	backend               AgentBackend
	anchors               bool
	absorbed              func(context.Context) error
	orphans               graceTracker
	anchorLocks           sync.Map
	agentCache            cache.GenericLister
	agentCacheSynced      cache.InformerSynced
	budgetCache           cache.GenericLister
	budgetCacheSynced     cache.InformerSynced
	podCache              corelisters.PodLister
	statefulSets          cache.MutationCache
	runnerDeploys         cache.MutationCache
	runnerPodCache        corelisters.PodLister
	credentialCache       corelisters.SecretLister
	leafSecretCache       cache.MutationCache
	runnerSecretCache     cache.MutationCache
	secretMemo            sync.Map
	configMapCache        *childObjects[*corev1.ConfigMap]
	agentServiceCache     *childObjects[*corev1.Service]
	runnerServiceCache    *childObjects[*corev1.Service]
	agentAccountCache     *childObjects[*corev1.ServiceAccount]
	networkPolicyCache    *childObjects[*networkingv1.NetworkPolicy]
	certificateCache      *childObjects[*unstructured.Unstructured]
	authzPolicyCache      *childObjects[*unstructured.Unstructured]
	nodeCache             corelisters.NodeLister
	nodeCacheSynced       cache.InformerSynced
	vmRunning             sync.Map
	vmLive                sync.Map
	vmAnswers             sync.Map
	grantHolds            sync.Map
	waitRaises            sync.Map
	grantProbes           sync.Map
	noNodeResize          sync.Map
	resizeRefused         sync.Map
	steppedSince          sync.Map
	allocationWaits       sync.Map
	vmPools               sync.Map
	usageSecrets          sync.Map
	resizeNotices         sync.Map
	claimNotices          sync.Map
	runnerCapacity        sync.Map
	runnerUnavailable     sync.Map
	runnerWakes           sync.Map
	nodeLostNotices       sync.Map
	nodeLostLast          atomic.Int64
	unavailableLast       atomic.Int64
	poolLevels            sync.Map
	notReadyPolls         sync.Map
	vmStartClocks         sync.Map
	machineWatchMu        sync.Mutex
	machineWatches        map[string]*machineWatch
	pressureWatches       map[string]*machineWatch
	memoryPassMu          sync.Mutex
	memoryPassing         map[string]bool
	pressureFreed         map[string]time.Time
	preflightMu           sync.Mutex
	preflight             vmPreflightResult
	preflightDone         bool
	ownerGatewayRevisions sync.Map
	ownerGatewayRefused   sync.Map
	// UNIT_BOUNDARY_DESCRIPTION: how many wide owner gateway renders this reconciler made, which no production code reads: a refused owner's reconciles are counted here, because a suppressed warning alone does not show that the render is gone.
	ownerGatewayWideRenders atomic.Int64
	ownerGatewayAnswered    sync.Map
	// UNIT_BOUNDARY_DESCRIPTION: the arrival epoch the revision the owner last published for an agent encodes. Recorded with the revision and adopted with it, so a probe answer can be matched to the epoch it is evidence about.
	ownerGatewayEpochs sync.Map
	ownerGatewayOffers sync.Map
	clock              func() time.Time
	ownerGatewayBudget int
	ownerProbeClient   *http.Client

	// UNIT_BOUNDARY_DESCRIPTION: what is confirmed deleted, so the deletes are not sent again on every reconcile: an agent's own gateway once it moved (by agent) and a refused owner's owner gateway (by owner), each as when its deletes started finding nothing. Each holds at most one entry per agent or owner, cleared when what it names can be written again and when an agent of that owner is deleted.
	ownGatewayGone   sync.Map
	ownerGatewayGone sync.Map
	// UNIT_BOUNDARY_DESCRIPTION: owners whose legacy files Secret is known absent, so a steady reconcile does not read for it again; memory only, so a restart reads once more, and each rollout sweep pass clears it.
	ownerLegacyFilesGone sync.Map
	// UNIT_BOUNDARY_DESCRIPTION: when this process started, which the sweep reads before it retires anything: a previous leader's last writes can land after this process starts.
	startedAt time.Time
}

func NewAgentReconciler(client kubernetes.Interface, dyn dynamic.Interface, meta metadata.Interface, cfg *config.Config) *AgentReconciler {
	r := &AgentReconciler{client: client, dynamic: dyn, meta: meta, config: cfg, rollViewTTL: runnerRollViewTTL,
		backend: crAgentBackend{dynamic: dyn, namespace: cfg.Namespace}, startedAt: time.Now()}
	r.podStatus = func(ctx context.Context, name string) (bool, bool) {
		return agentIdleStatus(ctx, r.config.Namespace, name)
	}
	return r
}

func (r *AgentReconciler) WithAgentCache(lister cache.GenericLister) *AgentReconciler {
	r.agentCache = lister
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: a cache that has not listed yet reads as an owner with no agents, and that is a different statement from an owner whose agents are gone: rendering on it drains a serving owner's listeners, and tearing down on it deletes a gateway that still serves. So work the controller starts before the caches are synced asks here first and waits.
func (r *AgentReconciler) WithAgentCacheSynced(synced cache.InformerSynced) *AgentReconciler {
	r.agentCacheSynced = synced
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: the UserBudget cache the memory pass may read from, in the same shape as the
// UNIT_BOUNDARY_DESCRIPTION: Agent cache. Only the memory pass reads it: a start and a claim are sized live.
func (r *AgentReconciler) WithBudgetCache(lister cache.GenericLister) *AgentReconciler {
	r.budgetCache = lister
	return r
}

func (r *AgentReconciler) WithBudgetCacheSynced(synced cache.InformerSynced) *AgentReconciler {
	r.budgetCacheSynced = synced
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: WithAgentBackend points the reconciler at the Agent store it reconciles.
// UNIT_BOUNDARY_DESCRIPTION: A store that does not let the controller write a definition also means the
// UNIT_BOUNDARY_DESCRIPTION: children are owned by the Agent's anchor rather than by an object in the
// UNIT_BOUNDARY_DESCRIPTION: cluster that no longer exists.
func (r *AgentReconciler) WithAgentBackend(backend AgentBackend) *AgentReconciler {
	r.backend = backend
	r.anchors = !backend.SpecWritable()
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: WithAbsorbedCheck is the database's half of the fence: every sweep that can
// UNIT_BOUNDARY_DESCRIPTION: delete asks it first, so a store this cluster never moved into cannot be read
// UNIT_BOUNDARY_DESCRIPTION: as an empty fleet. Nil in CRD mode, where there is no store to check.
func (r *AgentReconciler) WithAbsorbedCheck(check func(context.Context) error) *AgentReconciler {
	r.absorbed = check
	return r
}

func (r *AgentReconciler) assertStoreAbsorbed(ctx context.Context) error {
	if r.absorbed == nil {
		return nil
	}
	return r.absorbed(ctx)
}

func (r *AgentReconciler) updateStatus(ctx context.Context, name string, mutate func(*apiv1.AgentStatus)) error {
	return r.backend.UpdateStatus(ctx, name, mutate)
}

func (r *AgentReconciler) patchAgent(ctx context.Context, name string, ann map[string]*string) error {
	return r.backend.PatchAgent(ctx, name, ann)
}

// UNIT_BOUNDARY_DESCRIPTION: stampAnnotation is the controller's own writes to an Agent: the machine and
// UNIT_BOUNDARY_DESCRIPTION: OOM marks are status columns, and the reclaim mark is the signals CAS.
func (r *AgentReconciler) stampAnnotation(ctx context.Context, name, key, value, resourceVersion string) error {
	if key == annReclaimedAt {
		return r.backend.StampReclaim(ctx, name, value, resourceVersion)
	}
	return r.backend.PatchAgent(ctx, name, map[string]*string{key: &value})
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent's definition is the custom resources' to write until the store's switch, and the rows' after it. Only a custom resource can name a backend at all — a row is projected from platform columns that always mean a machine — so an Agent's backend is only this controller's to judge on the custom resources.
func (r *AgentReconciler) specFromCustomResources() bool {
	return r.backend == nil || r.backend.SpecWritable()
}

// UNIT_BOUNDARY_DESCRIPTION: the refusal an Agent on the removed container backend reads instead of a machine: Ready false, its reason and a message that says what to do, since only an operator's runtime migration on the earlier release moves such an Agent. Nothing is created, stopped or deleted for it, and the answer is stable, so a reconcile that repeats it writes no status twice.
func (r *AgentReconciler) refuseContainerBackend(ctx context.Context, agent *apiv1.Agent) error {
	msg := "still asks for the container backend, which this release removed and cannot move: a machine here would boot on a home that is not the Agent's, while the volume holding that home stays unread. Move it to the vm backend with the runtime migration of the release this install runs now, then upgrade."
	if agent.Spec.Backend == nil {
		msg = "names no backend, which an earlier release wrote for a container Agent: this release removed that backend and cannot move one, and a machine here would boot on a home that is not the Agent's, while the volume holding that home stays unread. Move it to the vm backend with the runtime migration of the release this install runs now, then upgrade."
	}
	if err := r.updateStatus(ctx, agent.Name, func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReady, false, "AllPodsReady", apiv1.ReasonContainerBackendRemoved, msg, agent.Generation)
	}); err != nil {
		return fmt.Errorf("agent %s: publishing the removed container backend: %w", agent.Name, err)
	}
	return nil
}

func (r *AgentReconciler) backendHealthy() error {
	if r.backend == nil {
		return nil
	}
	return r.backend.Healthy()
}

// UNIT_BOUNDARY_DESCRIPTION: whether the agent cache can answer at all. A reconciler built without one — the tests — reads agents live, so it can always answer.
func (r *AgentReconciler) agentCacheReady() bool {
	return r.agentCache == nil || r.agentCacheSynced == nil || r.agentCacheSynced()
}

// UNIT_BOUNDARY_DESCRIPTION: whether the UserBudget cache may answer a memory pass: only a listed one, since
// UNIT_BOUNDARY_DESCRIPTION: an unlisted cache says every owner has no budget. A reconciler built without one —
// UNIT_BOUNDARY_DESCRIPTION: the tests, and every install whose store is the rows — reads the budget live.
func (r *AgentReconciler) budgetCacheReady() bool {
	return r.budgetCache != nil && r.budgetCacheSynced != nil && r.budgetCacheSynced()
}

// UNIT_BOUNDARY_DESCRIPTION: a reconcile reads an agent's pods up to three times, and every change to those pods already requeues the agent through the pod informer, so the informer's cache answers instead of the API server. A reconciler built without the cache — the tests — reads them live.
func (r *AgentReconciler) WithPodCache(lister corelisters.PodLister) *AgentReconciler {
	r.podCache = lister
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: a vm agent's reconcile read its gateway StatefulSet about four times and its owner's runner Deployment twice, each a live GET, so informer caches answer instead. The cache is wrapped so a reconcile reads its own writes: right after an update the informer can still hold the version before it, and a readiness check on that version would see a pod on the old template as current. A write sent from a stale read fails on its resourceVersion, and the write is then tried again from a live read. A reconciler built without the caches — the tests — reads live.
func (r *AgentReconciler) WithStatefulSetCache(informer cache.SharedIndexInformer) *AgentReconciler {
	r.statefulSets = readsOwnWrites(informer)
	return r
}

func (r *AgentReconciler) WithRunnerCaches(deployments cache.SharedIndexInformer, pods corelisters.PodLister) *AgentReconciler {
	r.runnerDeploys = readsOwnWrites(deployments)
	r.runnerPodCache = pods
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: every reconcile listed its owner's credential Secrets live, and the controller already watches those Secrets to reconcile the agents that use them, so that watch's cache answers instead. A reconciler built without it — the tests — lists live.
func (r *AgentReconciler) WithCredentialCache(lister corelisters.SecretLister) *AgentReconciler {
	r.credentialCache = lister
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: a steady vm agent's reconcile compared its ServiceAccount, its Service, its gateway NetworkPolicy, its leaf Certificate and its envoy bootstrap ConfigMap against a live GET every time, and its owner's runner Service and runner Certificate the same — around ten calls per agent per reconcile, which a fleet multiplies. These informer caches answer that comparison instead, through applyResource's cache-first path: a cached copy that says the object is current costs no call, and anything else is read live, so no write is ever sent from the cache's copy. Each is wrapped so a reconcile reads its own writes, since the programme that decides the next value may run before the informer has seen the last one. A reconciler built without them — the tests — reads every one of these live.
func (r *AgentReconciler) WithChildCaches(
	configMaps, agentServices, runnerServices, agentAccounts, networkPolicies, certificates cache.SharedIndexInformer,
) *AgentReconciler {
	r.configMapCache = newChildObjects[*corev1.ConfigMap](configMaps)
	r.agentServiceCache, r.runnerServiceCache = newChildObjects[*corev1.Service](agentServices), newChildObjects[*corev1.Service](runnerServices)
	r.agentAccountCache = newChildObjects[*corev1.ServiceAccount](agentAccounts)
	r.networkPolicyCache = newChildObjects[*networkingv1.NetworkPolicy](networkPolicies)
	r.certificateCache = newChildObjects[*unstructured.Unstructured](certificates)
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent's two AuthorizationPolicies live in the release namespace beside the api-server, and a steady reconcile compared both against a live read. The release-namespace watch answers that comparison through applyResource's cache-first path, and a policy it does not hold, or holds changed, is read live and written from that read. The watch is not waited for at startup, since an install without Istio serves no such resource. A reconciler built without the cache — the tests — reads live.
func (r *AgentReconciler) WithAuthzPolicyCache(informer cache.SharedIndexInformer) *AgentReconciler {
	r.authzPolicyCache = newChildObjects[*unstructured.Unstructured](informer)
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: a kind this controller deletes itself is told to that kind's cache, by the name the delete used: the informer holds the object until its own delete event arrives, and a create needed in that window — an owner's runner rebuilt, an agent moving back off its owner gateway — would otherwise be skipped as unchanged. A kind that is not cached is left alone, and a Service is forgotten in both Service caches, since the caller names it by kind.
func (r *AgentReconciler) forgotChild(namespace, kind, name string) {
	switch kind {
	case "ConfigMap":
		r.configMapCache.forgot(namespace, name)
	case "Certificate":
		r.certificateCache.forgot(namespace, name)
	case "NetworkPolicy":
		r.networkPolicyCache.forgot(namespace, name)
	case "Service":
		r.agentServiceCache.forgot(namespace, name)
		r.runnerServiceCache.forgot(namespace, name)
	case "ServiceAccount":
		r.agentAccountCache.forgot(namespace, name)
	case "AuthorizationPolicy":
		r.authzPolicyCache.forgot(namespace, name)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: a not-ready agent's reconcile asks about a node, and the requeue behind it runs from three seconds to a minute, so on a lost node the ask scales with the number of agents waiting there. The node watch answers instead, as the runner pods' cache does, and its sync decides whether it can answer at all: a watch that has not synced reads as a node that cannot be read, never as a node that is gone. The cache is not waited for at startup, since a cluster without the node read permission must still run everything else. A reconciler built without the cache — the tests — reads nodes live.
func (r *AgentReconciler) WithNodeCache(lister corelisters.NodeLister, synced cache.InformerSynced) *AgentReconciler {
	r.nodeCache, r.nodeCacheSynced = lister, synced
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: an object written here is served from the write's response until the informer holds a newer one. Adds are not served: an object the informer does not hold, because it was just created or just deleted, reads as missing, and the create that follows fails as already existing and is tried again live.
func readsOwnWrites(informer cache.SharedIndexInformer) cache.MutationCache {
	return cache.NewIntegerResourceVersionMutationCacheWithOptions(logr.FromSlogHandler(slog.Default().Handler()), informer.GetStore(),
		cache.MutationCacheOptions{TTL: time.Minute, MaxCacheSize: 1000})
}

func cachedGet[T runtime.Object](c cache.MutationCache, resource schema.GroupResource, namespace, name string, live func() (T, error)) (T, error) {
	var none T
	if c == nil {
		return live()
	}
	obj, ok, err := c.GetByKey(namespace + "/" + name)
	if err != nil {
		return none, err
	}
	if !ok {
		return none, errors.NewNotFound(resource, name)
	}
	return obj.(T).DeepCopyObject().(T), nil
}

func (r *AgentReconciler) statefulSet(ctx context.Context, name string, fromCache bool) (*appsv1.StatefulSet, error) {
	c := r.statefulSets
	if !fromCache {
		c = nil
	}
	return cachedGet(c, appsv1.Resource("statefulsets"), r.config.Namespace, name, func() (*appsv1.StatefulSet, error) {
		return r.client.AppsV1().StatefulSets(r.config.Namespace).Get(ctx, name, metav1.GetOptions{})
	})
}

// UNIT_BOUNDARY_DESCRIPTION: the reconciler's clock, so a test drives the repair pacing without waiting for it.
func (r *AgentReconciler) clockNow() time.Time {
	if r.clock != nil {
		return r.clock()
	}
	return time.Now()
}

// UNIT_BOUNDARY_DESCRIPTION: how work the reconciler starts outside a reconcile — a machine watch — puts an Agent back on the queue, and the lifetime that work is bound to: the leader context, so it ends with the leadership that owns the queue. A requeue with no delay says the machine moved, which a person waiting on a wake needs now; a delayed one is a poll and can wait its turn.
func (r *AgentReconciler) WithRequeue(lifetime context.Context, fn func(name string, after time.Duration)) *AgentReconciler {
	r.lifetime = lifetime
	r.requeue = fn
	return r
}

// UNIT_BOUNDARY_DESCRIPTION: the Ready reasons a parked agent carries: its start was refused or waits for the node, its storage or its owner's room, and the parked tick asks again. A reason that is not one of these is a start that got in, so the agent's own activity is what says it runs; and an agent with no Ready condition at all has never started, which is a start to make.
func parkedReadyReason(reason string) bool {
	switch reason {
	case apiv1.ReasonOverBudget, apiv1.ReasonAwaitingAllocation, apiv1.ReasonAwaitingWarmUp, apiv1.ReasonAwaitingMemory, apiv1.ReasonAllocationUnreadable, vmrunner.ReasonStorageFull:
		return true
	}
	return false
}

func (r *AgentReconciler) Reconcile(ctx context.Context, agent *apiv1.Agent) (err error) {
	name := agent.Name
	var secretRefused string
	defer func() {
		if err == nil && secretRefused != "" {
			err = r.setError(ctx, name, secretRefused)
		}
	}()
	timer := newReconcileTimer(ctx, "agent", name)
	defer timer.done()

	owner := agent.Labels[envoyOwnerLabel]

	// UNIT_BOUNDARY_DESCRIPTION: a store that cannot answer is no basis for a decision that stops, moves or deletes anything. The reconcile retries instead, so a database outage leaves every machine exactly as it was.
	if err := r.backendHealthy(); err != nil {
		return fmt.Errorf("agent %s: %w", name, err)
	}

	// UNIT_BOUNDARY_DESCRIPTION: the container backend and its runtime migration are gone from this release, so the only thing this reconcile could do for an Agent still on it is boot a machine on a home its data is not on and leave the volume that holds the home unread. The move exists only on the release before this one, and only an operator can make it there, so the Agent is refused before anything is created, stopped or deleted for it — the fleet around it keeps reconciling, and one such Agent appearing after this controller started (a restore, the previous api-server during a rollout) is refused the same way rather than booted.
	if r.specFromCustomResources() && !agent.Spec.IsVM() {
		return r.refuseContainerBackend(ctx, agent)
	}

	ownerRef, err := r.childrenOwner(ctx, agent)
	if err != nil {
		return err
	}
	agentSpec := &agent.Spec

	credentialSecrets, err := r.listAgentCredentialSecrets(ctx, name, owner, agentSpec)
	if err != nil {
		return r.setError(ctx, name, fmt.Sprintf("listing credential secrets: %v", err))
	}
	timer.mark("credentials")

	bootstrapCM, err := BuildEnvoyBootstrapConfigMap(name, r.config, ownerRef, credentialSecrets, agentSpec.L7Hosts, gatewayChoicesOf(agent))
	if err != nil {
		return r.setError(ctx, name, fmt.Sprintf("rendering envoy bootstrap: %v", err))
	}
	var liveGatewaySvc *corev1.Service
	onOwnerGateway, err := r.onOwnerGateway(ctx, name)
	if err != nil {
		return r.setError(ctx, name, fmt.Sprintf("reading gateway service: %v", err))
	}
	ownerGatewayOn := r.ownerGatewayOn(owner)
	moved := onOwnerGateway && ownerGatewayOn
	if !moved {
		r.ownGatewayGone.Delete(name)
	}
	ownGateway := func(apply func() error) func() error {
		if moved {
			return func() error { return nil }
		}
		return apply
	}
	// UNIT_BOUNDARY_DESCRIPTION: the leaf the stamp read this pass, handed to the machine's CA below.
	var leafRead *corev1.Secret
	err = concurrently(
		ownGateway(func() error {
			if err := r.applyConfigMap(ctx, bootstrapCM); err != nil {
				return fmt.Errorf("applying envoy bootstrap: %v", err)
			}
			return nil
		}),
		ownGateway(func() error {
			cert := BuildEnvoyLeafCertificate(name, r.config, ownerRef, credentialSecrets, agentSpec.L7Hosts)
			if cert == nil {
				return nil
			}
			if err := r.applyCertificate(ctx, cert); err != nil {
				return fmt.Errorf("applying envoy leaf certificate: %v", err)
			}
			// UNIT_BOUNDARY_DESCRIPTION: the stamp hands the pass the Secret it read live, written or not, so the machine's CA in this same pass is that read rather than a copy the watch served before it; a leaf not issued yet stays the pending case it was.
			leaf, err := r.ensureSecretOwnerReference(ctx, EnvoyLeafSecretName(name), nil, ownerRef)
			if err != nil && !errors.IsNotFound(err) {
				slog.Warn("setting owner ref on envoy leaf TLS Secret; will retry on next reconcile",
					"agent", name, "error", err)
			}
			leafRead = leaf
			return nil
		}),
		ownGateway(func() error { return r.ensureServiceAccount(ctx, name, ownerRef) }),
		func() error {
			policy := BuildHarnessAuthorizationPolicy(name, r.config, agent.Namespace, ownerRef)
			if ownerGatewayOn || onOwnerGateway {
				admitOwnerGateway(policy, name, r.config.PrincipalFor(ownerGatewayName(r.config.ReleaseName, owner)))
			}
			if moved {
				dropOwnPrincipal(policy)
			}
			if err := r.applyUnstructured(ctx, AuthzPolicyGVR, policy); err != nil {
				return fmt.Errorf("applying harness authz policy: %v", err)
			}
			return nil
		},
		ownGateway(func() error {
			policy := BuildGatewayNetworkPolicy(name, owner, r.config, ownerRef)
			if err := r.applyNetworkPolicy(ctx, policy); err != nil {
				return err
			}
			r.deleteLegacyGatewayPolicies(ctx, name, "-gateway-ingress", policy)
			return nil
		}),
		func() (err error) {
			if liveGatewaySvc, err = r.reconcileGatewayService(ctx, BuildGatewayService(name, r.config, ownerRef), owner); err != nil {
				return fmt.Errorf("ensuring gateway service: %v", err)
			}
			return nil
		},
	)
	if err != nil {
		return r.setError(ctx, name, err.Error())
	}
	if onOwnerGateway && !r.config.VM.Gateway.PerOwner {
		lock := r.ownerLock(owner)
		lock.Lock()
		_, err := r.ensureOwnerGateway(ctx, owner)
		lock.Unlock()
		if err != nil {
			slog.Warn("owner gateway: not applied for the agents still on it", "owner", owner, "agent", name, "error", err)
		}
	}
	timer.mark("agentObjects")

	idleTimeout := effectiveIdleTimeout(agent.Spec.HibernationTimeout, r.config.AgentBase)
	running := shouldRun(agent.Annotations, idleTimeout, time.Now().UTC())

	lastActivity := agent.Annotations[annLastActivity]
	overBudget := ""
	awaiting, awaitingReason := "", ""
	parked := false
	r.clearParkedRetry(name)

	rollRev := agent.Annotations[annRollRev]

	gatewayIP := liveGatewaySvc.Spec.ClusterIP

	if gatewayIP == "" || gatewayIP == corev1.ClusterIPNone {
		return fmt.Errorf("agent %s: gateway Service ClusterIP not yet assigned, requeuing", name)
	}

	hardStop := agent.Annotations[annStopRequested] != ""
	_, served := desiredUpRecord(liveGatewaySvc)
	served = served && ownerGatewayOn
	applyGateway := func() error {
		if served {
			// UNIT_BOUNDARY_DESCRIPTION: only a wake is recorded here. The record is the replica count an own gateway would carry, and applyStatefulSet never scales that count down for a lapsed idle timeout: the idle checker, which also asks agent-runtime whether a turn is running, records the agent down, and a park, a reclaim and a hard stop record it down through scaleAgentPairToZero. Writing false here would stop a working machine on its activity stamp alone. A wake also scales the owner gateway up, since the pod it serves the agent from may be asleep.
			if running && !hardStop {
				woke, err := r.wakeOwnerGateway(ctx, owner, agent)
				if stderrors.Is(err, errAgentDeleted) {
					return err
				}
				if err != nil {
					return r.setError(ctx, name, fmt.Sprintf("recording whether the agent should run: %v", err))
				}
				running = woke
			}
			if moved {
				r.deleteOwnGateway(ctx, name)
			}
			return nil
		}
		if moved {
			// UNIT_BOUNDARY_DESCRIPTION: the agent moved back off its owner gateway after this reconcile skipped writing its bootstrap, so the digest a StatefulSet would carry names bytes the ConfigMap does not hold, and a pod started from it would read an older bootstrap under a template that says otherwise. The next reconcile writes both.
			return fmt.Errorf("agent %s: its gateway moved back after the bootstrap write was skipped, requeuing", name)
		}
		// UNIT_BOUNDARY_DESCRIPTION: a reclaim stamps the agent and scales its gateway to zero under the owner's lock, so a gateway scaled up for this pass's read of the agent is written under it too: an Agent a reclaim holds down is the pass's answer, and the gateway stays down.
		unlock := func() {}
		if running {
			lock := r.ownerLock(owner)
			lock.Lock()
			unlock = lock.Unlock
			live, err := r.liveAgent(ctx, agent)
			if stderrors.Is(err, errAgentDeleted) {
				unlock()
				return err
			}
			if err != nil {
				unlock()
				return r.setError(ctx, name, fmt.Sprintf("re-reading the agent before scaling its gateway up: %v", err))
			}
			holds, err := r.reclaimHolds(ctx, agent, live, true)
			if err != nil {
				unlock()
				return r.setError(ctx, name, fmt.Sprintf("reading whether a reclaim holds the agent before scaling its gateway up: %v", err))
			}
			running = !holds
		}
		machineGatewayIP := gatewayIP
		gatewaySS := BuildGatewayStatefulSet(name, owner, !running, machineGatewayIP, r.config, ownerRef, credentialSecrets, agentSpec.L7Hosts, gatewayChoicesOf(agent))
		stampRollRev(gatewaySS, rollRev)
		stampBootstrapRev(gatewaySS, bootstrapCM)
		err := r.applyStatefulSet(ctx, gatewaySS, running)
		unlock()
		if err != nil {
			return r.setError(ctx, name, fmt.Sprintf("applying gateway statefulset: %v", err))
		}
		if err := r.forceRollStuckPod(ctx, gatewaySS.Namespace, gatewaySS.Name); err != nil {
			slog.Warn("force-rolling stuck gateway pod failed; rollout may be deadlocked",
				"namespace", gatewaySS.Namespace, "statefulset", gatewaySS.Name, "error", err)
		}
		if running {
			recheck, err := r.refreshGatewayCredentials(ctx, gatewaySS.Name, credentialSecrets, time.Now())
			if err != nil {
				slog.Warn("asking the kubelet to refresh gateway credentials failed; the periodic refresh still applies",
					"agent", name, "error", err)
			}
			if recheck > 0 && r.requeue != nil {
				r.requeue(name, recheck)
			}
		}
		timer.mark("gatewayStatefulSet")
		return nil
	}
	// UNIT_BOUNDARY_DESCRIPTION: a waking gateway pod takes longer to start than the machine beside it, mostly for the pod network and the kubelet's relist once a second, so it is scaled up before the runner call. The runner can still refuse a machine for lack of room, so an agent whose last start was refused or is waiting for the node, or one with no status yet, keeps the other order: a parked agent retried every few seconds must not start and stop a gateway pod each time.
	lastReady := apimeta.FindStatusCondition(agent.Status.Conditions, apiv1.ConditionReady)
	// UNIT_BOUNDARY_DESCRIPTION: a start the runner refused for the owner's storage is answered the same way until space frees, so this pass keeps the old order rather than start a gateway pod the refusal will scale down again.
	parkedLast := lastReady != nil && parkedReadyReason(lastReady.Reason)
	runnerAccepted := lastReady != nil && !parkedLast
	gatewayUp := running && !hardStop && runnerAccepted && !served
	if gatewayUp {
		if err := applyGateway(); stderrors.Is(err, errAgentDeleted) {
			return nil
		} else if err != nil {
			return err
		}
		if running {
			if err := r.publishGatewayTurnedReady(ctx, agent); err != nil {
				return fmt.Errorf("agent %s: publishing gateway readiness: %w", name, err)
			}
		}
		timer.mark("gatewayReadiness")
	}
	// UNIT_BOUNDARY_DESCRIPTION: a served agent's wake scales its owner gateway up before the runner call, since that pod's start is most of a warm wake; the readiness publish waits for the runner either way.
	if served && running && !hardStop && runnerAccepted {
		woke, err := r.wakeOwnerGateway(ctx, owner, agent)
		if stderrors.Is(err, errAgentDeleted) {
			return nil
		}
		if err != nil {
			return r.setError(ctx, name, fmt.Sprintf("recording whether the agent should run: %v", err))
		}
		running = woke
	}
	var machine vmrunner.MachineStatus
	var runnerReached bool
	machineRuns := running
	pairAtRest := false
	if !running && !hardStop {
		if machineRuns, err = r.gatewayDesiredUp(ctx, name); err != nil {
			return r.setError(ctx, name, fmt.Sprintf("reading gateway statefulset: %v", err))
		}
		// UNIT_BOUNDARY_DESCRIPTION: a gateway kept up for a start waiting for the node is no awake pair once the wake has lapsed: nobody waits for that start, and asking for it here would boot a machine nobody wants the moment the node grants. The pair is taken down before the runner is asked anything, so the machine is asked to stay stopped.
		if machineRuns && readReason(agent.Status.Conditions, apiv1.ConditionReady) == apiv1.ReasonAwaitingAllocation {
			if err := scaleAgentPairToZero(ctx, r.client, nil, owner, r.config.Namespace, name); err != nil {
				return r.setError(ctx, name, fmt.Sprintf("scaling down the pair of a lapsed wake: %v", err))
			}
			machineRuns = false
		}
		pairAtRest = !machineRuns
	}
	asked := machineRuns
	machine, runnerReached, secretRefused, err = r.reconcileVMAgent(ctx, agent, ownerRef, gatewayIP, &machineRuns, running, leafRead)
	if stderrors.Is(err, errAgentDeleted) {
		return nil
	}
	if asked && !machineRuns {
		running, pairAtRest = false, true
	}
	if stderrors.Is(err, errLeafSecretPending) || stderrors.Is(err, errRunnerTLSPending) {
		r.publishCertificateWait(ctx, agent, err)
		return fmt.Errorf("agent %s: %w, requeuing", name, err)
	}
	if err != nil {
		return r.setMachineError(ctx, agent, err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: the sample is kept under the owner's lock, the one the runner's answer was recorded under, so a pass that read a status before that answer cannot keep the older reading after it.
	machineLock := r.ownerLock(owner)
	machineLock.Lock()
	r.noteMachineUse(name, agent.UID, machine)
	machineLock.Unlock()
	// UNIT_BOUNDARY_DESCRIPTION: the machine's episode is stamped as it is watched, so a kill of the runner can later be held to the machines that were on it: a machine started after a kill is no victim of it, and one booting at the kill is.
	if stamped, err := r.stampMachine(ctx, agent, machine, runnerReached); err != nil {
		slog.Warn("stamping the machine's episode", "agent", name, "error", err)
	} else {
		agent = stamped
	}
	timer.mark("vmMachine")
	// UNIT_BOUNDARY_DESCRIPTION: the hibernation the idle checker or reclaim began, finished once the runner reports the machine stopped; until then the agent reads as not ready, so a wake waits for readiness instead of trusting the first health check answer. It is published on every reconcile of a resting agent rather than only the first, so a kill that took its machine down comes off AgentPodReady once its episode ends: nothing else writes that condition on an agent that stays asleep.
	if pairAtRest && runnerReached && machineStopped(machine) {
		if _, err := r.publishKill(ctx, agent, hibernatedStatus); err != nil {
			return fmt.Errorf("agent %s: publishing hibernation: %w", name, err)
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a start the wave of a restart holds back is
	// UNIT_BOUNDARY_DESCRIPTION: not the owner's memory being full: the machines
	// UNIT_BOUNDARY_DESCRIPTION: the runner is bringing back fill the pool at their
	// UNIT_BOUNDARY_DESCRIPTION: warm-up floors and settle below it, so the start
	// UNIT_BOUNDARY_DESCRIPTION: waits for them rather than hibernate one of them,
	// UNIT_BOUNDARY_DESCRIPTION: and reads as a start in progress so a wake waits for
	// UNIT_BOUNDARY_DESCRIPTION: it. The window is read from the runner pod, so it is
	// UNIT_BOUNDARY_DESCRIPTION: the same one after a controller restart, and past it
	// UNIT_BOUNDARY_DESCRIPTION: the owner's idle agents are the room the start has.
	// UNIT_BOUNDARY_DESCRIPTION: A refusal whose own reclaim hibernated an idle agent
	// UNIT_BOUNDARY_DESCRIPTION: for it is a wait rather than a refusal: the room that
	// UNIT_BOUNDARY_DESCRIPTION: agent holds frees within seconds, so the parked retry
	// UNIT_BOUNDARY_DESCRIPTION: starts this one by itself and the owner is not asked to
	// UNIT_BOUNDARY_DESCRIPTION: free room the platform is making. It is read as a start
	// UNIT_BOUNDARY_DESCRIPTION: in progress, and asked for again at the machine watch's
	// UNIT_BOUNDARY_DESCRIPTION: cadence so it does not wait the half minute of the parked
	// UNIT_BOUNDARY_DESCRIPTION: tick. A refusal nothing has freed room for inside
	// UNIT_BOUNDARY_DESCRIPTION: memoryReclaimWait is the pool's again: it reads
	// UNIT_BOUNDARY_DESCRIPTION: OverBudget with the message that says what frees it, so a
	// UNIT_BOUNDARY_DESCRIPTION: pool that cannot hold the start never reads as a start
	// UNIT_BOUNDARY_DESCRIPTION: that is merely slow. A plan the runner did not refuse for room
	// UNIT_BOUNDARY_DESCRIPTION: is a start that got in or one that stopped, so its wait ends with
	// UNIT_BOUNDARY_DESCRIPTION: it: a refusal after it is a new question rather than the wait of
	// UNIT_BOUNDARY_DESCRIPTION: the room freed before. The wait is stamped by the agents the
	// UNIT_BOUNDARY_DESCRIPTION: reclaim put to sleep, before a later one's failure ends this
	// UNIT_BOUNDARY_DESCRIPTION: pass: those side effects stand, so the retry finds the room
	// UNIT_BOUNDARY_DESCRIPTION: and this start is no more a refusal than if every agent had
	// UNIT_BOUNDARY_DESCRIPTION: gone to sleep.
	if machine.Reason == vmrunner.ReasonOutOfCapacity {
		running, parked = false, true
		r.recordParkedRetry(name)
		if r.runnerWarmingUp(ctx, owner) {
			awaiting, awaitingReason = vmAwaitingWarmUpMessage, apiv1.ReasonAwaitingWarmUp
		} else {
			r.retryMemoryWait(ctx, name)
			freed, err := r.reclaimForRefusedStart(ctx, agent, owner, func() (int, error) { return r.runnerLimitMiB(ctx, owner) })
			if freed > 0 {
				_ = r.noteMemoryWait(ctx, name)
			}
			waiting := freed > 0 || r.memoryWaiting(agent)
			if waiting {
				// UNIT_BOUNDARY_DESCRIPTION: the wait this start has had is all it gets: past
				// UNIT_BOUNDARY_DESCRIPTION: it the refusal is the pool's rather than the start
				// UNIT_BOUNDARY_DESCRIPTION: of a grace of its own.
				r.markMemoryGraced(name, agent.UID, lastActivity)
			} else if waiting = r.memoryGrace(name, agent.UID, lastActivity); !waiting {
				if clearErr := r.clearMemoryWait(ctx, agent); clearErr != nil && err == nil {
					err = clearErr
				}
			}
			if err != nil {
				return fmt.Errorf("agent %s: reclaiming runner memory: %w", name, err)
			}
			if waiting {
				awaiting, awaitingReason = vmAwaitingMemoryMessage, apiv1.ReasonAwaitingMemory
				if r.requeue != nil {
					r.requeue(name, vmReadinessPoll)
				}
			} else {
				overBudget = r.vmMemoryFullMessage(ctx, agent, owner)
			}
		}
	} else if err := r.clearMemoryWait(ctx, agent); err != nil {
		return fmt.Errorf("agent %s: clearing the memory wait: %w", name, err)
	} else {
		// UNIT_BOUNDARY_DESCRIPTION: a start that got in or stopped ends the memory refusal of this Agent, and the grace spent on one of its starts with it.
		r.clearMemoryGrace(name, agent.UID)
	}
	// UNIT_BOUNDARY_DESCRIPTION: a start the runner's own limit had room for and the node had not yet granted is not the owner's memory being full: the controller asks the node for that memory with an in-place resize in this same reconcile, so the Agent is retried at the machine watch's cadence rather than at the parked tick, and the owner's idle agents are not hibernated for room the node is already being asked for. It is published under its own reason, so a wake waits for the start instead of failing on it.
	startWaitSpent := r.allocationWaitSpent(name, running && machine.Reason == vmrunner.ReasonAwaitingAllocation && !holdsMemory(machine.State))
	if machine.Reason == vmrunner.ReasonAwaitingAllocation {
		// UNIT_BOUNDARY_DESCRIPTION: an answer about a machine that is still coming up is never parked: parking stops the machine, and a boot or a restart the runner already admitted runs to completion whatever this second answer says. A runner current with this controller lets such a machine through instead of answering, and one from before it answers exactly here, so this is where the exemption is kept for the rollout rather than in the runner alone.
		bootInFlight := holdsMemory(machine.State)
		if !bootInFlight {
			running, parked, awaiting, awaitingReason = false, true, vmAwaitingAllocationMessage, apiv1.ReasonAwaitingAllocation
			r.recordParkedRetry(name)
		}
		if r.requeue != nil {
			r.requeue(name, vmReadinessPoll)
		}
		// UNIT_BOUNDARY_DESCRIPTION: a grant below what one more machine costs is answered by asking the node for less, not by freeing anything: an idle agent hibernated now is taken away while the smaller ask is still on its way, and the two would have fitted. The reclaim starts once this same ask has been with the node for a grace and the node still has not granted it, where the owner's idle agents are the only room left. It also starts once this start has waited a grace in all, whatever the asks did meanwhile: each changed ask begins a grace of its own, and an ask the controller's count reads as covered is never recorded at all, so without this bound a start could wait past the wake that asked for it.
		stepGraceOver := r.runnerResizePending(ctx, owner) && !r.reclaimWaitsForTheReducedAsk(owner)
		if !bootInFlight && (startWaitSpent || stepGraceOver) {
			if _, err := r.reclaimForAllocationWait(ctx, agent, owner); err != nil {
				return fmt.Errorf("agent %s: reclaiming runner memory: %w", name, err)
			}
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a start the runner refused because the owner's storage is full holds nothing, so the Agent is parked with the runner's own explanation: the gateway comes down with the machine it proxies, and the parked tick asks again, which is what starts the Agent once space frees. Only a start of an Agent that should run is parked, and only when the machine is stopped or absent: an Agent that should be asleep keeps the hibernation it is already under, since a refusal from a machine it asked to keep stopped must not wake its status between the two, and a machine in any other state may still hold memory, which parking halts.
	if running && machine.Reason == vmrunner.ReasonStorageFull && machineStopped(machine) {
		running, parked, awaiting, awaitingReason = false, true, machine.Message, vmrunner.ReasonStorageFull
		r.recordParkedRetry(name)
	}
	// UNIT_BOUNDARY_DESCRIPTION: not every refusal is parked. One the worker settles after the put that launched it — the node's image cache with no room, every port the runner offers taken, an image the cache cannot fetch, a boot that failed — arrives behind an attempt, and parking is decided from an answer whose machine reads stopped or absent. It is published as the runner gave it instead: the reason and its message go on the Agent's conditions, the machine it describes is left as it is, and nothing is hibernated for it. The platform does not free room for a cache by stopping agents — an eviction does that, from the trees no machine runs — and a port is released only by a delete, so the refusal is retried at the health poll a minute on, like any other answer about a machine that is not ready.
	// UNIT_BOUNDARY_DESCRIPTION: a start held on a node that has not reported what it granted keeps holding past the bound, but it stops promising an automatic start in seconds: it is published under a reason of its own that names the problem and is retried at the parked tick, so a person sees the diagnosis instead of a start that reads as coming up for ever.
	if machine.Reason == apiv1.ReasonAllocationUnreadable {
		running, parked, awaiting, awaitingReason = false, true, vmAllocationUnreadableMessage, apiv1.ReasonAllocationUnreadable
		r.recordParkedRetry(name)
	}

	// UNIT_BOUNDARY_DESCRIPTION: only this agent's own pass moves it onto its owner gateway. The workqueue serializes one agent's passes, so the move cannot race this one, which is what a move from a sibling's pass or from the rollout sweep did: it could record a desired-up the agent's own pass was about to overwrite, or move an agent this pass is parking and record it up. The move renders the owner gateway itself, under its lock, since the render this pass already made runs before the pass knows whether it parks, and a failed one only logs. The slot its Service records is what the move maps, and an agent without one has not been rendered yet, so its next pass comes back to it. The own gateway's objects stay until the next pass reads the Service as moved, so its leaf outlives this pass by one while cert-manager issues the owner gateway's.
	if !served && ownerGatewayOn && !hardStop && !parked {
		movedOn, err := r.moveOntoOwnerGateway(ctx, owner, agent, running)
		if err != nil {
			// UNIT_BOUNDARY_DESCRIPTION: an Agent replaced under its name is not this pass's to publish on, the refusal of the one it read included.
			secretRefused = ""
			return nil
		}
		if movedOn {
			served = true
			timer.mark("ownerGatewayMove")
		} else if running && r.requeue != nil {
			r.requeue(name, ownerListenerRecheck)
		}
	}
	if !gatewayUp || !running || served {
		if err := applyGateway(); stderrors.Is(err, errAgentDeleted) {
			secretRefused = ""
			return nil
		} else if err != nil {
			return err
		}
	}

	if hardStop {
		if _, err := hibernateAgentPair(ctx, r.client, r.backend, r.HaltMachine, owner, r.config.Namespace, name); err != nil {
			return r.setError(ctx, name, fmt.Sprintf("stopping agent: %v", err))
		}
		if r.ownerGatewayServes() {
			r.syncOwnerGatewayReplicas(ctx, owner, name)
		}
		err = r.publishReconciled(ctx, agent)
		timer.mark("hardStop")
		return err
	}

	if running {
		err = r.publishVMReadiness(ctx, agent, machine, runnerReached)
		timer.mark("readiness")
		return err
	}
	if machineRuns && !parked {
		if published, err := r.publishKeptUpReadiness(ctx, agent, owner, machine, runnerReached); published || err != nil {
			timer.mark("readiness")
			return err
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a start waiting for the node's grant keeps the gateway a wake started ahead of the runner call: the node grants within seconds, and taking the gateway down would make the wake wait for a second gateway start and the node create its pod twice. Its retries keep the parked order and start no gateway, so none is cycled, and the start it waits for holds nothing to stop. Once the wake's activity has lapsed nobody waits for that start, and the gateway goes down as before, or the pair it keeps awake would start a machine nobody asked for when the grant lands.
	if parked && (awaitingReason != apiv1.ReasonAwaitingAllocation || !shouldRun(agent.Annotations, idleTimeout, time.Now().UTC())) {
		if err := scaleAgentPairToZero(ctx, r.client, r.HaltMachine, owner, r.config.Namespace, name); err != nil {
			return r.setError(ctx, name, fmt.Sprintf("scaling down parked agent pair: %v", err))
		}
		if r.ownerGatewayServes() {
			r.syncOwnerGatewayReplicas(ctx, owner, name)
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a refusal for room and a start waiting for the node are published under their own reason on Ready, which is what the budget surfaces and the parked retry read, and the kill goes on AgentPodReady in the same update, so the owner still hears what took their machine down.
	own := func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReconciled, true, "Reconciled", "", "", agent.Generation)
		s.ObservedGeneration = agent.Generation
	}
	switch {
	case overBudget != "":
		own = func(s *apiv1.AgentStatus) { parkStatus(s, agent.Generation, apiv1.ReasonOverBudget, overBudget) }
		timer.mark("overBudget")
	case awaiting != "":
		own = func(s *apiv1.AgentStatus) { parkStatus(s, agent.Generation, awaitingReason, awaiting) }
		timer.mark("awaitingAllocation")
	default:
		timer.mark("reconciled")
	}
	_, err = r.publishKill(ctx, agent, own)
	return err
}

// UNIT_BOUNDARY_DESCRIPTION: whether the idle checker has yet to hibernate the Agent, read off its gateway, which the checker scales to zero with the machine. A lapsed idle timeout alone must not stop a vm machine, as it never scales a container down: only the checker also asks agent-runtime whether it is busy. A gateway at zero whose machine did not stop, because the runner was unreachable, is stopped here on the next reconcile. It is read live: the checker scales the gateway down and then writes the status that requeues the Agent, and a cache that has not seen the scale yet would start the machine the checker just stopped.
// UNIT_BOUNDARY_DESCRIPTION: a machine kept up past its idle timeout, until the idle check decides on it, is published as the machine it is: the readiness a start cut short left behind would otherwise read as a boot in progress until the machine stops. The idle check and the reclaim stop a pair under the owner's lock, so the pair is read again under it, and a hibernation that landed since this reconcile read the pair keeps its status.
func (r *AgentReconciler) publishKeptUpReadiness(ctx context.Context, agent *apiv1.Agent, owner string, machine vmrunner.MachineStatus, runnerReached bool) (bool, error) {
	lock := r.ownerLock(owner)
	lock.Lock()
	defer lock.Unlock()
	awake, err := r.gatewayDesiredUp(ctx, agent.Name)
	if err != nil || !awake {
		return false, err
	}
	return true, r.publishVMReadiness(ctx, agent, machine, runnerReached)
}
func (r *AgentReconciler) publishReadinessOf(ctx context.Context, agent *apiv1.Agent, agentReady bool, agentFailReason, agentFailMsg string, restartsObserved bool, agentRestarts int32, agentRestartReason string, also ...func(*apiv1.AgentStatus)) error {
	name := agent.Name
	gen := agent.Generation
	gatewayReady, gatewayFailReason, gatewayFailMsg := r.gatewayReadiness(ctx, agent)
	ready := agentReady && gatewayReady

	return r.updateStatus(ctx, name, func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionAgentPodReady, agentReady, "PodReady", agentFailReason, agentFailMsg, gen)
		setStatusCondition(s, apiv1.ConditionGatewayPodReady, gatewayReady, "PodReady", gatewayFailReason, gatewayFailMsg, gen)
		setStatusCondition(s, apiv1.ConditionReady, ready, "AllPodsReady", "PodsNotReady", "", gen)
		setStatusCondition(s, apiv1.ConditionReconciled, true, "Reconciled", "", "", gen)
		if restartsObserved {
			s.AgentPodRestarts = agentRestarts
			s.AgentPodRestartReason = agentRestartReason
		}
		for _, mutate := range also {
			mutate(s)
		}
		s.ObservedGeneration = gen
	})
}

// UNIT_BOUNDARY_DESCRIPTION: on a wake the gateway pod is usually the last of the pair to turn ready, and the reconcile its readiness starts spends 100-300 ms on the runner call and the remaining applies before the full readiness publish. When the status already holds the agent side ready for this generation and only the gateway is missing, the gateway turning ready is published as soon as its StatefulSet is applied, by the same check the full publish makes; the rest of the reconcile then confirms or corrects it. The status is checked again as read for the write, so a reconcile working from a stale cache never publishes over a newer status.
func (r *AgentReconciler) publishGatewayTurnedReady(ctx context.Context, agent *apiv1.Agent) error {
	gen := agent.Generation
	pending := func(s *apiv1.AgentStatus) bool {
		agentSide := apimeta.FindStatusCondition(s.Conditions, apiv1.ConditionAgentPodReady)
		return s.ObservedGeneration == gen && agentSide != nil && agentSide.Status == metav1.ConditionTrue && agentSide.ObservedGeneration == gen &&
			apimeta.IsStatusConditionTrue(s.Conditions, apiv1.ConditionReconciled) &&
			!apimeta.IsStatusConditionTrue(s.Conditions, apiv1.ConditionGatewayPodReady)
	}
	if !pending(&agent.Status) || !r.podCurrentAndReady(ctx, GatewayName(agent.Name)) {
		return nil
	}
	return r.updateStatus(ctx, agent.Name, func(s *apiv1.AgentStatus) {
		if pending(s) {
			setStatusCondition(s, apiv1.ConditionGatewayPodReady, true, "PodReady", "", "", gen)
			setStatusCondition(s, apiv1.ConditionReady, true, "AllPodsReady", "", "", gen)
		}
	})
}

// UNIT_BOUNDARY_DESCRIPTION: how often a served agent's owner-gateway listener is probed while it answers: the drift pass's old cadence for a running agent.
const ownerListenerHealthRecheck = 5 * time.Minute

func (r *AgentReconciler) gatewayReadiness(ctx context.Context, agent *apiv1.Agent) (bool, string, string) {
	if r.ownerGatewayOn(agent.Labels[envoyOwnerLabel]) {
		if svc, err := r.client.CoreV1().Services(r.config.Namespace).Get(ctx, GatewayName(agent.Name), metav1.GetOptions{}); err == nil && svc.Annotations[annOwnerGatewayServed] == "true" {
			if ok, msg := r.ownerListenerCurrent(ctx, agent.Name, svc.Spec.ClusterIP, r.config.EnvoyPort); !ok {
				if r.requeue != nil {
					r.requeue(agent.Name, ownerListenerRecheck)
				}
				if reason, failure, failed := r.ownerGatewayFailure(ctx, agent.Labels[envoyOwnerLabel]); failed {
					return false, reason, failure
				}
				return false, apiv1.ReasonOwnerGatewayListenerStale, msg
			}
			// UNIT_BOUNDARY_DESCRIPTION: a listener that answers the current revision still leaves the provider unbuilt if its credential file arrived late, and the repair for it cannot be made while a rollout has two pods; reporting ready here would hide the one case where traffic is unsigned on a gateway that looks healthy.
			if r.ownerGatewayOwesThisRepair(agent.Labels[envoyOwnerLabel], agent.Name) {
				return false, apiv1.ReasonOwnerGatewayListenerStale, "the owner gateway has not loaded this agent's credentials yet"
			}
			// UNIT_BOUNDARY_DESCRIPTION: one listener can stop answering while the gateway pod, and so its Deployment, stays ready, and only this probe sees it, so a served agent probes again on its own timer rather than on the drift pass, which a settled running agent sits out.
			if r.requeue != nil {
				r.requeue(agent.Name, ownerListenerHealthRecheck)
			}
			return true, "", ""
		}
	}
	if r.podCurrentAndReady(ctx, GatewayName(agent.Name)) {
		return true, "", ""
	}
	reason, msg := r.gatewayNotReadyCause(ctx, GatewayName(agent.Name))
	return false, reason, msg
}

func (r *AgentReconciler) publishReconciled(ctx context.Context, agent *apiv1.Agent) error {
	gen := agent.Generation
	return r.updateStatus(ctx, agent.Name, func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReconciled, true, "Reconciled", "", "", gen)
		s.ObservedGeneration = gen
	})
}

func podStuckOnSupersededRevision(ss *appsv1.StatefulSet, p *corev1.Pod) bool {
	if ss.Status.UpdateRevision == "" || ss.Status.ObservedGeneration != ss.Generation {
		return false
	}
	if p.Labels["controller-revision-hash"] == ss.Status.UpdateRevision {
		return false
	}
	return !isPodReady(*p)
}

func (r *AgentReconciler) gatewayNotReadyCause(ctx context.Context, ssName string) (reason, message string) {
	pod, _ := r.readPod(ctx, ssName)
	if pod == nil {
		return "PodNotReady", ""
	}
	if reason, msg, ok := terminationReason(pod); ok {
		return reason, msg
	}
	ss, err := r.statefulSet(ctx, ssName, true)
	if err != nil || !podStuckOnSupersededRevision(ss, pod) {
		return "PodNotReady", ""
	}
	return apiv1.ReasonStuckOnSupersededRevision, fmt.Sprintf(
		"gateway pod is on superseded revision %s (target %s) and cannot become ready; replacing it",
		pod.Labels["controller-revision-hash"], ss.Status.UpdateRevision)
}

func (r *AgentReconciler) podCurrentAndReady(ctx context.Context, ssName string) bool {
	ss, err := r.statefulSet(ctx, ssName, true)
	if err != nil {
		return false
	}
	if ss.Status.ObservedGeneration != ss.Generation {
		return false
	}
	pod, _ := r.readPod(ctx, ssName)
	if pod == nil || pod.DeletionTimestamp != nil {
		return false
	}
	return isPodReady(*pod) &&
		pod.Labels["controller-revision-hash"] == ss.Status.UpdateRevision
}

func (r *AgentReconciler) readPod(ctx context.Context, ssName string) (*corev1.Pod, error) {
	var pod *corev1.Pod
	var err error
	if r.podCache != nil {
		pod, err = r.podCache.Pods(r.config.Namespace).Get(ssName + "-0")
	} else {
		pod, err = r.client.CoreV1().Pods(r.config.Namespace).Get(ctx, ssName+"-0", metav1.GetOptions{})
	}
	if errors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return pod, nil
}

// UNIT_BOUNDARY_DESCRIPTION: cert-manager does not own the Secrets it issues, so without this an issued Secret outlives what it was issued for. Every reconcile of a running machine read each of these Secrets live to answer whether it is already owned; the watch answers that from the metadata it keeps — with the MutationCache, so the controller's own stamp counts — and the payload the caller already read answers for it too. Anything else is a live read, and the caller is handed what that read found, written or not: a stamp comes back with the payload that was live when it was written, which is newer than a copy the caller took before it. A Secret found deleted is reported as such rather than as a no-op, so a caller holding an older copy stops using it, and its key is remembered against that read.
func (r *AgentReconciler) ensureSecretOwnerReference(ctx context.Context, secretName string, known *corev1.Secret, ownerRef metav1.OwnerReference) (*corev1.Secret, error) {
	if known == nil {
		known, _ = r.cachedSecret(secretName)
	}
	if known != nil && ownedBy(known, ownerRef) {
		return nil, nil
	}
	var live *corev1.Secret
	err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		sec, err := r.client.CoreV1().Secrets(r.config.Namespace).Get(ctx, secretName, metav1.GetOptions{})
		if errors.IsNotFound(err) {
			live = nil
			r.forgetSecretKey(secretName)
			return err
		}
		if err != nil {
			return err
		}
		live = sec
		if ownedBy(sec, ownerRef) {
			return nil
		}
		if r.anchors {
			sec.OwnerReferences = adoptOwnerRefs(sec.OwnerReferences, metav1.OwnerReference{
				APIVersion: ownerRef.APIVersion,
				Kind:       ownerRef.Kind,
				Name:       ownerRef.Name,
				UID:        ownerRef.UID,
			})
		} else {
			sec.OwnerReferences = append(sec.OwnerReferences, metav1.OwnerReference{
				APIVersion: ownerRef.APIVersion,
				Kind:       ownerRef.Kind,
				Name:       ownerRef.Name,
				UID:        ownerRef.UID,
			})
		}
		updated, err := r.client.CoreV1().Secrets(r.config.Namespace).Update(ctx, sec, metav1.UpdateOptions{})
		if errors.IsNotFound(err) {
			// UNIT_BOUNDARY_DESCRIPTION: the Secret was deleted between the read above and this write, so the copy that read returned is one the cluster no longer has: a machine built on its CA would trust a gateway that is gone.
			live = nil
			r.forgetSecretKey(secretName)
			return err
		}
		if err == nil {
			// UNIT_BOUNDARY_DESCRIPTION: the watch's copy is this write's response, so the owner check that follows sees the stamp; the write was built from the read above, whose resourceVersion it carried, so what it holds is what was remembered of it.
			if watch, _ := r.watchingSecret(updated.Name); watch != nil {
				metadata := updated.DeepCopy()
				_, _ = StripAgentSecret(metadata)
				watch.Mutation(metadata)
			}
			live = updated
		}
		return err
	})
	if live != nil {
		r.rememberSecretKey(live, "ca.crt")
	}
	return live, err
}

func ownedBy(sec *corev1.Secret, ownerRef metav1.OwnerReference) bool {
	return slices.ContainsFunc(sec.OwnerReferences, func(ref metav1.OwnerReference) bool { return ref.UID == ownerRef.UID })
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent was created under the deleted Agent's name while its cleanup ran, and owns the machine of that name now.
var errNameTaken = stderrors.New("the name belongs to an agent created since")

// UNIT_BOUNDARY_DESCRIPTION: cleans up after a deleted Agent. It runs on the controller's delete queue rather than in the informer's handler, because removing a vm agent's machine is a call to its owner's runner that can take seconds or fail outright; an error asks the queue to try again later, and every step is safe to repeat. The Agent is read live first, because a queued cleanup can run three quarters of an hour after the delete: a name that another Agent holds now is left alone, with its machine, home and objects, and one the same Agent still holds waits for the queue.
func (r *AgentReconciler) Delete(ctx context.Context, name, owner string, uid types.UID) error {
	if r.anchors {
		return r.deleteByAnchor(ctx, name)
	}
	live, err := r.backend.Get(ctx, name)
	switch {
	case err == nil && live.GetUID() != uid:
		r.forgetIncarnation(name, uid)
		slog.Info("deleted agent cleanup: the name belongs to an agent created since, nothing is removed", "agent", name, "uid", uid, "live", live.GetUID())
		return nil
	case err == nil:
		return fmt.Errorf("the deleted agent is still there")
	case !errors.IsNotFound(err):
		return fmt.Errorf("reading the deleted agent: %w", err)
	}
	r.forgetIncarnation(name, uid)

	if err := r.deleteReleaseNsAgentResources(ctx, name); err != nil {
		slog.Warn("deleted agent cleanup: release-namespace resources remain", "agent", name, "error", err)
	}
	if err := r.deletePVCs(ctx, name); err != nil {
		slog.Warn("deleted agent cleanup: PVCs remain", "agent", name, "error", err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: an Agent of another owner holds its machine on another runner, so it takes the name only on the one runner a host install has.
	err = r.deleteMachine(ctx, name, owner, func(ctx context.Context, runnerOwner string) error {
		switch live, err := r.backend.Get(ctx, name); {
		case err == nil && (r.config.VM.Runner.HostAddress != "" || AgentOwner(live.GetLabels()) == runnerOwner):
			return fmt.Errorf("%w: %s", errNameTaken, live.GetUID())
		case err == nil:
		case !errors.IsNotFound(err):
			return fmt.Errorf("reading the deleted agent: %w", err)
		}
		return nil
	})
	if stderrors.Is(err, errNameTaken) {
		slog.Info("deleted agent cleanup: the name was taken by an agent created since, its machine is left alone", "agent", name, "uid", uid, "error", err)
		return nil
	}
	if err != nil {
		return err
	}
	r.forgetAgent(name)
	r.ownerGatewayGone.Delete(owner)
	return nil
}

func AgentOwner(labels map[string]string) string {
	return labels[envoyOwnerLabel]
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent an Agent Key Secret belongs to, or "" for any other Secret.
func AgentKeyAgent(labels map[string]string) string {
	if labels[envoySecretTypeLabel] != envoySecretTypeAgentKey {
		return ""
	}
	return labels[LabelAgent]
}

// UNIT_BOUNDARY_DESCRIPTION: the resources a release-namespace delete cannot cascade, because owner references do not cross namespaces. The errors are the caller's: with anchors, the anchor is the durable delete marker and one that is removed while these survive is a delete nobody retries.
func (r *AgentReconciler) deleteReleaseNsAgentResources(ctx context.Context, agentName string) error {
	var errs []error
	svcName := r.config.ExtAuthzServiceName(agentName)
	if err := r.client.CoreV1().Services(r.config.ReleaseNamespace).Delete(ctx, svcName, metav1.DeleteOptions{}); err != nil && !errors.IsNotFound(err) {
		errs = append(errs, fmt.Errorf("deleting per-agent ext-authz Service %s: %w", svcName, err))
	}
	for _, name := range []string{agentName + "-harness-allow", agentName + "-extauthz-allow"} {
		if err := r.dynamic.Resource(AuthzPolicyGVR).Namespace(r.config.ReleaseNamespace).
			Delete(ctx, name, metav1.DeleteOptions{}); err != nil && !errors.IsNotFound(err) {
			errs = append(errs, fmt.Errorf("deleting per-agent AuthorizationPolicy %s: %w", name, err))
			continue
		}
		r.forgotChild(r.config.ReleaseNamespace, "AuthorizationPolicy", name)
	}
	return stderrors.Join(errs...)
}

func (r *AgentReconciler) deletePVCs(ctx context.Context, agentName string) error {
	var errs []error
	for _, selector := range []string{LabelAgent + "=" + agentName} {
		pvcs, err := r.client.CoreV1().PersistentVolumeClaims(r.config.Namespace).List(ctx,
			metav1.ListOptions{LabelSelector: selector},
		)
		if err != nil {
			errs = append(errs, fmt.Errorf("listing PVCs for agent %s: %w", agentName, err))
			continue
		}
		for _, pvc := range pvcs.Items {
			if err := r.client.CoreV1().PersistentVolumeClaims(r.config.Namespace).Delete(ctx, pvc.Name, metav1.DeleteOptions{}); err != nil && !errors.IsNotFound(err) {
				errs = append(errs, fmt.Errorf("deleting PVC %s: %w", pvc.Name, err))
			}
		}
	}
	return stderrors.Join(errs...)
}

// UNIT_BOUNDARY_DESCRIPTION: the sweep collects only the leaves this platform labelled, which cert-manager copies from their Certificate onto the Secret it issues, so a Secret of another product's Certificate in the same namespace is never a candidate and no Secret payload enters the controller: the list carries metadata, and the type field selector keeps everything that is not a certificate Secret out of it. A Secret whose label does not name its own leaf, as a stale label does, is skipped.
// UNIT_BOUNDARY_DESCRIPTION: leaves issued before their Certificate carried the label have none, and are left alone. An orphan among them is removed by Kubernetes GC through its owner reference to the Agent, and cert-manager copies the label onto a live leaf from the next renewal, or as soon as its Certificate is written again.
func (r *AgentReconciler) ReconcileOrphanLeafSecrets(ctx context.Context) {
	if err := r.assertStoreAbsorbed(ctx); err != nil {
		slog.Warn("orphan leaf Secret GC: skipped, the Agent store is not the absorbed one", "error", err)
		return
	}
	leaves, err := r.meta.Resource(secretsGVR).Namespace(r.config.Namespace).List(ctx, metav1.ListOptions{
		LabelSelector: labelEnvoyLeaf,
		FieldSelector: "type=" + string(corev1.SecretTypeTLS),
	})
	if err != nil {
		slog.Warn("orphan leaf Secret GC: listing leaf Secrets failed", "error", err)
		return
	}
	type leafSecret struct {
		object *metav1.PartialObjectMetadata
		agent  string
	}
	var candidates []leafSecret
	for i := range leaves.Items {
		object := &leaves.Items[i]
		agent := object.Labels[labelEnvoyLeaf]
		if agent == "" || object.Name != EnvoyLeafSecretName(agent) {
			continue
		}
		candidates = append(candidates, leafSecret{object: object, agent: agent})
	}
	// UNIT_BOUNDARY_DESCRIPTION: the fleet is the shortcut only where the rows are the authority, which is also
	// UNIT_BOUNDARY_DESCRIPTION: the side that has a leaf Secret per Agent: on the custom resources every candidate
	// UNIT_BOUNDARY_DESCRIPTION: is read live, as before, so a failed bulk list costs no collection there.
	var agents map[string]types.UID
	if r.anchors && len(candidates) > 0 {
		if agents, err = r.incarnationsOf(ctx); err != nil {
			slog.Warn("orphan leaf Secret GC: listing Agents failed", "error", err)
			return
		}
	}
	deleted := 0
	for _, one := range candidates {
		if _, live := agents[one.agent]; live {
			continue
		}
		_, err := r.backend.Get(ctx, one.agent)
		if err == nil {
			continue
		}
		if !errors.IsNotFound(err) {
			slog.Warn("orphan leaf Secret GC: API lookup failed", "agent", one.agent, "error", err)
			continue
		}
		uid, version := one.object.UID, one.object.ResourceVersion
		err = r.deleteSecret(ctx, one.object.Name, metav1.DeleteOptions{
			Preconditions: &metav1.Preconditions{UID: &uid, ResourceVersion: &version},
		})
		if errors.IsConflict(err) {
			continue
		}
		if err != nil {
			slog.Warn("orphan leaf Secret GC: delete failed", "secret", one.object.Name, "agent", one.agent, "error", err)
			continue
		}
		slog.Info("orphan leaf Secret GC: deleted Secret for missing agent", "secret", one.object.Name, "agent", one.agent)
		deleted++
	}
	if deleted > 0 {
		slog.Info("orphan leaf Secret GC: sweep complete", "deleted", deleted, "scanned", len(candidates))
	}
}

func (r *AgentReconciler) setError(ctx context.Context, name, msg string) error {
	if err := r.updateStatus(ctx, name, func(s *apiv1.AgentStatus) {
		if c := apimeta.FindStatusCondition(s.Conditions, apiv1.ConditionReconciled); c != nil && c.Reason == "BackoffLimitExceeded" {
			return
		}
		setStatusCondition(s, apiv1.ConditionReconciled, false, "Reconciled", "ReconcileError", msg, 0)
	}); err != nil {
		slog.Warn("writing agent reconcile-error status", "agent", name, "error", err)
	}
	return fmt.Errorf("agent %s: %s", name, msg)
}

func (r *AgentReconciler) SetBackoffExceeded(ctx context.Context, name string, cause error) {
	msg := fmt.Sprintf("reconcile keeps failing, retrying with capped backoff: %v", cause)
	if err := r.updateStatus(ctx, name, func(s *apiv1.AgentStatus) {
		setStatusCondition(s, apiv1.ConditionReconciled, false, "Reconciled", "BackoffLimitExceeded", msg, 0)
	}); err != nil {
		slog.Warn("writing agent backoff-exceeded status", "agent", name, "error", err)
	}
}

func stampRollRev(ss *appsv1.StatefulSet, rollRev string) {
	if rollRev == "" {
		return
	}
	if ss.Spec.Template.Annotations == nil {
		ss.Spec.Template.Annotations = map[string]string{}
	}
	ss.Spec.Template.Annotations[annRollRev] = rollRev
}

// UNIT_BOUNDARY_DESCRIPTION: writes an agent's or gateway's StatefulSet only when it would change. Every reconcile renders both, and one agent worker serves many owners, so an update that waits holds up the start of every agent behind it on that worker. An update waits for every admission webhook that matches StatefulSets, even when it changes nothing, and a webhook whose service has no ready endpoint can hold it until the webhook's timeout (10-12 s measured). The stored template carries the API server's defaults and never equals the rendered one, so the rendered template and update strategy are hashed onto the StatefulSet, and an unchanged hash with the right replica count sends nothing. The cost: a hand edit to the template stays until the rendered template next changes.
func (r *AgentReconciler) applyStatefulSet(ctx context.Context, desired *appsv1.StatefulSet, running bool) error {
	fromCache := r.statefulSets != nil
	return retry.OnError(retry.DefaultRetry, func(err error) bool {
		stale := fromCache && (errors.IsAlreadyExists(err) || errors.IsNotFound(err))
		fromCache = false
		return stale || errors.IsConflict(err)
	}, func() error {
		existing, err := r.statefulSet(ctx, desired.Name, fromCache)
		template := desired.Spec.Template
		// UNIT_BOUNDARY_DESCRIPTION: an awake gateway whose template predates the node spread keeps it: writing the spread would restart its pod, a reconnect for its agent, so it takes the spread when it next sleeps and is written at zero replicas. KNOWN CEILING: an agent that never sleeps keeps its node until another template change restarts its gateway.
		if err == nil && (existing.Spec.Replicas == nil || *existing.Spec.Replicas > 0) && len(existing.Spec.Template.Spec.TopologySpreadConstraints) == 0 {
			template.Spec.TopologySpreadConstraints = nil
		}
		hash := templateHash(template, desired.Spec.UpdateStrategy)
		if errors.IsNotFound(err) {
			replicas := int32(0)
			if running {
				replicas = 1
			}
			desired.Spec.Replicas = &replicas
			metav1.SetMetaDataAnnotation(&desired.ObjectMeta, annStatefulSetTemplate, hash)
			_, err = r.client.AppsV1().StatefulSets(desired.Namespace).Create(ctx, desired, metav1.CreateOptions{})
			return err
		}
		if err != nil {
			return err
		}
		scaled := !running || (existing.Spec.Replicas != nil && *existing.Spec.Replicas == 1)
		if scaled && existing.Annotations[annStatefulSetTemplate] == hash {
			// UNIT_BOUNDARY_DESCRIPTION: the revision history limit is outside the template hash, so a sleeping gateway takes it here, written at zero replicas: most gateways would otherwise take it only at their next template change. An awake one is left alone, because a spec write raises the StatefulSet's generation ahead of its observed one, and readiness reads that lag as a gateway not current, which would publish a ready agent as not ready; it takes the limit when it next sleeps. The limit is compared only when rendered, since the API server defaults a nil one to 10 and a nil render would update forever. It is not part of the pod template, so writing it restarts nothing, and the StatefulSet controller never prunes the revisions a rollout or a pod uses.
			adoptOwner := r.anchors && len(desired.OwnerReferences) > 0 &&
				!slices.ContainsFunc(existing.OwnerReferences, func(ref metav1.OwnerReference) bool { return ref.UID == desired.OwnerReferences[0].UID })
			history := desired.Spec.RevisionHistoryLimit
			asleep := existing.Spec.Replicas != nil && *existing.Spec.Replicas == 0
			adoptHistory := history != nil && asleep && (existing.Spec.RevisionHistoryLimit == nil || *existing.Spec.RevisionHistoryLimit != *history)
			if !adoptOwner && !adoptHistory {
				return nil
			}
			if adoptOwner {
				existing.OwnerReferences = adoptOwnerRefs(existing.OwnerReferences, desired.OwnerReferences[0])
			}
			if adoptHistory {
				existing.Spec.RevisionHistoryLimit = history
			}
			updated, err := r.client.AppsV1().StatefulSets(desired.Namespace).Update(ctx, existing, metav1.UpdateOptions{})
			if err == nil && r.statefulSets != nil {
				r.statefulSets.Mutation(updated)
			}
			return err
		}
		if running {
			one := int32(1)
			existing.Spec.Replicas = &one
		}
		existing.Spec.Template = template
		existing.Spec.RevisionHistoryLimit = desired.Spec.RevisionHistoryLimit
		existing.Spec.UpdateStrategy = desired.Spec.UpdateStrategy
		metav1.SetMetaDataAnnotation(&existing.ObjectMeta, annStatefulSetTemplate, hash)
		updated, err := r.client.AppsV1().StatefulSets(desired.Namespace).Update(ctx, existing, metav1.UpdateOptions{})
		if err == nil && r.statefulSets != nil {
			r.statefulSets.Mutation(updated)
		}
		return err
	})
}

func templateHash(template corev1.PodTemplateSpec, strategy any) string {
	raw, _ := json.Marshal([]any{template, strategy})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

// UNIT_BOUNDARY_DESCRIPTION: the StatefulSet comes from the cache, and the pods from another one, so the pods can be newer: a pod the StatefulSet controller just created for a new revision looks stuck against a cached StatefulSet that has not seen that revision yet. A pod is deleted only after a live read of the StatefulSet still finds it stuck, which costs a GET only when there is a pod to delete.
func (r *AgentReconciler) forceRollStuckPod(ctx context.Context, namespace, statefulSetName string) error {
	ss, err := r.statefulSet(ctx, statefulSetName, true)
	if errors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("getting statefulset: %w", err)
	}
	if ss.Status.UpdateRevision == "" || ss.Status.ObservedGeneration != ss.Generation {
		return nil
	}
	sel, err := metav1.LabelSelectorAsSelector(ss.Spec.Selector)
	if err != nil {
		return fmt.Errorf("building selector: %w", err)
	}
	var pods []*corev1.Pod
	if r.podCache != nil {
		pods, err = r.podCache.Pods(namespace).List(sel)
	} else {
		var list *corev1.PodList
		if list, err = r.client.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{LabelSelector: sel.String()}); err == nil {
			for i := range list.Items {
				pods = append(pods, &list.Items[i])
			}
		}
	}
	if err != nil {
		return fmt.Errorf("listing pods: %w", err)
	}
	confirmed := r.statefulSets == nil
	for _, p := range pods {
		if !podStuckOnSupersededRevision(ss, p) {
			continue
		}
		if p.DeletionTimestamp != nil {
			continue
		}
		if !confirmed {
			if ss, err = r.statefulSet(ctx, statefulSetName, false); errors.IsNotFound(err) {
				return nil
			} else if err != nil {
				return fmt.Errorf("getting statefulset: %w", err)
			}
			confirmed = true
			if !podStuckOnSupersededRevision(ss, p) {
				continue
			}
		}
		slog.Info("force-rolling StatefulSet pod stuck on a superseded revision",
			"namespace", namespace, "statefulset", statefulSetName, "pod", p.Name,
			"podRev", p.Labels["controller-revision-hash"],
			"currentRev", ss.Status.CurrentRevision, "targetRev", ss.Status.UpdateRevision)
		if err := r.client.CoreV1().Pods(namespace).Delete(ctx, p.Name, metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &p.UID, ResourceVersion: &p.ResourceVersion}}); err != nil && !errors.IsNotFound(err) && !errors.IsConflict(err) {
			return fmt.Errorf("deleting stuck pod %s: %w", p.Name, err)
		}
	}
	return nil
}

// UNIT_BOUNDARY_DESCRIPTION: creates the Service once and leaves it as it is.
func (r *AgentReconciler) applyService(ctx context.Context, desired *corev1.Service) error {
	var sync func(existing *corev1.Service) (*corev1.Service, bool, error)
	if r.anchors && len(desired.OwnerReferences) > 0 {
		sync = func(existing *corev1.Service) (*corev1.Service, bool, error) {
			if slices.ContainsFunc(existing.OwnerReferences, func(ref metav1.OwnerReference) bool { return ref.UID == desired.OwnerReferences[0].UID }) {
				return nil, false, nil
			}
			existing.OwnerReferences = adoptOwnerRefs(existing.OwnerReferences, desired.OwnerReferences[0])
			return existing, true, nil
		}
	}
	cached := r.runnerServiceCache.view(desired.Namespace)
	_, err := applyResource(ctx, r.client.CoreV1().Services(desired.Namespace), desired.Name, desired, sync, cached)
	return err
}

var CertificateGVR = schema.GroupVersionResource{
	Group:    "cert-manager.io",
	Version:  "v1",
	Resource: "certificates",
}

func (r *AgentReconciler) applyCertificate(ctx context.Context, desired *Certificate) error {
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(desired)
	if err != nil {
		return fmt.Errorf("encoding Certificate: %w", err)
	}
	desiredU := &unstructured.Unstructured{Object: raw}
	desiredU.SetAPIVersion(CertificateGVR.GroupVersion().String())
	desiredU.SetKind("Certificate")
	return r.applyUnstructured(ctx, CertificateGVR, desiredU)
}

func (r *AgentReconciler) applyUnstructured(ctx context.Context, gvr schema.GroupVersionResource, desired *unstructured.Unstructured) error {
	var cached *cachedChild[*unstructured.Unstructured]
	// UNIT_BOUNDARY_DESCRIPTION: a Certificate is served from the agent namespace's watch whatever its labels, and an Agent's two AuthorizationPolicies from the release namespace's, which selects them by the Agent's own label.
	switch gvr {
	case CertificateGVR:
		cached = r.certificateCache.view(desired.GetNamespace())
	case AuthzPolicyGVR:
		cached = r.authzPolicyCache.view(desired.GetNamespace())
	}
	_, err := applyResource(ctx, unstructuredClient{r.dynamic.Resource(gvr).Namespace(desired.GetNamespace())}, desired.GetName(), desired, func(existing *unstructured.Unstructured) (*unstructured.Unstructured, bool, error) {
		if unstructuredCurrent(existing, desired) {
			return nil, false, nil
		}
		desired.SetResourceVersion(existing.GetResourceVersion())
		return desired, true, nil
	}, cached)
	return err
}

func unstructuredCurrent(existing, desired *unstructured.Unstructured) bool {
	for _, field := range [][]string{{"spec"}, {"metadata", "labels"}, {"metadata", "annotations"}, {"metadata", "ownerReferences"}} {
		have, _, _ := unstructured.NestedFieldNoCopy(existing.Object, field...)
		want, _, _ := unstructured.NestedFieldNoCopy(desired.Object, field...)
		haveJSON, errHave := json.Marshal(have)
		wantJSON, errWant := json.Marshal(want)
		if errHave != nil || errWant != nil || !bytes.Equal(haveJSON, wantJSON) {
			return false
		}
	}
	return true
}

func (r *AgentReconciler) applyConfigMap(ctx context.Context, desired *corev1.ConfigMap) error {
	// UNIT_BOUNDARY_DESCRIPTION: the cache holds digests, so its copy answers only when every key's digest is the digest of what this reconcile rendered, and what a write records is digested the same way.
	cached := r.configMapCache.view(desired.Namespace)
	if cached != nil {
		lookup := cached.get
		cached.get = func(name string) (*corev1.ConfigMap, bool) {
			cm, hit := lookup(name)
			if !hit || !sameConfigMapData(cm.Data, desired.Data) {
				return nil, false
			}
			existing := cm.DeepCopy()
			existing.Data = desired.Data
			return existing, true
		}
		cached.wrote = func(cm *corev1.ConfigMap) {
			digested := cm.DeepCopy()
			digestConfigMap(digested)
			r.configMapCache.wrote(digested)
		}
	}
	_, err := applyResource(ctx, r.client.CoreV1().ConfigMaps(desired.Namespace), desired.Name, desired, func(existing *corev1.ConfigMap) (*corev1.ConfigMap, bool, error) {
		if maps.Equal(existing.Data, desired.Data) && maps.Equal(existing.Labels, desired.Labels) &&
			equality.Semantic.DeepEqual(existing.OwnerReferences, desired.OwnerReferences) {
			return nil, false, nil
		}
		existing.Data = desired.Data
		existing.OwnerReferences = desired.OwnerReferences
		existing.Labels = desired.Labels
		return existing, true, nil
	}, cached)
	return err
}

func concurrently(steps ...func() error) error {
	errs := make([]error, len(steps))
	var wg sync.WaitGroup
	for i, step := range steps {
		wg.Go(func() { errs[i] = step() })
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}
