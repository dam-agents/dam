package main

import (
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/sets"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/dynamic/dynamicinformer"
	"k8s.io/client-go/informers"
	coreinformers "k8s.io/client-go/informers/core/v1"
	"k8s.io/client-go/kubernetes"
	coordinationv1 "k8s.io/client-go/kubernetes/typed/coordination/v1"
	"k8s.io/client-go/metadata"
	"k8s.io/client-go/metadata/metadatainformer"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/tools/leaderelection"
	"k8s.io/client-go/tools/leaderelection/resourcelock"
	"k8s.io/client-go/util/workqueue"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/agentstore"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/crdcheck"
	"github.com/dam-agents/dam/packages/controller/pkg/reconciler"
	"github.com/dam-agents/dam/packages/controller/pkg/store"
	"github.com/dam-agents/dam/packages/controller/pkg/telemetry"
)

func main() {
	level := logLevel()

	telemetryShutdown, telemetryEnabled, telemetryErr := telemetry.Setup(context.Background())
	slog.SetDefault(slog.New(telemetry.NewHandler(level, telemetryEnabled)))
	if telemetryErr != nil {
		slog.Warn("telemetry setup failed; continuing without export", "error", telemetryErr)
	}
	if telemetryEnabled {
		slog.Info("telemetry export enabled")
		defer func() {
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if err := telemetryShutdown(shutdownCtx); err != nil {
				slog.Warn("telemetry shutdown", "error", err)
			}
		}()
	}

	cfg, err := config.LoadFromEnv()
	if err != nil {
		slog.Error("loading config", "error", err)
		os.Exit(1)
	}

	restCfg, err := rest.InClusterConfig()
	if err != nil {
		slog.Error("loading in-cluster config", "error", err)
		os.Exit(1)
	}

	// UNIT_BOUNDARY_DESCRIPTION: a reconcile spends almost all of its time waiting for this limiter rather than for the API server. Measured on a 80-agent install: each reconcile issues around thirty calls, every one of them answered in single-digit milliseconds and then followed by a wait until the next token — twenty milliseconds apart at fifty a second, which is where a 700 ms reconcile goes. The drift sweep hands the queue every agent at once, so the fleet costs thirty calls times its size, and an agent created during that window waits behind all of it. Raising the ceiling is what shortens that wait: the agent workers all queue for the same tokens, since the limiter is shared, so more workers buy no throughput, and the API server was never the thing saying no.
	restCfg.QPS, restCfg.Burst = cfg.KubeQPS, cfg.KubeBurst
	slog.Info("kube client rate limits", "qps", restCfg.QPS, "burst", restCfg.Burst)

	restCfg.Wrap(telemetry.WrapTransport)

	client, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		slog.Error("creating k8s client", "error", err)
		os.Exit(1)
	}
	dynClient, err := dynamic.NewForConfig(restCfg)
	if err != nil {
		slog.Error("creating dynamic client", "error", err)
		os.Exit(1)
	}
	metaClient, err := metadata.NewForConfig(restCfg)
	if err != nil {
		slog.Error("creating metadata client", "error", err)
		os.Exit(1)
	}

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()

	markerName := cfg.AgentStoreMarker
	if markerName == "" {
		markerName = agentstore.MarkerName(cfg.ReleaseName)
	}
	marker, err := agentstore.WaitForAbsorb(ctx, client, cfg.Namespace, markerName, cfg.AgentStore, 3*time.Minute, 2*time.Second)
	if err != nil {
		slog.Error("reading the agent store marker", "name", markerName, "error", err)
		os.Exit(1)
	}
	if refusal := agentstore.Refusal(cfg.AgentStore, marker); refusal != "" {
		slog.Error("refusing to start", "agentStore", cfg.AgentStore, "reason", refusal)
		os.Exit(1)
	}
	if cfg.AgentStoreFrozen {
		slog.Error("refusing to start", "reason", "the Agent store is frozen for a rollback: this controller writes nothing until the rollback clears the freeze")
		os.Exit(1)
	}

	if !agentstore.ReadsRows(cfg.AgentStore) {
		if err := crdcheck.Assert(ctx, dynClient); err != nil {
			slog.Error("CRD schema check failed", "error", err)
			os.Exit(1)
		}
	}

	// UNIT_BOUNDARY_DESCRIPTION: the store is opened before leadership, not inside it. A leader whose database could not be opened held the Lease while serving nothing, and the next candidate never got a turn; a process that cannot open its store now exits and is restarted, and the Lease is never held by a controller with no fleet.
	var postgres *store.Store
	if agentstore.ReadsRows(cfg.AgentStore) {
		postgres = openStore(ctx, cfg)
		defer postgres.Close()
		if err := awaitAbsorbed(ctx, postgres, marker[agentstore.KeyAbsorbed]); err != nil {
			slog.Error("refusing to start", "reason", err)
			os.Exit(1)
		}
		if err := agentstore.VerifyWriteFence(ctx, client, cfg.Namespace); err != nil {
			slog.Error("refusing to start", "reason", err)
			os.Exit(1)
		}
	}

	health := newHealth(postgres)
	go health.serve(ctx, cfg.HealthPort)
	if postgres != nil {
		go every(ctx, 5*time.Second, func() {
			if postgres.Ping(ctx) == nil {
				health.markContact()
			}
		})
	}

	// UNIT_BOUNDARY_DESCRIPTION: the lease is renewed through a client of its own, whose rate limiter no backlog of reconciles can hold a renewal behind. Each call on it gives up within half the gap between the renew deadline and the lease's end: a leader that failed to renew still tries to release the lease, with one more call, before its workers stop, and that call must end before another candidate may take the lease.
	leaseCfg := rest.CopyConfig(restCfg)
	leaseCfg.Timeout = (cfg.LeaseDuration - cfg.LeaseRenewDeadline) / 2
	leaseClient, err := kubernetes.NewForConfig(leaseCfg)
	if err != nil {
		slog.Error("creating the lease client", "error", err)
		os.Exit(1)
	}
	leaderelection.RunOrDie(ctx, leaderElection(cfg, leaseClient.CoordinationV1(), func(ctx context.Context) {
		run(ctx, client, dynClient, metaClient, cfg, postgres, marker[agentstore.KeyAbsorbed], health)
	}))
}

func leaderElection(cfg *config.Config, leases coordinationv1.CoordinationV1Interface, lead func(context.Context)) leaderelection.LeaderElectionConfig {
	return leaderelection.LeaderElectionConfig{
		Lock: &resourcelock.LeaseLock{
			LeaseMeta:  metav1.ObjectMeta{Name: cfg.LeaseName, Namespace: cfg.Namespace},
			Client:     leases,
			LockConfig: resourcelock.ResourceLockConfig{Identity: cfg.PodName},
		},
		LeaseDuration:   cfg.LeaseDuration,
		RenewDeadline:   cfg.LeaseRenewDeadline,
		RetryPeriod:     config.LeaseRetryPeriod,
		ReleaseOnCancel: true,
		Callbacks: leaderelection.LeaderCallbacks{
			OnStartedLeading: lead,
			OnStoppedLeading: func() {
				slog.Info("lost leadership")
			},
		},
	}
}

func logLevel() slog.Level {
	level := slog.LevelInfo
	if v := os.Getenv("LOG_LEVEL"); v != "" {
		if err := level.UnmarshalText([]byte(v)); err != nil {
			slog.Warn("invalid LOG_LEVEL; defaulting to info", "value", v, "error", err)
			level = slog.LevelInfo
		}
	}
	return level
}

