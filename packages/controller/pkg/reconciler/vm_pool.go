package reconciler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
)

// UNIT_BOUNDARY_DESCRIPTION: the fields of an owner's UserBudget that override their VM pool. A field left nil is the install's value. The pool is read on every reconcile of every vm agent and on every memory pass, and a starting machine reconciles every half second, so the overrides are kept in memory: the memory pass reads them again every 30 seconds, and a reconcile reads them only for an owner not yet seen, when it starts a machine, or when the owner's runner claim is about to be created — the memory pass skips an owner with nothing running, and a claim built from a stale pool would keep that size, since a claim never shrinks.
// UNIT_BOUNDARY_DESCRIPTION: the map is written from a live read alone: the cache only tells the memory pass whether that read is needed, by showing the version the map holds. A size kept for good — a machine's start, a claim — therefore always came from the API server, and a cache that lags costs a request rather than a size.
type vmPool struct {
	memory  *resource.Quantity
	cpu     *resource.Quantity
	storage *resource.Quantity
	// UNIT_BOUNDARY_DESCRIPTION: the resourceVersion the UserBudget was read at, "" when the read found none: the memory pass holds it against the cache's to know whether a live read is needed.
	version string
}

// UNIT_BOUNDARY_DESCRIPTION: an owner whose UserBudget this process has never read has no pool, and that is not the same as an empty one. The install's default is smaller than some owners' pools and larger than others: sized from it, a claim grows to it and can never shrink again, a memory limit falls under the machines already running on it, and their next machine is sized past the pool they meant. Every caller that would set a size from the pool refuses and retries instead; one that only counts what the machines hold keeps counting from what it does know — an Agent's own memory where its share of the pool is unknown, and no limit at all — so a count is never built from a pool this process has not read.
var errVMPoolUnread = errors.New("the owner's UserBudget is unread, so their VM pool is unknown")

func (r *AgentReconciler) vmPoolOf(ctx context.Context, owner string) (vmPool, error) {
	if pool, ok := r.vmPools.Load(owner); ok {
		return pool.(vmPool), nil
	}
	return r.refreshVMPool(ctx, owner)
}

// UNIT_BOUNDARY_DESCRIPTION: reads the owner's UserBudget again, live, for the reads that size what a start or a claim keeps. A read that fails keeps the overrides last read, so an API server that is slow for a moment does not shrink a pool back to the install's; an owner never read at all has none to keep, which is what errVMPoolUnread says.
func (r *AgentReconciler) refreshVMPool(ctx context.Context, owner string) (vmPool, error) {
	obj, err := r.backend.GetBudget(ctx, owner)
	return r.storeVMPool(owner, obj, err)
}

// UNIT_BOUNDARY_DESCRIPTION: the memory pass's look at one owner, where the cache says whether a live read is needed and never supplies a size: a pool the map holds at the version the cache shows is current, whether that is a budget or no budget at all, and costs nothing; any other answer reads live. A cache that has not listed — and an install whose store is the rows, or one granted no list and watch on userbudgets — reads live too, since an unlisted cache shows no budget for every owner.
func (r *AgentReconciler) refreshVMPoolFromCache(ctx context.Context, owner string) (vmPool, error) {
	if !r.budgetCacheReady() {
		return r.refreshVMPool(ctx, owner)
	}
	version := ""
	obj, err := r.budgetCache.ByNamespace(r.config.Namespace).Get("budget-" + owner)
	switch {
	case err == nil:
		version = obj.(*unstructured.Unstructured).GetResourceVersion()
	case !k8serrors.IsNotFound(err):
		slog.Warn("vm memory: reading the owner's UserBudget from the cache, the pool stays as it was", "owner", owner, "error", err)
		return r.lastVMPool(owner, err)
	}
	if current, ok := r.vmPools.Load(owner); ok && current.(vmPool).version == version {
		return current.(vmPool), nil
	}
	return r.refreshVMPool(ctx, owner)
}

