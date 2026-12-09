package reconciler

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// UNIT_BOUNDARY_DESCRIPTION: how long a pressure watch on a runner that does not serve the pressure read waits before it asks again: a runner handed off to a newer release serves it without a new pod.
const pressureUnservedBackoff = 10 * time.Minute

// UNIT_BOUNDARY_DESCRIPTION: how long after a reclaim under pressure the owner's runner is not reclaimed for again on its signal. The machines it hibernated take seconds to stop, and until they have, the runner's working set still counts them, so a second signal would hibernate more agents for room already freed.
const pressureReclaimCooldown = 15 * time.Second

// UNIT_BOUNDARY_DESCRIPTION: how long a pressure watch that failed a read waits before asking again, doubling up to pressureReconnectMax. A settled agent no longer reconciles every minute, so a watch ended by one failed read — a runner restarting, a connection dropped — would be started again only by the next change: the watch keeps asking the runner itself until it answers.
const (
	pressureReconnect    = time.Second
	pressureReconnectMax = 30 * time.Second
)

// UNIT_BOUNDARY_DESCRIPTION: starts the one pressure watch on the owner's runner, unless it is already running. Only a runner in the cluster with a read pool and a memory limit reports pressure; the host runner admits against a share of the Mac's memory the controller never learns. The watch lives no longer than the reconciler's lifetime or the runner, retries a read that failed, and asks a runner that does not serve the read again after pressureUnservedBackoff, rather than ending and waiting for a reconcile the drift pass no longer brings: a runner handed off to a newer release serves it without a new pod. An owner whose pool cannot be read is left to its next reconcile.
func (r *AgentReconciler) watchRunnerPressure(runner *vmrunner.Client, owner string) {
	if r.lifetime == nil || r.config.VM.Runner.HostAddress != "" {
		return
	}
	if limit, err := r.runnerLimitMiB(r.lifetime, owner); err != nil || limit == 0 {
		return
	}
	r.machineWatchMu.Lock()
	defer r.machineWatchMu.Unlock()
	if _, ok := r.pressureWatches[owner]; ok {
		return
	}
	if r.pressureWatches == nil {
		r.pressureWatches = map[string]*machineWatch{}
	}
	ctx, cancel := context.WithCancel(r.lifetime)
	w := &machineWatch{cancel: cancel}
	r.pressureWatches[owner] = w
	go r.awaitRunnerPressure(ctx, w, runner, owner)
}

func (r *AgentReconciler) unwatchRunnerPressure(owner string) {
	r.machineWatchMu.Lock()
	defer r.machineWatchMu.Unlock()
	if w, ok := r.pressureWatches[owner]; ok {
		w.cancel()
		delete(r.pressureWatches, owner)
	}
}

func (r *AgentReconciler) awaitRunnerPressure(ctx context.Context, w *machineWatch, runner *vmrunner.Client, owner string) {
	defer func() {
		r.machineWatchMu.Lock()
		if r.pressureWatches[owner] == w {
			delete(r.pressureWatches, owner)
		}
		r.machineWatchMu.Unlock()
		w.cancel()
	}()
	var since uint64
	wait := pressureReconnect
	for ctx.Err() == nil {
		asked := time.Now()
		p, err := runner.WaitPressure(ctx, since, vmStatusWait)
		if errors.Is(err, vmrunner.ErrNotServed) {
			select {
			case <-ctx.Done():
			case <-time.After(pressureUnservedBackoff):
			}
			runner = r.freshRunnerClient(ctx, owner, runner)
			continue
		}
		if err != nil {
			select {
			case <-ctx.Done():
			case <-time.After(wait):
			}
			if wait == pressureReconnectMax {
				runner = r.freshRunnerClient(ctx, owner, runner)
			}
			wait = min(2*wait, pressureReconnectMax)
			continue
		}
		wait = pressureReconnect
		if p.Version == since {
			// UNIT_BOUNDARY_DESCRIPTION: a closing runner answers every wait at once, so an unchanged answer that came early waits out the rest of a second before asking again.
			select {
			case <-ctx.Done():
			case <-time.After(time.Second - time.Since(asked)):
			}
			continue
		}
		since = p.Version
		if p.Pressured {
			r.pressurePass(ctx, owner, p)
		}
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the memory pass for one owner, run on their runner's pressure signal rather than on the half-minute tick.
func (r *AgentReconciler) pressurePass(ctx context.Context, owner string, p vmrunner.RunnerPressure) {
	if r.agentCache == nil {
		return
	}
	agents, err := r.ownerAgents(ctx, owner, true)
	if err != nil {
		slog.WarnContext(ctx, "vm memory: listing the owner's agents under pressure", "owner", owner, "error", err)
		return
	}
	if name, ok := r.ownerMemoryPass(ctx, owner, agents, &p); ok && r.requeue != nil {
		r.requeue(name, 0)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: the runner may have been replaced while the watch waited, with a new token or CA, and no reconcile can replace a registered watch, so a watch that waited out an unserved read, or keeps failing at its longest backoff, asks with a client built from the runner's current Secrets; one that cannot be built keeps the old client and is tried again on the next retry.
func (r *AgentReconciler) freshRunnerClient(ctx context.Context, owner string, current *vmrunner.Client) *vmrunner.Client {
	if fresh, err := r.runnerFor(ctx, owner); err == nil {
		return fresh
	}
	return current
}