func run(ctx context.Context, client kubernetes.Interface, dynClient dynamic.Interface, metaClient metadata.Interface, cfg *config.Config, postgres *store.Store, absorbedStamp string, health *healthState) {
	slog.Info("started leading", "namespace", cfg.Namespace, "agentStore", cfg.AgentStore)
	health.lead()

	// UNIT_BOUNDARY_DESCRIPTION: The rows are the Agent source in Postgres mode, so no informer watches
	// UNIT_BOUNDARY_DESCRIPTION: the custom resources there. Everything else — pods, machines, Secrets,
	// UNIT_BOUNDARY_DESCRIPTION: nodes — is still Kubernetes, and is wired the same in both modes.
	var dynFactory dynamicinformer.DynamicSharedInformerFactory
	var agentInformer, budgetInformer informers.GenericInformer
	if postgres == nil {
		dynFactory = dynamicinformer.NewFilteredDynamicSharedInformerFactory(dynClient, 30*time.Second, cfg.Namespace, nil)
		agentInformer = dynFactory.ForResource(reconciler.AgentsGVR)
		budgetInformer = dynFactory.ForResource(reconciler.UserBudgetsGVR)
	}

	podFactory := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
			opts.LabelSelector = reconciler.LabelAgent
		}),
	)
	podInformer := podFactory.Core().V1().Pods()
	stripManagedFields := informers.WithTransform(func(obj interface{}) (interface{}, error) {
		if m, err := meta.Accessor(obj); err == nil {
			m.SetManagedFields(nil)
		}
		return obj, nil
	})
	statefulSetInformer := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
			opts.LabelSelector = reconciler.LabelAgent
		}),
		stripManagedFields,
	).Apps().V1().StatefulSets().Informer()

	agentReconciler := reconciler.NewAgentReconciler(client, dynClient, metaClient, cfg).WithPodCache(podInformer.Lister()).WithStatefulSetCache(statefulSetInformer)
	// UNIT_BOUNDARY_DESCRIPTION: the small children a steady reconcile only compares — its ServiceAccount, Service and envoy bootstrap ConfigMap are watched as the Agent labels them select, and its owner's runner Service and ServiceAccount as the runner label does. The ConfigMap keeps a digest of each value rather than the rendered YAML. A kind the informer does not hold is read live, so a cluster that lists none of them reconciles exactly as before.
	childFactory := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
			opts.LabelSelector = reconciler.LabelAgent
		}),
		stripManagedFields,
	)
	agentServices := childFactory.Core().V1().Services()
	agentAccounts := childFactory.Core().V1().ServiceAccounts()
	// UNIT_BOUNDARY_DESCRIPTION: a runner's NetworkPolicy carries the runner's own labels rather than its agents', so this informer selects none: every NetworkPolicy in the agent namespace is one this install rendered or this controller wrote — an agent's gateway pair, a runner's, or the image cache's.
	networkPolicyFactory := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		stripManagedFields,
	)
	networkPolicies := networkPolicyFactory.Networking().V1().NetworkPolicies()
	configMapFactory := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
			opts.LabelSelector = reconciler.LabelAgent
		}),
		informers.WithTransform(reconciler.DigestConfigMapData),
	)
	configMaps := configMapFactory.Core().V1().ConfigMaps()
	// UNIT_BOUNDARY_DESCRIPTION: a Certificate is the one cached child with two label schemes — an agent leaf is labelled with its Agent, a runner's with its owner — so the informer selects neither and watches the namespace, where every Certificate is this controller's own.
	certificateFactory := dynamicinformer.NewFilteredDynamicSharedInformerFactory(dynClient, 30*time.Second, cfg.Namespace, nil)
	certificates := certificateFactory.ForResource(reconciler.CertificateGVR)
	// UNIT_BOUNDARY_DESCRIPTION: an Agent's two AuthorizationPolicies sit in the release namespace beside the api-server, selected by the Agent's own label, where neither the certificates' factory nor the agent namespace's holds them.
	releasePolicyFactory := dynamicinformer.NewFilteredDynamicSharedInformerFactory(dynClient, 30*time.Second, cfg.ReleaseNamespace, func(opts *metav1.ListOptions) {
		opts.LabelSelector = reconciler.LabelAgent
	})
	releasePolicies := releasePolicyFactory.ForResource(reconciler.AuthzPolicyGVR)
	if postgres != nil {
		agentReconciler.WithAgentBackend(postgres).
			WithAgentCache(postgres.Lister()).
			WithAgentCacheSynced(postgres.Synced).
			WithAbsorbedCheck(func(ctx context.Context) error {
				return postgres.AssertAbsorbed(ctx, absorbedStamp)
			})
	} else {
		agentReconciler.
			WithBudgetCache(budgetInformer.Lister()).
			WithBudgetCacheSynced(budgetInformer.Informer().HasSynced).
			WithAgentCache(agentInformer.Lister()).
			WithAgentCacheSynced(agentInformer.Informer().HasSynced)
	}

	var runnerInformer, runnerPodInformer, nodeInformer cache.SharedIndexInformer
	runnerFactory := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
			opts.LabelSelector = "app.kubernetes.io/component=vm-runner"
		}),
		stripManagedFields,
	)
	runnerInformer = runnerFactory.Apps().V1().Deployments().Informer()
	runnerPods := runnerFactory.Core().V1().Pods()
	runnerPodInformer = runnerPods.Informer()
	runnerServices := runnerFactory.Core().V1().Services()
	// UNIT_BOUNDARY_DESCRIPTION: nothing else watches an owner's gateway: a crash-looping gateway pod changes only the status of its Deployment, which no agent's reconcile sees. Its list is not waited for, since a cluster that lists no owner gateway runs every other backend.
	ownerGatewayFactory := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
			opts.LabelSelector = reconciler.OwnerGatewaySelector
		}),
		stripManagedFields,
	)
	ownerGatewayDeployments := ownerGatewayFactory.Apps().V1().Deployments()
	agentReconciler.WithRunnerCaches(runnerInformer, runnerPods.Lister()).
		WithChildCaches(configMaps.Informer(), agentServices.Informer(), runnerServices.Informer(),
			agentAccounts.Informer(), networkPolicies.Informer(), certificates.Informer()).
		WithAuthzPolicyCache(releasePolicies.Informer())
	// UNIT_BOUNDARY_DESCRIPTION: nodes are cluster-scoped, so they take a factory of their own. A not-ready agent's reconcile asks about a node on every retry, and on a lost node those retries add up across the owner's agents. The watch keeps only the name and the Ready condition: the rest of a node object carries every image and attached volume of a shared cluster to answer one question.
	nodes := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second, informers.WithTransform(func(obj interface{}) (interface{}, error) {
		if node, ok := obj.(*corev1.Node); ok {
			ready := make([]corev1.NodeCondition, 0, 1)
			for _, c := range node.Status.Conditions {
				if c.Type == corev1.NodeReady {
					ready = append(ready, c)
				}
			}
			node.ManagedFields, node.Labels, node.Annotations = nil, nil, nil
			node.Status = corev1.NodeStatus{Conditions: ready}
		}
		return obj, nil
	})).Core().V1().Nodes()
	nodeInformer = nodes.Informer()
	agentReconciler.WithNodeCache(nodes.Lister(), nodeInformer.HasSynced)

	// UNIT_BOUNDARY_DESCRIPTION: a steady reconcile of a running machine read the agent's leaf Secret, its owner's runner token and the runner's certificate live, one key of each. These two watches hold their metadata alone — no payload enters this process — and their selectors are the labels those Secrets carry: cert-manager copies the leaf label from the Certificate, and every object of a runner carries the runner component.
	// UNIT_BOUNDARY_DESCRIPTION: they are created and wired before the sweeps, the delete worker and the workers start, because a reconcile reading these fields while they were being assigned is a data race, and the delete worker starts first on the store path. A watch answers nothing until it has listed, so a reconcile that runs before they start reads live, as it did before them.
	secretWatch := func(selector string) informers.SharedInformerFactory {
		return informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
			informers.WithNamespace(cfg.Namespace),
			informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
				opts.LabelSelector = selector
			}),
			informers.WithTransform(reconciler.StripAgentSecret),
		)
	}
	leafSecretFactory, runnerSecretFactory := secretWatch(reconciler.LeafSecretSelector), secretWatch(reconciler.RunnerSecretSelector)
	leafSecrets, runnerSecrets := leafSecretFactory.Core().V1().Secrets().Informer(), runnerSecretFactory.Core().V1().Secrets().Informer()
	// UNIT_BOUNDARY_DESCRIPTION: these watches decide from labels and types alone, and the Secrets they select are an operator's own, so they list and watch metadata only: no value of a Secret no Agent names ever reaches this process. Metadata still carries annotations, and kubectl apply writes a Secret's whole manifest into one, so those are dropped as the other Secret watches drop them.
	metaSecretWatch := func(tweak func(*metav1.ListOptions)) (metadatainformer.SharedInformerFactory, cache.SharedIndexInformer, error) {
		factory := metadatainformer.NewFilteredSharedInformerFactory(metaClient, 30*time.Second, cfg.Namespace, tweak)
		informer := factory.ForResource(corev1.SchemeGroupVersion.WithResource("secrets")).Informer()
		return factory, informer, informer.SetTransform(func(obj interface{}) (interface{}, error) {
			if m, err := meta.Accessor(obj); err == nil {
				m.SetAnnotations(nil)
				m.SetManagedFields(nil)
			}
			return obj, nil
		})
	}
	ownedSecretFactory, ownedSecrets, err := metaSecretWatch(func(opts *metav1.ListOptions) {
		opts.LabelSelector = reconciler.OwnedSecretSelector
	})
	if err != nil {
		slog.Error("watching owned Secrets", "error", err)
		return
	}
	// UNIT_BOUNDARY_DESCRIPTION: a pull Secret may be ownerless — the chart's per-template ones and the install's defaults are — so no owner-label watch finds it, and the type that says it holds a registry credential is what selects it. pullauth reads both that shape and the legacy one, and a field selector names one value, so each shape gets a watch of its own.
	var pullSecretFactories []metadatainformer.SharedInformerFactory
	var pullSecrets []cache.SharedIndexInformer
	for _, secretType := range []corev1.SecretType{corev1.SecretTypeDockerConfigJson, corev1.SecretTypeDockercfg} {
		factory, informer, err := metaSecretWatch(func(opts *metav1.ListOptions) {
			opts.FieldSelector = "type=" + string(secretType)
		})
		if err != nil {
			slog.Error("watching pull Secrets", "error", err)
			return
		}
		pullSecretFactories = append(pullSecretFactories, factory)
		pullSecrets = append(pullSecrets, informer)
	}
	agentReconciler.WithSecretCaches(leafSecrets, runnerSecrets)

	idleChecker := reconciler.NewIdleChecker(client, dynClient, cfg).WithMachineHalt(agentReconciler.HaltMachine).WithOwnerLock(agentReconciler.OwnerLock)
	if postgres != nil {
		idleChecker.WithAgentBackend(postgres)
	}
	// UNIT_BOUNDARY_DESCRIPTION: the install check is synchronous, so the leader does not reach its workers until it answers; the stage holds that wait to the same bound as a first list that never finishes.
	health.blockedOn("the VM install check to finish")
	agentReconciler.CheckVMInstall(ctx)
	health.blockedOn("")
	go every(ctx, 5*time.Minute, func() { agentReconciler.CheckVMInstall(ctx) })
	go idleChecker.RunLoop(ctx)

	deleteQueue := workqueue.NewTypedRateLimitingQueueWithConfig(
		workqueue.NewTypedItemExponentialFailureRateLimiter[deletedAgent](time.Second, 5*time.Minute),
		workqueue.TypedRateLimitingQueueConfig[deletedAgent]{Name: "agent-delete"})
	defer deleteQueue.ShutDown()

	// UNIT_BOUNDARY_DESCRIPTION: a pass that collects machines or anchors makes a decision about a fleet it cannot see if the store stopped answering. Both the deletion record and the machine list are durable, so waiting costs nothing a later pass does not recover.
	orphanSweep := func() {
		sctx, finish := telemetry.StartPass(ctx, "orphan sweep")
		start := time.Now()
		if err := agentReconciler.StoreHealthy(); err != nil {
			slog.WarnContext(sctx, "orphan sweep skipped: the Agent store is not answering", "error", err)
			finish(err)
			return
		}
		agentReconciler.ReconcileOrphanLeafSecrets(sctx)
		agentReconciler.ReconcileOrphanMachines(sctx)
		if err := agentReconciler.ReconcileOrphanReleaseNsResources(sctx); err != nil {
			slog.WarnContext(sctx, "release-namespace sweep failed", "error", err)
		}
		if err := agentReconciler.ReconcileOrphanAnchors(sctx, func(name string) {
			deleteQueue.Add(deletedAgent{name: name})
		}, func() {}); err != nil {
			slog.WarnContext(sctx, "anchor sweep failed", "error", err)
		}
		slog.DebugContext(sctx, "orphan sweep complete", "duration", time.Since(start))
		finish(nil)
	}
	go func() {
		orphanSweep()
		every(ctx, reconciler.OwnerSweepInterval, orphanSweep)
	}()
	var agentLister cache.GenericNamespaceLister
	if postgres != nil {
		agentLister = postgres.Lister().ByNamespace(cfg.Namespace)
	} else {
		agentLister = agentInformer.Lister().ByNamespace(cfg.Namespace)
	}
	agentQueue := newShardedAgentQueue(agentLister)
	// UNIT_BOUNDARY_DESCRIPTION: a budget change names no Agent, and what it changes — a runner's claim grown to a raised storage limit — is applied by any reconcile of the owner's agents, which may all be asleep or settled. So a change is coalesced into one flag, and the half-minute tick hands the agents whose machine should run to the queue at once, and spreads the rest over the drift interval.
	var budgetChanged atomic.Bool
	defer agentQueue.ShutDown()
	agentReconciler.WithRequeue(ctx, func(name string, after time.Duration) {
		if after == 0 {
			agentQueue.AddUrgent(name)
			return
		}
		agentQueue.AddAfter(name, after)
	})
	// UNIT_BOUNDARY_DESCRIPTION: the rollout sweep starts only once the reconciler can requeue, since a roll or hand-off it finds waiting asks one of the owner's agents to look again.
	rolloutSweep := func() {
		sctx, finish := telemetry.StartPass(ctx, "runner rollout sweep")
		agentReconciler.ReconcileRunnerRollout(sctx)
		finish(nil)
	}
	go func() {
		rolloutSweep()
		every(ctx, 10*time.Minute, rolloutSweep)
	}()

	if postgres != nil {
		go postgres.Run(ctx, func(event store.Notify) {
			switch {
			case event.Table == "user_budgets":
				agentReconciler.ForgetVMPools()
				budgetChanged.Store(true)
			case event.Delete:
				deleteQueue.Add(deletedAgent{name: event.Name})
			// UNIT_BOUNDARY_DESCRIPTION: a feed notification on the definition is always urgent, so a background one on it is the store's relist handing over the fleet.
			case event.Name != "" && event.Table == "agents" && !event.Urgent:
				agentQueue.addListed(event.Name)
			case event.Name != "":
				agentQueue.add(!event.Urgent, event.Name)
			}
		})
		health.blockedOn("the Agent store's first list")
		waitForStore(ctx, postgres)
		// UNIT_BOUNDARY_DESCRIPTION: the delete worker starts before the anchor pass, because the pass hands it
		// UNIT_BOUNDARY_DESCRIPTION: every anchor of a previous incarnation, and waiting for that cleanup is the
		// UNIT_BOUNDARY_DESCRIPTION: only way a name gets its new anchor. The pass itself runs in the background:
		// UNIT_BOUNDARY_DESCRIPTION: one Agent whose previous machine sits on an unreachable runner must not keep
		// UNIT_BOUNDARY_DESCRIPTION: the rest of the fleet from reconciling, and the record the api-server's barrier
		// UNIT_BOUNDARY_DESCRIPTION: reads is written when the pass is clean, however long that takes.
		go runDeleteWorker(ctx, agentReconciler, deleteQueue)
		go recordAnchorsWhenReady(ctx, agentReconciler, postgres, cfg.PodName, func(name string) {
			deleteQueue.Add(deletedAgent{name: name})
		})
		// UNIT_BOUNDARY_DESCRIPTION: a deletion that happened while no controller ran has its anchor and no row. It goes to the queue before any reconcile works, so the previous incarnation's children cannot be adopted by an Agent of the same name created since.
		health.blockedOn("the startup anchor sweep to finish")
		if err := agentReconciler.ReconcileOrphanAnchors(ctx, func(name string) {
			deleteQueue.Add(deletedAgent{name: name})
		}, health.progress); err != nil {
			slog.Warn("the startup anchor sweep failed", "error", err)
		}
		health.blockedOn("")
	} else {
		agentInformer.Informer().AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
			AddFunc: func(obj interface{}, isInInitialList bool) {
				switch u := unstructuredFrom(obj); {
				case u != nil && isInInitialList:
					agentQueue.addListed(u.GetName())
				case u != nil:
					agentQueue.AddUrgent(u.GetName())
				}
			},
			UpdateFunc: func(oldObj, newObj interface{}) {
				if !resourceVersionChanged(oldObj, newObj) {
					return
				}
				if u := unstructuredFrom(newObj); u != nil {
					if old := unstructuredFrom(oldObj); old != nil {
						agentReconciler.ForgetReplacedIncarnation(old, u)
					}
					agentQueue.add(!specOrAnnotationsChanged(unstructuredFrom(oldObj), u), u.GetName())
				}
			},
			DeleteFunc: func(obj interface{}) {
				if u := unstructuredFrom(obj); u != nil {
					deleteQueue.Add(deletedAgent{name: u.GetName(), owner: reconciler.AgentOwner(u.GetLabels()), uid: u.GetUID()})
				}
			},
		})
		go runDeleteWorker(ctx, agentReconciler, deleteQueue)
		budgetMoved := func() {
			agentReconciler.ForgetVMPools()
			budgetChanged.Store(true)
		}
		if _, err := budgetInformer.Informer().AddEventHandler(cache.ResourceEventHandlerFuncs{
			AddFunc: func(interface{}) { budgetMoved() },
			UpdateFunc: func(oldObj, newObj interface{}) {
				if resourceVersionChanged(oldObj, newObj) {
					budgetMoved()
				}
			},
			DeleteFunc: func(interface{}) { budgetMoved() },
		}); err != nil {
			slog.Error("watching user budgets", "error", err)
			return
		}
	}

	requeueOwner := func(obj interface{}, isInInitialList bool) {
		if m, err := meta.Accessor(obj); err == nil {
			// UNIT_BOUNDARY_DESCRIPTION: a runner that becomes ready is what a waking agent waits for, so the agents whose machine should run go in the urgent lane and their start reaches the new pod before the hibernated agents' stop calls, which hold the same owner lock one after another.
			for _, name := range agentReconciler.OwnerAgentNames(reconciler.AgentOwner(m.GetLabels())) {
				agentQueue.add(isInInitialList || !agentReconciler.MachineWanted(name), name)
			}
		}
	}
	if _, err := runnerInformer.AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
		AddFunc: requeueOwner,
		UpdateFunc: func(oldObj, newObj interface{}) {
			if resourceVersionChanged(oldObj, newObj) {
				requeueOwner(newObj, false)
			}
		},
		DeleteFunc: func(obj interface{}) {
			if tombstone, ok := obj.(cache.DeletedFinalStateUnknown); ok {
				obj = tombstone.Obj
			}
			requeueOwner(obj, false)
		},
	}); err != nil {
		slog.Error("watching VM runner deployments", "error", err)
		return
	}
	runnerFactory.Start(ctx.Done())
	// UNIT_BOUNDARY_DESCRIPTION: an owner gateway's Deployment status is where a crash-looping gateway pod shows, and a readiness change reaches its owner's agents only through this watch. Only the agents whose machine should run are handed over, in the background lane: a sleeping agent has no traffic on the gateway, and a flapping gateway must not queue its owner's sleepers ahead of a wake. The initial list is skipped: every Agent is reconciling at startup anyway.
	requeueGatewayOwner := func(obj interface{}) {
		if m, err := meta.Accessor(obj); err == nil {
			for _, name := range agentReconciler.OwnerAgentNames(reconciler.AgentOwner(m.GetLabels())) {
				if agentReconciler.MachineWanted(name) {
					agentQueue.add(true, name)
				}
			}
		}
	}
	if _, err := ownerGatewayDeployments.Informer().AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
		UpdateFunc: func(oldObj, newObj interface{}) {
			oldDep, oldOK := oldObj.(*appsv1.Deployment)
			newDep, newOK := newObj.(*appsv1.Deployment)
			if !oldOK || !newOK || !resourceVersionChanged(oldObj, newObj) || equality.Semantic.DeepEqual(oldDep.Status, newDep.Status) {
				return
			}
			requeueGatewayOwner(newDep)
		},
		DeleteFunc: func(obj interface{}) {
			if tombstone, ok := obj.(cache.DeletedFinalStateUnknown); ok {
				obj = tombstone.Obj
			}
			requeueGatewayOwner(obj)
		},
	}); err != nil {
		slog.Error("watching owner gateway deployments", "error", err)
		return
	}
	ownerGatewayFactory.Start(ctx.Done())
	go nodeInformer.RunWithContext(ctx)

	podInformer.TypedInformer().AddTypedEventHandler(cache.TypedResourceEventHandlerDetailedFuncs[*corev1.Pod]{
		AddFunc: func(pod *corev1.Pod, isInInitialList bool) {
			agentQueue.add(isInInitialList, pod.Labels[reconciler.LabelAgent])
		},
		UpdateFunc: func(oldPod, newPod *corev1.Pod) {
			if oldPod.ResourceVersion == newPod.ResourceVersion {
				return
			}
			agentQueue.add(false, newPod.Labels[reconciler.LabelAgent])
		},
		DeleteFunc: func(deleted coreinformers.DeletedPod) {
			if deleted.OptionalObj != nil {
				agentQueue.add(false, deleted.OptionalObj.Labels[reconciler.LabelAgent])
			}
		},
	})

	if _, err := statefulSetInformer.AddEventHandler(gatewayStatefulSetWatch(agentQueue.add)); err != nil {
		slog.Error("watching gateway statefulsets", "error", err)
		return
	}

	// UNIT_BOUNDARY_DESCRIPTION: the children the reconciler now compares against a cache would keep a hand edit or a delete unseen until the next drift sweep, so each of their informers puts the Agent back on the queue: the one the LabelAgent names, or, for a runner's Service and Certificate, every agent of the owner it names. A relabel moves a child from one Agent or owner to another, so the Agent that lost it is requeued as well as the one that gained it.
	childOwners := func(obj interface{}) []string {
		m, err := meta.Accessor(obj)
		if err != nil {
			return nil
		}
		if name := m.GetLabels()[reconciler.LabelAgent]; name != "" {
			return []string{name}
		}
		return agentReconciler.OwnerAgentNames(reconciler.AgentOwner(m.GetLabels()))
	}
	for _, informer := range []cache.SharedIndexInformer{configMaps.Informer(), agentServices.Informer(), agentAccounts.Informer(), networkPolicies.Informer(), runnerServices.Informer(), certificates.Informer(), releasePolicies.Informer()} {
		if _, err := informer.AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
			UpdateFunc: func(oldObj, newObj interface{}) {
				if !resourceVersionChanged(oldObj, newObj) {
					return
				}
				previous, current := childOwners(oldObj), childOwners(newObj)
				for _, name := range current {
					agentQueue.add(false, name)
				}
				if !sets.New(previous...).Equal(sets.New(current...)) {
					for _, name := range previous {
						agentQueue.add(false, name)
					}
				}
			},
			DeleteFunc: func(obj interface{}) {
				if tombstone, ok := obj.(cache.DeletedFinalStateUnknown); ok {
					obj = tombstone.Obj
				}
				for _, name := range childOwners(obj) {
					agentQueue.add(false, name)
				}
			},
		}); err != nil {
			slog.Error("watching a cached child kind", "error", err)
			return
		}
	}

	secretFactory := informers.NewSharedInformerFactoryWithOptions(client, 30*time.Second,
		informers.WithNamespace(cfg.Namespace),
		informers.WithTweakListOptions(func(opts *metav1.ListOptions) {
			opts.LabelSelector = reconciler.CredentialSecretSelector
		}),
		informers.WithTransform(reconciler.StripCredentialSecret),
	)
	secretInformer := secretFactory.Core().V1().Secrets()
	requeueCredentialHolders := func(s *corev1.Secret) {
		if agent := reconciler.AgentKeyAgent(s.Labels); agent != "" {
			agentQueue.add(false, agent)
		}
		for _, name := range agentReconciler.OwnerAgentNames(reconciler.AgentOwner(s.Labels)) {
			agentQueue.add(false, name)
		}
	}
	secretInformer.TypedInformer().AddTypedEventHandler(cache.TypedResourceEventHandlerDetailedFuncs[*corev1.Secret]{
		// UNIT_BOUNDARY_DESCRIPTION: a reconcile reads the owner's credential Secrets from this cache, so a Secret written or removed reconciles the owner's agents: a grant that names a Secret the cache did not hold yet rendered without it, and only this event renders it in. An Agent Key Secret comes and goes with its Agent's Environments rule, so its own agent is reconciled too.
		AddFunc: func(s *corev1.Secret, isInInitialList bool) {
			if !isInInitialList {
				requeueCredentialHolders(s)
			}
		},
		UpdateFunc: func(oldSecret, newSecret *corev1.Secret) {
			if oldSecret.ResourceVersion == newSecret.ResourceVersion {
				return
			}
			requeueCredentialHolders(newSecret)
			if reconciler.AgentOwner(oldSecret.Labels) != reconciler.AgentOwner(newSecret.Labels) {
				requeueCredentialHolders(oldSecret)
			}
		},
		DeleteFunc: func(deleted coreinformers.DeletedSecret) {
			if deleted.OptionalObj != nil {
				requeueCredentialHolders(deleted.OptionalObj)
			}
		},
	})
	agentReconciler.WithCredentialCache(secretInformer.Lister())

	requeueSecretHolders := func(obj interface{}) {
		m, err := meta.Accessor(obj)
		if err != nil {
			return
		}
		if agent := m.GetLabels()[reconciler.LabelAgent]; agent != "" {
			agentQueue.add(false, agent)
		}
		for _, name := range agentReconciler.OwnerAgentNames(reconciler.AgentOwner(m.GetLabels())) {
			agentQueue.add(false, name)
		}
	}
	for _, informer := range []cache.SharedIndexInformer{leafSecrets, runnerSecrets} {
		if _, err := informer.AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
			// UNIT_BOUNDARY_DESCRIPTION: a reconcile decides from these caches, so a Secret written or removed reconciles what it serves: the agent its leaf is named for, and every agent of the owner whose runner Secrets changed.
			AddFunc: func(obj interface{}, isInInitialList bool) {
				if !isInInitialList {
					requeueSecretHolders(obj)
				}
			},
			UpdateFunc: func(oldObj, newObj interface{}) {
				if resourceVersionChanged(oldObj, newObj) {
					requeueSecretHolders(newObj)
				}
			},
			DeleteFunc: func(obj interface{}) {
				if tombstone, ok := obj.(cache.DeletedFinalStateUnknown); ok {
					obj = tombstone.Obj
				}
				// UNIT_BOUNDARY_DESCRIPTION: the watch has dropped the Secret, so nothing remembered of it can be served: without this, a runner token whose owner and agents are all gone would sit in memory for as long as this process runs.
				if m, err := meta.Accessor(obj); err == nil {
					agentReconciler.ForgetSecret(m.GetName())
				}
				requeueSecretHolders(obj)
			},
		}); err != nil {
			slog.Error("watching VM Secrets", "error", err)
			return
		}
	}

	requeueOwnedSecretHolders := func(obj interface{}) {
		if m, err := meta.Accessor(obj); err == nil {
			for _, name := range agentReconciler.SecretHolders(m) {
				agentQueue.add(true, name)
			}
		}
	}
	requeuePullSecretHolders := func(obj interface{}) {
		if m, err := meta.Accessor(obj); err == nil {
			for _, name := range agentReconciler.PullSecretHolders(m.GetName()) {
				agentQueue.add(true, name)
			}
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a Secret that leaves a watch's selector — it lost its owner label, or its ref was revoked — arrives as a delete, so the running agents that named it still hear about it; one that enters arrives as an add, and one edited reaches the agents of both the old and the new object. Each list is waited for with the other caches, so no reconcile runs before it has listed: every change after that arrives as an event, and an Add in the first list is no change.
	addSecretHandler := func(informer cache.SharedIndexInformer, requeue func(interface{}), what string) error {
		_, err := informer.AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
			AddFunc: func(obj interface{}, isInInitialList bool) {
				if !isInInitialList {
					requeue(obj)
				}
			},
			UpdateFunc: func(oldObj, newObj interface{}) {
				if resourceVersionChanged(oldObj, newObj) {
					requeue(newObj)
					requeue(oldObj)
				}
			},
			DeleteFunc: func(obj interface{}) {
				if tombstone, ok := obj.(cache.DeletedFinalStateUnknown); ok {
					obj = tombstone.Obj
				}
				requeue(obj)
			},
		})
		if err != nil {
			slog.Error("watching "+what, "error", err)
		}
		return err
	}
	if err := addSecretHandler(ownedSecrets, requeueOwnedSecretHolders, "owned Secrets"); err != nil {
		return
	}
	for _, informer := range pullSecrets {
		if err := addSecretHandler(informer, requeuePullSecretHolders, "pull Secrets"); err != nil {
			return
		}
	}
	ownedSecretFactory.Start(ctx.Done())
	for _, factory := range pullSecretFactories {
		factory.Start(ctx.Done())
	}

	if dynFactory != nil {
		dynFactory.Start(ctx.Done())
	}
	podFactory.Start(ctx.Done())
	secretFactory.Start(ctx.Done())
	leafSecretFactory.Start(ctx.Done())
	runnerSecretFactory.Start(ctx.Done())
	childFactory.Start(ctx.Done())
	configMapFactory.Start(ctx.Done())
	networkPolicyFactory.Start(ctx.Done())
	certificateFactory.Start(ctx.Done())
	releasePolicyFactory.Start(ctx.Done())
	go statefulSetInformer.RunWithContext(ctx)
	synced := []cache.InformerSynced{podInformer.Informer().HasSynced, secretInformer.Informer().HasSynced, leafSecrets.HasSynced, runnerSecrets.HasSynced, ownedSecrets.HasSynced, statefulSetInformer.HasSynced, runnerInformer.HasSynced, runnerPodInformer.HasSynced,
		configMaps.Informer().HasSynced, agentServices.Informer().HasSynced, agentAccounts.Informer().HasSynced, networkPolicies.Informer().HasSynced, runnerServices.Informer().HasSynced}
	for _, informer := range pullSecrets {
		synced = append(synced, informer.HasSynced)
	}
	if postgres == nil {
		// UNIT_BOUNDARY_DESCRIPTION: the workers and the memory and pool passes read the Agent cache without
		// UNIT_BOUNDARY_DESCRIPTION: asking whether it has listed, exactly as before; the cache wait is what
		// UNIT_BOUNDARY_DESCRIPTION: makes that true, so it stays in the list on the custom-resource path.
		synced = append(synced, agentInformer.Informer().HasSynced)
	}
	// UNIT_BOUNDARY_DESCRIPTION: a cluster that cannot read nodes still runs every other backend, so the node watch is not waited for here — it reports nothing until it syncs, rather than holding every backend's reconcile behind a permission the node role alone grants. The Certificate watch is left out of the wait for the same reason: an install without cert-manager serves no such resource, and a list that never arrives would hold every reconcile to a cache the install cannot have. The release-namespace AuthorizationPolicy watch stays out for its own: an install without Istio serves neither.
	health.blockedOn("the informer caches")
	if !cache.WaitForCacheSync(ctx.Done(), synced...) {
		slog.Error("failed to sync informer caches")
		return
	}
	health.blockedOn("")
	slog.Info("informer caches synced")

	const driftInterval = 5 * time.Minute
	driftPass := 0
	go every(ctx, driftInterval, func() {
		var n int
		driftPass++
		if postgres != nil {
			n = spreadNames(driftDue(postgres.Names(), driftPass, agentReconciler.Settled), agentQueue, driftInterval)
		} else {
			n = spreadNames(driftDue(storeNames(agentInformer.Informer().GetStore()), driftPass, agentReconciler.Settled), agentQueue, driftInterval)
		}
		slog.DebugContext(ctx, "drift sweep enqueued agents", "count", n, "over", driftInterval)
	})
	go every(ctx, 30*time.Second, func() {
		if !budgetChanged.Swap(false) {
			return
		}
		var names []string
		if postgres != nil {
			names = postgres.Names()
		} else {
			names = storeNames(agentInformer.Informer().GetStore())
		}
		slog.DebugContext(ctx, "budget change enqueued agents", "count", enqueueBudgetChange(names, agentQueue, agentReconciler.MachineWanted, driftInterval), "over", driftInterval)
	})
	go every(ctx, 30*time.Second, func() {
		parked := agentReconciler.ParkedForRetry()
		for _, name := range parked {
			agentQueue.Add(name)
		}
		if len(parked) > 0 {
			slog.DebugContext(ctx, "parked-retry re-enqueued agents", "count", len(parked))
		}
	})

	go every(ctx, 30*time.Second, func() {
		if err := agentReconciler.StoreHealthy(); err != nil {
			slog.DebugContext(ctx, "memory and pool passes skipped: the Agent store is not answering", "error", err)
			return
		}
		for _, name := range agentReconciler.MemoryPass(ctx) {
			agentQueue.Add(name)
		}
		for _, name := range agentReconciler.PoolPass(ctx) {
			agentQueue.Add(name)
		}
	})

	agentQueue.run(ctx, agentReconciler, agentLister)
}

