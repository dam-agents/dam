package reconciler

import (
	"context"
	"fmt"
	"time"

	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

const (
	// UNIT_BOUNDARY_DESCRIPTION: the idle floor of the passes that free room on
	// UNIT_BOUNDARY_DESCRIPTION: their own initiative — the 90% pass and the
	// UNIT_BOUNDARY_DESCRIPTION: runner's pressure signal — where a machine
	// UNIT_BOUNDARY_DESCRIPTION: someone used a minute ago must not be taken
	// UNIT_BOUNDARY_DESCRIPTION: and nothing is waiting on the room.
	reclaimIdleFloor = 3 * time.Minute
	// UNIT_BOUNDARY_DESCRIPTION: the floor of the one reclaim that a start is
	// UNIT_BOUNDARY_DESCRIPTION: waiting for: an owner who started an agent
	// UNIT_BOUNDARY_DESCRIPTION: said so, so the machine of theirs that has been
	// UNIT_BOUNDARY_DESCRIPTION: idle half a minute is the room to free.
	refusedStartFloor = 30 * time.Second
)

type reclaimCandidate struct {
	name            string
	idleSince       time.Time
	forRefusedStart bool
	vmMiB           int
	booting         bool
	holdsNothing    bool
}

func (r *AgentReconciler) reclaimableAgents(ctx context.Context, self, owner string, forRefusedStart bool) ([]reclaimCandidate, error) {
	agents, err := r.backend.List(ctx, labels.SelectorFromSet(labels.Set{envoyOwnerLabel: owner}))
	if err != nil {
		return nil, fmt.Errorf("listing owner agents: %w", err)
	}

	now := r.clockNow().UTC()
	var out []reclaimCandidate
	for i := range agents {
		item := &agents[i]
		if item.GetName() == self {
			continue
		}
		peer, err := FromCacheObject[apiv1.Agent](item)
		if err != nil {
			return nil, fmt.Errorf("decoding agent %s: %w", item.GetName(), err)
		}
		if r.specFromCustomResources() && !peer.Spec.IsVM() {
			continue
		}
		idleTimeout := effectiveIdleTimeout(peer.Spec.HibernationTimeout, r.config.AgentBase)
		idleSince, ok := reclaimEligible(peer, idleTimeout, now, r.reclaimFloor(peer, now, forRefusedStart))
		if !ok {
			continue
		}
		up, err := r.gatewayDesiredUp(ctx, peer.Name)
		if err != nil {
			return nil, err
		}
		if !up {
			continue
		}
		out = append(out, reclaimCandidate{
			name:            peer.Name,
			idleSince:       idleSince,
			forRefusedStart: forRefusedStart,
			vmMiB:           r.accountedMemoryMiB(ctx, owner, peer.Name),
			booting:         vmBootInProgress(item, idleTimeout, now) || bootAfterAWait(peer),
			holdsNothing:    r.refusedWithoutMachine(peer) || r.waitingForRoom(peer),
		})
	}
	return out, nil
}

// UNIT_BOUNDARY_DESCRIPTION: a start that waited for the node still names that wait on its status while the boot the runner then admitted runs, since the runner keeps the reason until the boot completes. A start still waiting holds nothing and one the runner boots is a wake on its way, so neither is room a reclaim may take.
func bootAfterAWait(peer *apiv1.Agent) bool {
	switch readReason(peer.Status.Conditions, apiv1.ConditionAgentPodReady) {
	case vmrunner.ReasonAwaitingAllocation, apiv1.ReasonAwaitingAllocation:
		return true
	}
	return false
}

// UNIT_BOUNDARY_DESCRIPTION: the floor a peer is held to. A start a runner refused for
// UNIT_BOUNDARY_DESCRIPTION: room is an owner asking for a machine now, so it frees one
// UNIT_BOUNDARY_DESCRIPTION: idle half a minute rather than three; and one whose machine
// UNIT_BOUNDARY_DESCRIPTION: began holding memory inside that half minute is held to no
// UNIT_BOUNDARY_DESCRIPTION: floor at all, since a wake that answered a single request and
// UNIT_BOUNDARY_DESCRIPTION: then idled is the room it holds and nothing else. Whether it
// UNIT_BOUNDARY_DESCRIPTION: woke is read from the stamp of the machine's own start, which
// UNIT_BOUNDARY_DESCRIPTION: only a start or a wake moves: a readiness that went false for a
// UNIT_BOUNDARY_DESCRIPTION: failed request and true again on the next is a machine that
// UNIT_BOUNDARY_DESCRIPTION: never stopped holding its room, so it keeps the half minute. The
// UNIT_BOUNDARY_DESCRIPTION: passes that free room on their own initiative keep their floor.
func (r *AgentReconciler) reclaimFloor(peer *apiv1.Agent, now time.Time, forRefusedStart bool) time.Duration {
	if !forRefusedStart {
		return reclaimIdleFloor
	}
	if up, err := time.Parse(time.RFC3339Nano, peer.Annotations[annMachineUp]); err == nil && now.Sub(up) < refusedStartFloor {
		return 0
	}
	return refusedStartFloor
}

func reclaimEligible(peer *apiv1.Agent, idleTimeout time.Duration, now time.Time, floor time.Duration) (time.Time, bool) {
	annotations := peer.Annotations
	if idleTimeout <= 0 {
		return time.Time{}, false
	}
	if annotations[annActiveSession] == "true" || annotations[annInvocationsActive] == "true" {
		return time.Time{}, false
	}
	if annotations[annSweepable] == "true" {
		return time.Time{}, false
	}
	if annotations[annStopRequested] != "" {
		return time.Time{}, false
	}
	last, err := time.Parse(time.RFC3339, annotations[annLastActivity])
	if err != nil {
		return time.Time{}, false
	}
	if now.Sub(last) < floor {
		return time.Time{}, false
	}
	return last, true
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent as it is now, for a pass that decided from an earlier read and is about to act on it under the owner's lock, the lock a reclaim stops a machine and records it down under. An Agent deleted or replaced since the read answers errAgentDeleted.
func (r *AgentReconciler) liveAgent(ctx context.Context, read *apiv1.Agent) (*unstructured.Unstructured, error) {
	live, err := r.backend.Get(ctx, read.Name)
	if k8serrors.IsNotFound(err) || err == nil && live.GetUID() != read.UID {
		return nil, errAgentDeleted
	}
	if err != nil {
		return nil, fmt.Errorf("re-reading the agent: %w", err)
	}
	return live, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether the live Agent reads as one a reclaim put to sleep and nothing has woken: the stamp parses, no activity is newer than it, nothing asks the Agent to run — its own timeout, which is the live one, an attached session, background work or a hard stop — and no parked Invocation target waits on room.
func (r *AgentReconciler) reclaimedAsleep(live *unstructured.Unstructured) bool {
	annotations := live.GetAnnotations()
	stamp, err := time.Parse(time.RFC3339, annotations[annReclaimedAt])
	if err != nil {
		return false
	}
	last, err := time.Parse(time.RFC3339, annotations[annLastActivity])
	if err != nil || last.After(stamp) {
		return false
	}
	if shouldRun(annotations, effectiveIdleTimeout(hibernationOverride(live), r.config.AgentBase), r.clockNow().UTC()) {
		return false
	}
	conds := readIdleConditions(live)
	return !parkedTargetWaits(annotations, conds.readyReason, conds.podReadyReason)
}

// UNIT_BOUNDARY_DESCRIPTION: whether a reclaim holds the live Agent down, which a pass asks under the owner's lock before it records the agent up. A reclaim only takes an agent idle past a floor, so only a stamp newer than the activity the pass read is one that landed during it. A pass that decided to run on the stamp it read is not overruled by the record; any other pass reads the record, which is down when it read the record before the reclaim took it down and up when something woke the Agent since.
func (r *AgentReconciler) reclaimHolds(ctx context.Context, read *apiv1.Agent, live *unstructured.Unstructured, fromRead bool) (bool, error) {
	if !r.reclaimedAsleep(live) {
		return false, nil
	}
	stamp, stampErr := time.Parse(time.RFC3339, live.GetAnnotations()[annReclaimedAt])
	last, lastErr := time.Parse(time.RFC3339, read.Annotations[annLastActivity])
	if stampErr == nil && live.GetAnnotations()[annReclaimedAt] != read.Annotations[annReclaimedAt] && (lastErr != nil || stamp.After(last)) {
		return true, nil
	}
	if fromRead {
		return false, nil
	}
	up, err := r.gatewayDesiredUp(ctx, read.Name)
	if err != nil {
		return false, err
	}
	return !up, nil
}