func (r *AgentReconciler) storeVMPool(owner string, obj *unstructured.Unstructured, err error) (vmPool, error) {
	var pool vmPool
	switch {
	case k8serrors.IsNotFound(err):
	case err != nil:
		slog.Warn("vm runner: reading the owner's UserBudget, the pool stays as it was", "owner", owner, "error", err)
		return r.lastVMPool(owner, err)
	default:
		b, err := FromCacheObject[apiv1.UserBudget](obj)
		if err != nil {
			slog.Warn("vm runner: decoding the owner's UserBudget, the pool stays as it was", "owner", owner, "error", err)
			return r.lastVMPool(owner, err)
		}
		pool = vmPool{memory: b.Spec.Memory, cpu: b.Spec.CPU, storage: b.Spec.Storage, version: obj.GetResourceVersion()}
	}
	// UNIT_BOUNDARY_DESCRIPTION: a storage limit that moved is applied by a reconcile of the owner's agents, and a read that finds it moved — the memory pass's, after a budget notification that never arrived — asks for one, rather than leaving it to the drift pass.
	if last, ok := r.vmPools.Load(owner); ok && !quantitiesEqual(last.(vmPool).storage, pool.storage) && r.requeue != nil {
		// UNIT_BOUNDARY_DESCRIPTION: every agent of the owner is asked, not one: the read records the new limit, so no later read sees it move again, and an agent deleted before its turn would take the grow with it.
		for _, name := range r.OwnerAgentNames(owner) {
			r.requeue(name, time.Second)
		}
	}
	r.vmPools.Store(owner, pool)
	return pool, nil
}

// UNIT_BOUNDARY_DESCRIPTION: the pool last read for the owner, or the refusal to answer for one this process has never read.
func (r *AgentReconciler) lastVMPool(owner string, cause error) (vmPool, error) {
	if last, ok := r.vmPools.Load(owner); ok {
		return last.(vmPool), nil
	}
	return vmPool{}, fmt.Errorf("%w: %w", errVMPoolUnread, cause)
}

func (r *AgentReconciler) runnerLimitMiB(ctx context.Context, owner string) (int, error) {
	pool, err := r.vmPoolOf(ctx, owner)
	if err != nil {
		return 0, err
	}
	if pool.memory != nil {
		return int(pool.memory.Value() >> 20), nil
	}
	if res := r.config.VM.Runner.Resources; res != nil {
		if q, ok := res.Limits[corev1.ResourceMemory]; ok {
			return int(q.Value() >> 20), nil
		}
	}
	return 0, nil
}

func (r *AgentReconciler) runnerCPUCeiling(ctx context.Context, owner string) (*resource.Quantity, error) {
	pool, err := r.vmPoolOf(ctx, owner)
	if err != nil {
		return nil, err
	}
	if pool.cpu != nil {
		return pool.cpu, nil
	}
	if res := r.config.VM.Runner.Resources; res != nil {
		if q, ok := res.Limits[corev1.ResourceCPU]; ok {
			return &q, nil
		}
	}
	// UNIT_BOUNDARY_DESCRIPTION: an install that sets only the memory it gives the runner still needs a CPU bound at creation, or a runaway VMM takes the node until a resize lands, and for ever on a cluster that cannot resize. Every machine the pool can hold at boot costs the warm-up floor of memory, so the machines that fit plus one more for the runner is the figure. It is a cap on the pod, not on how many machines are ever admitted: once machines warm up, admission counts their measured use and headroom rather than their floors, so more of them may fit and share this cap, and a guest can be throttled below its vCPUs when they all use them at once.
	limitMiB, err := r.runnerLimitMiB(ctx, owner)
	if err != nil {
		return nil, err
	}
	if limitMiB <= 0 {
		return nil, nil
	}
	// UNIT_BOUNDARY_DESCRIPTION: with no warm-up floor to divide the pool by, two machines' worth is the figure: each takes at most half of it, so an owner can still run a pair and no single VMM can take the node's every core. One machine would cap a pair below what the pool they were given allows, and any further one is a guess. It is a creation cap only: lightly resident machines beyond the pair may fit and share it, and then be throttled below their vCPUs while they use them together.
	boot := r.config.VM.Runner.BootMiB
	machines := 2
	if boot > 0 {
		machines = limitMiB/boot + 1
	}
	cpus := resource.NewQuantity(int64(machines*max(r.config.VM.Runner.MachineCPUs, 1)), resource.DecimalSI)
	return cpus, nil
}

func (r *AgentReconciler) runnerStorageCeiling(ctx context.Context, owner string) (resource.Quantity, error) {
	pool, err := r.vmPoolOf(ctx, owner)
	if err != nil {
		return resource.Quantity{}, err
	}
	if pool.storage != nil {
		return *pool.storage, nil
	}
	ceiling, err := resource.ParseQuantity(r.config.VM.Runner.Storage)
	if err != nil {
		return resource.Quantity{}, fmt.Errorf("vm runner storage %q is not a quantity: %w", r.config.VM.Runner.Storage, err)
	}
	return ceiling, nil
}

// UNIT_BOUNDARY_DESCRIPTION: Cmp can convert its receiver in place, and the cached pool's quantity is read by reconciles meanwhile, so the comparison works on a copy.
func quantitiesEqual(a, b *resource.Quantity) bool {
	if a == nil || b == nil {
		return a == b
	}
	x := *a
	return x.Cmp(*b) == 0
}