const maxReconcileRetries = 15

type agentReconcile interface {
	Reconcile(ctx context.Context, agent *apiv1.Agent) error
	SetBackoffExceeded(ctx context.Context, name string, cause error)
}

func runAgentWorker(ctx context.Context, r agentReconcile, agents cache.GenericNamespaceLister, queue agentQueue) {
	for {
		name, shutdown := queue.Get()
		if shutdown {
			return
		}
		urgent := queue.lanes.poppedUrgent()
		slog.DebugContext(ctx, "agent reconcile dequeued", "name", name, "queueDepth", queue.Len())
		func() {
			defer queue.Done(name)
			rctx, finish := telemetry.StartReconcile(ctx, "agent")
			obj, err := agents.Get(name)
			var agent *apiv1.Agent
			if err == nil {
				agent, err = reconciler.FromCacheObject[apiv1.Agent](obj)
			}
			if err != nil {
				queue.Forget(name)
				finish(telemetry.OutcomeNotFound, nil)
				return
			}
			if err := r.Reconcile(rctx, agent); err != nil {
				if urgent {
					queue.lanes.promote(name)
				}
				queue.AddRateLimited(name)
				requeues := queue.NumRequeues(name)
				telemetry.SetRequeues(rctx, requeues)
				if requeues >= maxReconcileRetries {
					r.SetBackoffExceeded(rctx, name, err)
					slog.ErrorContext(rctx, "reconcile agent: backoff limit exceeded",
						"name", name, "requeues", requeues, "error", err)
					finish(telemetry.OutcomeBackoffExceeded, err)
					return
				}
				slog.ErrorContext(rctx, "reconcile agent; requeued",
					"name", name, "requeues", requeues, "error", err)
				finish(telemetry.OutcomeError, err)
				return
			}
			queue.Forget(name)
			finish(telemetry.OutcomeSuccess, nil)
		}()
	}
}

// UNIT_BOUNDARY_DESCRIPTION: how many workers reconcile agents. A reconcile can wait on its owner's VM runner for the runner client's whole timeout, under the owner's lock, and one worker for the install put every other owner's wake behind that wait. The workers share nothing a reconcile waits on but the Kubernetes client's rate limiter, so more of them only lower the share of owners one hung runner holds up, while queueing more calls for the same tokens.
const agentWorkers = 8

// UNIT_BOUNDARY_DESCRIPTION: the agent work queues, one per worker. An agent's owner label picks its queue, so every agent of one owner is reconciled by one worker, one at a time: the budget's read-decide-scale and the runner calls of two agents of one owner never interleave, while a runner that hangs holds up only the owners that share its worker. A name the agent cache does not hold is dropped rather than guessed at, because a guess could put one agent on two workers at once; the reconcile would only have found it missing, and the informer's add for it queues it when it lands. An Agent's owner label is set when it is created and never changes, so its queue never changes either.
type shardedAgentQueue struct {
	shards []agentQueue
	agents cache.GenericNamespaceLister
}

func newShardedAgentQueue(agents cache.GenericNamespaceLister) shardedAgentQueue {
	q := shardedAgentQueue{shards: make([]agentQueue, agentWorkers), agents: agents}
	for i := range q.shards {
		q.shards[i] = newAgentQueue(fmt.Sprintf("agent-%d", i))
	}
	return q
}

func (q shardedAgentQueue) shard(name string) (agentQueue, bool) {
	obj, err := q.agents.Get(name)
	if err != nil {
		return agentQueue{}, false
	}
	m, err := meta.Accessor(obj)
	if err != nil {
		return agentQueue{}, false
	}
	h := fnv.New32a()
	h.Write([]byte(reconciler.AgentOwner(m.GetLabels())))
	return q.shards[h.Sum32()%uint32(len(q.shards))], true
}

func (q shardedAgentQueue) Add(name string) {
	if s, ok := q.shard(name); ok {
		s.Add(name)
	}
}

func (q shardedAgentQueue) AddAfter(name string, after time.Duration) {
	if s, ok := q.shard(name); ok {
		s.AddAfter(name, after)
	}
}

func (q shardedAgentQueue) AddUrgent(name string) {
	if s, ok := q.shard(name); ok {
		s.AddUrgent(name)
	}
}

func (q shardedAgentQueue) add(background bool, name string) {
	if s, ok := q.shard(name); ok {
		s.add(background, name)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent handed over with the whole fleet, by the startup list or a store relist, waits in the background lane unless it is not settled: a start or a stop the previous controller was in the middle of, whose own urgent event died with that process, and that a wake or a scheduled run may be waiting on.
func (q shardedAgentQueue) addListed(name string) {
	obj, err := q.agents.Get(name)
	if err != nil {
		return
	}
	u, ok := obj.(*unstructured.Unstructured)
	q.add(!ok || reconciler.AgentSettled(u), name)
}

func (q shardedAgentQueue) ShutDown() {
	for _, s := range q.shards {
		s.ShutDown()
	}
}

func (q shardedAgentQueue) run(ctx context.Context, r agentReconcile, agents cache.GenericNamespaceLister) {
	var wg sync.WaitGroup
	for _, s := range q.shards {
		wg.Go(func() { runAgentWorker(ctx, r, agents, s) })
	}
	wg.Wait()
}

// UNIT_BOUNDARY_DESCRIPTION: one worker's agent queue, in two lanes. A change a person is waiting on — a wake bumping last-activity, a new Agent, a spec or annotation edit, a pod or machine moving — goes in the urgent lane; the startup list, the drift sweep, the retry and memory ticks and the controller's own status echoes go in the background lane. The worker always takes the urgent lane first, so a wake waits behind at most the one reconcile its worker is already running, not behind the fleet a restart enqueues. It is still a client-go queue with its dedupe, rate limiting and metrics: only the order of the items waiting changes.
type agentQueue struct {
	workqueue.TypedRateLimitingInterface[string]
	lanes *agentLanes
}

func newAgentQueue(name string) agentQueue {
	lanes := &agentLanes{promoted: sets.New[string]()}
	base := workqueue.NewTypedWithConfig(workqueue.TypedQueueConfig[string]{Name: name, Queue: lanes})
	delaying := workqueue.NewTypedDelayingQueueWithConfig(workqueue.TypedDelayingQueueConfig[string]{Name: name, Queue: base})
	return agentQueue{
		TypedRateLimitingInterface: workqueue.NewTypedRateLimitingQueueWithConfig(workqueue.DefaultTypedControllerRateLimiter[string](),
			workqueue.TypedRateLimitingQueueConfig[string]{Name: name, DelayingQueue: delaying}),
		lanes: lanes,
	}
}

func (q agentQueue) AddUrgent(name string) {
	q.lanes.promote(name)
	q.Add(name)
}

func (q agentQueue) add(background bool, name string) {
	switch {
	case name == "":
	case background:
		q.Add(name)
	default:
		q.AddUrgent(name)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the storage under the agent queue. The queue calls it under its own lock, but a promotion comes from informer and watch goroutines, so it has a lock of its own. A promotion waits until the queue pushes or touches the name: an agent already waiting moves to the urgent lane, and one being reconciled goes there when the queue pushes it again after Done. Removing a name from the background lane is a linear scan, which a few hundred agents do not feel.
type agentLanes struct {
	mu                 sync.Mutex
	urgent, background []string
	promoted           sets.Set[string]
	lastPopUrgent      bool
}

func (l *agentLanes) promote(name string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.promoted.Insert(name)
}

func (l *agentLanes) poppedUrgent() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.lastPopUrgent
}

func (l *agentLanes) Touch(name string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.promoted.Has(name) {
		return
	}
	l.promoted.Delete(name)
	if i := slices.Index(l.background, name); i >= 0 {
		l.background = slices.Delete(l.background, i, i+1)
		l.urgent = append(l.urgent, name)
	}
}

func (l *agentLanes) Push(name string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.promoted.Has(name) {
		l.promoted.Delete(name)
		l.urgent = append(l.urgent, name)
		return
	}
	l.background = append(l.background, name)
}

func (l *agentLanes) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.urgent) + len(l.background)
}

func (l *agentLanes) Pop() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	lane := &l.background
	l.lastPopUrgent = len(l.urgent) > 0
	if l.lastPopUrgent {
		lane = &l.urgent
	}
	name := (*lane)[0]
	*lane = (*lane)[1:]
	return name
}

// UNIT_BOUNDARY_DESCRIPTION: readiness reads the gateway StatefulSet's observed generation and update revision, which the StatefulSet controller publishes after the pod those fields describe. A status that catches up wakes its Agent in the urgent lane, as the pod watch does; a gateway scaled to zero, a resync, and every other field wake nobody. A StatefulSet created or missed while the watch was down arrives in the relist as an Add whose pod may already be ready, so a non-initial Add of a current, scaled-up one wakes its Agent too, while the startup list and an ordinary create do not; a same-name replacement arrives as an Update, and is judged the same way.
func gatewayStatefulSetWatch(add func(background bool, name string)) cache.ResourceEventHandlerDetailedFuncs {
	return cache.ResourceEventHandlerDetailedFuncs{
		AddFunc: func(obj interface{}, isInInitialList bool) {
			ss, ok := obj.(*appsv1.StatefulSet)
			if !ok || isInInitialList || !gatewayCurrent(ss) {
				return
			}
			add(false, ss.Labels[reconciler.LabelAgent])
		},
		UpdateFunc: func(oldObj, newObj interface{}) {
			oldSS, oldOK := oldObj.(*appsv1.StatefulSet)
			newSS, newOK := newObj.(*appsv1.StatefulSet)
			if !oldOK || !newOK {
				return
			}
			if oldSS.UID != newSS.UID {
				if gatewayCurrent(newSS) {
					add(false, newSS.Labels[reconciler.LabelAgent])
				}
				return
			}
			if oldSS.ResourceVersion == newSS.ResourceVersion || !gatewayStatusCaughtUp(oldSS, newSS) {
				return
			}
			add(false, newSS.Labels[reconciler.LabelAgent])
		},
	}
}

func gatewayCurrent(ss *appsv1.StatefulSet) bool {
	return gatewayScaledUp(ss) && ss.Status.UpdateRevision != "" && ss.Status.ObservedGeneration == ss.Generation
}

func gatewayScaledUp(ss *appsv1.StatefulSet) bool {
	return ss.Spec.Replicas == nil || *ss.Spec.Replicas > 0
}

func gatewayStatusCaughtUp(oldSS, newSS *appsv1.StatefulSet) bool {
	if !gatewayScaledUp(newSS) {
		return false
	}
	return oldSS.Status.ObservedGeneration != newSS.Status.ObservedGeneration ||
		oldSS.Status.UpdateRevision != newSS.Status.UpdateRevision
}

func specOrAnnotationsChanged(oldAgent, newAgent *unstructured.Unstructured) bool {
	return oldAgent == nil || oldAgent.GetGeneration() != newAgent.GetGeneration() ||
		!maps.Equal(oldAgent.GetAnnotations(), newAgent.GetAnnotations())
}

type deletedAgent struct {
	name, owner string
	uid         types.UID
}

// UNIT_BOUNDARY_DESCRIPTION: how many times a deleted Agent's cleanup is retried. The backoff doubles from a second to five minutes, so this is about three quarters of an hour; past it the orphan sweep, which finds machines no Agent claims, collects what is left. A cleanup is that old when it runs, so it reads the Agent live first: the name may belong to an Agent created again since, and its machine and home must stay.
const maxDeleteRetries = 12

// UNIT_BOUNDARY_DESCRIPTION: cleans up deleted Agents off the informer's goroutine. Removing a vm agent's machine is a call to its owner's runner, and a runner that is restarting would otherwise hold up every other event the informer delivers.
func runDeleteWorker(ctx context.Context, r *reconciler.AgentReconciler, queue workqueue.TypedRateLimitingInterface[deletedAgent]) {
	for {
		item, shutdown := queue.Get()
		if shutdown {
			return
		}
		func() {
			defer queue.Done(item)
			err := r.Delete(ctx, item.name, item.owner, item.uid)
			if err == nil {
				queue.Forget(item)
				return
			}
			if queue.NumRequeues(item) >= maxDeleteRetries {
				slog.ErrorContext(ctx, "deleted agent cleanup: giving up, the orphan sweep collects the rest", "agent", item.name, "owner", item.owner, "uid", item.uid, "error", err)
				queue.Forget(item)
				return
			}
			slog.WarnContext(ctx, "deleted agent cleanup failed; retrying", "agent", item.name, "owner", item.owner, "uid", item.uid, "error", err)
			queue.AddRateLimited(item)
		}()
	}
}

func resourceVersionChanged(oldObj, newObj interface{}) bool {
	oldMeta, err := meta.Accessor(oldObj)
	if err != nil {
		return true
	}
	newMeta, err := meta.Accessor(newObj)
	if err != nil {
		return true
	}
	return oldMeta.GetResourceVersion() != newMeta.GetResourceVersion()
}

func storeNames(store cache.Store) []string {
	items := store.List()
	names := make([]string, 0, len(items))
	for _, obj := range items {
		if u := unstructuredFrom(obj); u != nil {
			names = append(names, u.GetName())
		}
	}
	return names
}

// UNIT_BOUNDARY_DESCRIPTION: openStore rides out a database that is restarting with the controller and refuses to lead without one. Six attempts span about half a minute; past that the pod exits and comes back, which is visible where a zombie leader was not.
func openStore(ctx context.Context, cfg *config.Config) *store.Store {
	backoff := time.Second
	for attempt := 1; ; attempt++ {
		opened, err := store.Open(ctx, cfg.DatabaseURL, cfg.Namespace)
		if err == nil {
			return opened
		}
		slog.Error("opening the Agent store", "attempt", attempt, "error", err)
		if attempt >= 6 {
			os.Exit(1)
		}
		select {
		case <-ctx.Done():
			os.Exit(1)
		case <-time.After(backoff):
		}
		backoff *= 2
	}
}

// UNIT_BOUNDARY_DESCRIPTION: awaitAbsorbed refuses a database this cluster never moved into. A store row without the marker's stamp is a fresh or foreign database whose empty fleet the sweeps would otherwise read as authoritative; an unreadable one is retried a few times and then refused too.
func awaitAbsorbed(ctx context.Context, st *store.Store, expected string) error {
	backoff := time.Second
	var last error
	for attempt := 1; attempt <= 5; attempt++ {
		last = st.AssertAbsorbed(ctx, expected)
		if last == nil {
			return nil
		}
		if attempt == 5 {
			break
		}
		slog.Warn("the Agent store is not the absorbed one yet; retrying", "attempt", attempt, "error", last)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff):
		}
		backoff *= 2
	}
	return last
}

// UNIT_BOUNDARY_DESCRIPTION: recordAnchorsWhenReady repeats the startup pass until every Agent has an anchor and the record is written. The api-server's barrier reads that record, so a pass that failed once must be tried again rather than left for a sweep that never records it; it runs beside the fleet, not in front of it. A later round repeats only the Agents the previous one did not finish, so the record never waits for a fleet-sized pass twice.
func recordAnchorsWhenReady(ctx context.Context, r *reconciler.AgentReconciler, st *store.Store, holder string, enqueue func(string)) {
	backoff := time.Second
	var only []string
	for {
		retry, err := r.EnsureAnchors(ctx, enqueue, only)
		if err == nil && len(retry) == 0 {
			err = st.RecordAnchorsEnsured(ctx, holder)
			if err == nil {
				slog.Info("the startup anchor pass is recorded", "holder", holder)
				return
			}
		}
		if err == nil {
			err = fmt.Errorf("%d Agent(s) still wait for a previous anchor to be removed", len(retry))
		}
		slog.Warn("the startup anchor pass is not complete; retrying", "error", err, "agents", len(retry), "in", backoff)
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		only = retry
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

// UNIT_BOUNDARY_DESCRIPTION: leaderBlockedTimeout is how long a leader may stand unable to reconcile before its liveness probe gives up on it. A restart releases the Lease, and the standby takes over from a leader that only looked healthy: a store whose feed is down while it still answers a ping, or a startup stage that makes no progress (the install check, the first list, the anchor sweep, the cache sync). It sits well above a normal start and a resync, so a blip is not a restart, and a sweep that keeps finishing anchors is not a stall however long it runs.
const leaderBlockedTimeout = 3 * time.Minute

// UNIT_BOUNDARY_DESCRIPTION: healthState is what the kubelet reads. Ready means the store answered a ping within the last thirty seconds, for a leader and a standby alike: a standby must read ready or a one-replica Deployment's rolling update never replaces the leader. Live means this replica does its work, and only a leader is judged by that: one with no progress in a startup stage, or whose store has not served the fleet, for leaderBlockedTimeout, is restarted and the standby takes the Lease, while a standby is not restarted by an outage both replicas share. A worker that wedges after startup is not what these probes see.
type healthState struct {
	// UNIT_BOUNDARY_DESCRIPTION: the store answers the fleet on its own clock, so the probe reads when it last did rather than accumulating probe results: a feed that reconnected between two probes is recovery, and a store that has served for longer than the bound is an outage, whoever looked last. The probe reads nothing else from the store, because asking it for its fleet waits on a relist that compares the fleet under a lock.
	hasStore      bool
	storeServedAt func() time.Time
	lastOK        atomic.Int64
	// UNIT_BOUNDARY_DESCRIPTION: leadingSince is zero while this replica is a standby, and the instant it started leading otherwise; the store's health and the startup stages only decide the probes of a leader.
	leadingSince atomic.Int64
	// UNIT_BOUNDARY_DESCRIPTION: stage names what a starting leader waits for and stageSince when it last moved, which a sweep that finishes one anchor at a time refreshes; the empty stage means the leader reached its workers.
	stage      atomic.Value
	stageSince atomic.Int64
}

func newHealth(postgres *store.Store) *healthState {
	h := &healthState{}
	if postgres != nil {
		h.hasStore = true
		h.storeServedAt = postgres.ServedAt
	}
	h.markContact()
	return h
}

func (h *healthState) markContact() { h.lastOK.Store(time.Now().Unix()) }

func (h *healthState) lead() { h.leadingSince.Store(time.Now().Unix()) }

// UNIT_BOUNDARY_DESCRIPTION: blockedOn names the stage a starting leader waits for and starts its clock; the empty stage clears both, which is where a leader that reached its workers stands.
func (h *healthState) blockedOn(stage string) {
	if stage == "" {
		h.stage.Store("")
		h.stageSince.Store(0)
		return
	}
	h.stageSince.Store(time.Now().Unix())
	h.stage.Store(stage)
}

// UNIT_BOUNDARY_DESCRIPTION: progress restarts a stage's clock, for a pass that works through the fleet one anchor at a time: a sweep that advances is not a wedged leader, however long it takes, and one that stands still is. It touches no other clock.
func (h *healthState) progress() { h.stageSince.Store(time.Now().Unix()) }

// UNIT_BOUNDARY_DESCRIPTION: blockedForSustained is what the liveness probe answers: why the leader cannot work, once it has been so for leaderBlockedTimeout, and nothing otherwise. Each clock is read once and a zero clock reads as recovered, so a leader that has just served the fleet again is never failed on a stale reading.
func (h *healthState) blockedForSustained() error {
	if h.leadingSince.Load() == 0 {
		return nil
	}
	stage, _ := h.stage.Load().(string)
	if since := h.stageSince.Load(); stage != "" && since != 0 && time.Since(time.Unix(since, 0)) >= leaderBlockedTimeout {
		return fmt.Errorf("waiting for %s", stage)
	}
	if !h.hasStore {
		return nil
	}
	// UNIT_BOUNDARY_DESCRIPTION: a store that has not answered yet is the startup stage's business, not an outage: the stage that waits for its first list is set before it, and counting both would fail a leader whose install check and first list each took most of the bound while neither stood still.
	served := h.storeServedAt()
	if served.IsZero() || time.Since(served) < leaderBlockedTimeout {
		return nil
	}
	return fmt.Errorf("the Agent store has not answered for %s", time.Since(served).Round(time.Second))
}

func (h *healthState) mux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		if err := h.blockedForSustained(); err != nil {
			slog.Error("the leader cannot reconcile; failing liveness", "reason", err, "for", leaderBlockedTimeout)
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = fmt.Fprintf(w, "the leader cannot reconcile: %s\n", err)
			return
		}
		if h.leadingSince.Load() != 0 && h.hasStore && time.Since(time.Unix(h.lastOK.Load(), 0)) > 2*time.Minute {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, "the Agent store has not answered\n")
			return
		}
		_, _ = io.WriteString(w, "ok\n")
	})
	// UNIT_BOUNDARY_DESCRIPTION: readiness is not leadership. A standby replica must read as ready or a
	// UNIT_BOUNDARY_DESCRIPTION: one-replica Deployment's rolling update never replaces the leader: the new pod
	// UNIT_BOUNDARY_DESCRIPTION: cannot take the Lease while the old one holds it, and the rollout waits for the
	// UNIT_BOUNDARY_DESCRIPTION: new pod's readiness before it stops the old one. Readiness here means the
	// UNIT_BOUNDARY_DESCRIPTION: process can serve the moment it acquires the Lease, which is its store answering.
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, _ *http.Request) {
		if h.hasStore && time.Since(time.Unix(h.lastOK.Load(), 0)) > 30*time.Second {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, "the Agent store has not answered lately\n")
			return
		}
		_, _ = io.WriteString(w, "ok\n")
	})
	return mux
}

func (h *healthState) serve(ctx context.Context, port int) {
	server := &http.Server{Addr: fmt.Sprintf(":%d", port), Handler: h.mux(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		slog.Error("the health server stopped", "error", err)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: waitForStore holds the controller's work until the first list has answered:
// UNIT_BOUNDARY_DESCRIPTION: an empty cache is not an empty fleet, and acting on it would tear down every
// UNIT_BOUNDARY_DESCRIPTION: gateway.
func waitForStore(ctx context.Context, s *store.Store) {
	t := time.NewTicker(100 * time.Millisecond)
	defer t.Stop()
	for !s.Synced() {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the drift pass hands every agent to the workers a little at a time, so a create arriving mid-pass is answered rather than queued behind the fleet. The store's own relist is what notices a change; this pass is the periodic re-check the controller has always done.
func spreadNames(names []string, queue interface{ AddAfter(string, time.Duration) }, over time.Duration) int {
	if len(names) == 0 {
		return 0
	}
	for i, name := range names {
		queue.AddAfter(name, time.Duration(i)*over/time.Duration(len(names)))
	}
	return len(names)
}

// UNIT_BOUNDARY_DESCRIPTION: how many drift passes a settled agent sits out of. Every reconcile costs a few dozen API calls, and on a fleet of thousands, most of it asleep or already running, reconciling every agent every pass was nearly all of the controller's requests. A settled agent — asleep with nothing left to converge, or running with every check that used to need this pass on a timer of its own: a hand-off or a held roll asks the owner's running agents to look again, the pressure watch requeues one itself, a budget change reaches one whose machine should run at once, and an owner's gateway is watched — only repairs what changed without an event, so it is visited one pass in six.
const sleeperDriftPasses = 6

// UNIT_BOUNDARY_DESCRIPTION: what a budget change hands names to: the background lane at once, or a delayed add.
type budgetQueue interface {
	add(bool, string)
	AddAfter(string, time.Duration)
}

// UNIT_BOUNDARY_DESCRIPTION: a budget change handed to the queue: the agents whose machine should run go at once, because the spread reaches its last agent later than the drift pass a running machine was sure of rounding the change on, and the rest — asleep, or with nothing left to converge — take their turn in the spread.
func enqueueBudgetChange(names []string, queue budgetQueue, wanted func(string) bool, over time.Duration) int {
	var now, rest []string
	for _, name := range names {
		if wanted(name) {
			now = append(now, name)
		} else {
			rest = append(rest, name)
		}
	}
	for _, name := range now {
		queue.add(true, name)
	}
	return len(now) + spreadNames(rest, queue, over)
}

// UNIT_BOUNDARY_DESCRIPTION: the agents a drift pass visits: every agent that is not settled, and of those that are, the sixth whose name hashes to this pass, so the settled agents spread evenly over the passes.
func driftDue(names []string, pass int, settled func(string) bool) []string {
	due := names[:0:0]
	for _, name := range names {
		h := fnv.New32a()
		h.Write([]byte(name))
		if !settled(name) || int(h.Sum32()%sleeperDriftPasses) == pass%sleeperDriftPasses {
			due = append(due, name)
		}
	}
	return due
}

func every(ctx context.Context, interval time.Duration, fn func()) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			fn()
		}
	}
}

func unstructuredFrom(obj interface{}) *unstructured.Unstructured {
	if u, ok := obj.(*unstructured.Unstructured); ok {
		return u
	}
	if tombstone, ok := obj.(cache.DeletedFinalStateUnknown); ok {
		if u, ok := tombstone.Obj.(*unstructured.Unstructured); ok {
			return u
		}
	}
	return nil
}
