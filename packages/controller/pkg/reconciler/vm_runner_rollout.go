package reconciler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"

	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/telemetry"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

const (
	annRunnerTemplate = "agent-platform.ai/runner-template"
	annRunnerRolledAt = "agent-platform.ai/runner-rolled-at"
	annRunnerAwaiting = "agent-platform.ai/runner-awaiting"
	annRunnerStalled  = "agent-platform.ai/runner-roll-stalled"
	annRunnerBusy     = "agent-platform.ai/runner-busy-since"
	// UNIT_BOUNDARY_DESCRIPTION: since when the owner's runner has said it cannot reach the node's image cache, recorded on the Deployment so the wait is judged across passes and a controller restart does not start it over.
	annRunnerCacheDown = "agent-platform.ai/runner-cache-down-since"

	// UNIT_BOUNDARY_DESCRIPTION: the reasons of the Events the roll writes on a runner, so a reader of `kubectl get events` follows a held roll and the three ways out of it without reading the controller's log.
	reasonRollHeldForIdle           = "RunnerRollHeldForIdle"
	reasonRollHeldForCache          = "RunnerRollHeldForCache"
	reasonRollIdleWaitOver          = "RunnerRollIdleWaitOver"
	reasonRollImageCacheUnreachable = "RunnerImageCacheUnreachable"
	reasonRollStalled               = "RunnerRollStalled"
	reasonRollStallGivenUp          = "RunnerRollStallGivenUp"

	defaultRunnerSettleTimeout = 10 * time.Minute
	defaultRunnerIdleWait      = 24 * time.Hour
	// UNIT_BOUNDARY_DESCRIPTION: how long a roll whose new pod never becomes ready may hold its place. A pod that does not start is a broken release, and the roll halts the fleet so the release goes no further — but a refusal that names an object of one owner's own must not freeze every other owner for good. Past this the place is released and the runner keeps its stalled mark, so the next runner may roll and the release breaks owners one at a time.
	defaultRunnerStalledTimeout = 30 * time.Minute

	// UNIT_BOUNDARY_DESCRIPTION: how long a runner must report the unreachable cache before its roll skips the idle wait. A cache service restarted, or a socket rebound under it, refuses a connect for seconds; skipping the wait on that one answer would end the turns of a healthy, busy runner for a fault that repairs itself. A minute covers a restart of the node's service several times over, and the whole idle wait is a day, so a cache that is truly gone waits a minute and no more.
	defaultRunnerCacheDownGrace = time.Minute

	// UNIT_BOUNDARY_DESCRIPTION: how long the list of runners mid-roll is reused. The rollout sweep offers every runner its turn, and each turn asks which others are mid-roll; listing every runner Deployment on every turn is quadratic in owners. A roll this controller starts is added to the kept list at once, so the width still holds; what can be late is only a roll settling, by this much.
	runnerRollViewTTL = 10 * time.Second
)

type runnerRollView struct {
	at      time.Time
	rolling []string
	total   int
}

func runnerTemplateHash(spec appsv1.DeploymentSpec) (string, error) {
	raw, err := json.Marshal(spec)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8]), nil
}

func runnerRolloutLimits(spec config.VMRunnerSpec) (int, time.Duration) {
	limit, timeout := spec.Rollout.MaxConcurrent, spec.Rollout.SettleTimeout.AsDuration()
	if limit <= 0 {
		limit = 1
	}
	if timeout <= 0 {
		timeout = defaultRunnerSettleTimeout
	}
	return limit, timeout
}

// UNIT_BOUNDARY_DESCRIPTION: how long a roll may hold its place with its new pod never ready before the place is released. An unset or negative value is the default, so a chart that never names it still bounds a stalled roll.
func runnerStalledTimeout(spec config.VMRunnerSpec) time.Duration {
	if timeout := spec.Rollout.StalledTimeout.AsDuration(); timeout > 0 {
		return timeout
	}
	return defaultRunnerStalledTimeout
}

// UNIT_BOUNDARY_DESCRIPTION: the roll's width: `rollout.maxConcurrent` runners mid-roll at once, or `rollout.maxConcurrentPercent` of the runners the install has, rounded up, which is the share an install of many owners needs to roll in a bounded time. `total` is the runners there are, which a caller holding the runner list already knows; zero of them is one, so a width never reads as nothing.
func runnerRollWidth(spec config.VMRunnerSpec, total int) int {
	if pct := spec.Rollout.MaxConcurrentPercent; pct > 0 {
		return max(1, (total*pct+99)/100)
	}
	limit, _ := runnerRolloutLimits(spec)
	return limit
}

// UNIT_BOUNDARY_DESCRIPTION: a runner's machines are its processes, so every change to its pod reboots every machine the owner has. Applied as it is rendered, one runner image bump or one controller release that renders the pod differently would reboot every vm machine in the install at the same moment. So a runner is created at once, and left alone while what it would be rendered as is what it was, but a changed pod waits for a free place in the roll: at most the roll's width (`rollout.maxConcurrent`, or `rollout.maxConcurrentPercent` of the install's runners) are mid-roll at once, and a runner stays mid-roll until its new pod is ready and every machine that was ready before the roll is ready again. The rendered spec is hashed onto the Deployment, because the stored spec carries the API server's defaults and never equals the rendered one. A new runner image alone is not a changed pod (runnerRollSpec): the pod's loader takes it in place, and the pod rolls only for a release its loader can never take.
// UNIT_BOUNDARY_DESCRIPTION: a reconcile reads the Deployment from the cache first. A cache that is behind sends a create for a Deployment that exists or an update from an old resourceVersion, and the API server refuses both, so the roll is then decided again from a live read. The rollout sweep, the one caller that never creates, reads live: it first runs before the caches sync, and a runner it cannot see is skipped until the next sweep.
// UNIT_BOUNDARY_DESCRIPTION: it answers whether it wrote the pod of a runner that was scaled to zero, which is no roll: there was nothing to reboot, so the rendered pod is written at once, and the caller has nothing left to hand off.
func (r *AgentReconciler) rollRunnerDeployment(ctx context.Context, owner string, dep *appsv1.Deployment, create bool, up *runnerDemand) (woke bool, err error) {
	woke, err = r.rollRunnerDeploymentFrom(ctx, owner, dep, create, create, up)
	if r.runnerDeploys != nil && (k8serrors.IsConflict(err) || k8serrors.IsAlreadyExists(err)) {
		woke, err = r.rollRunnerDeploymentFrom(ctx, owner, dep, create, false, up)
	}
	return woke, err
}

func (r *AgentReconciler) rollRunnerDeploymentFrom(ctx context.Context, owner string, dep *appsv1.Deployment, create, fromCache bool, up *runnerDemand) (bool, error) {
	hash, err := runnerTemplateHash(runnerRollSpec(dep.Spec))
	if err != nil {
		return false, err
	}
	cli := r.client.AppsV1().Deployments(dep.Namespace)
	existing, err := r.runnerDeployment(ctx, dep.Name, fromCache)
	if k8serrors.IsNotFound(err) {
		if !create {
			return false, nil
		}
		dep.Annotations = map[string]string{annRunnerTemplate: hash}
		_, err = cli.Create(ctx, dep, metav1.CreateOptions{})
		return false, err
	}
	if err != nil {
		return false, err
	}
	if existing.DeletionTimestamp != nil {
		return false, errRunnerTerminating
	}
	if runnerScaledDown(existing) {
		if up == nil {
			return false, r.repairRunnerDeploymentMeta(ctx, owner, existing, dep)
		}
		return true, r.startRunnerFromZero(ctx, owner, dep, existing, hash, *up)
	}
	if stored := existing.Annotations[annRunnerTemplate]; stored != "" && stored != hash && slices.Contains(legacyRunnerTemplateHashes(dep.Spec, existing.Spec), stored) {
		existing.Annotations[annRunnerTemplate] = hash
		updated, err := cli.Update(ctx, existing, metav1.UpdateOptions{})
		if err != nil {
			return false, err
		}
		if r.runnerDeploys != nil {
			r.runnerDeploys.Mutation(updated)
		}
		existing = updated
	}
	existing = r.settleRunnerRoll(ctx, owner, existing)
	unchanged := existing.Annotations[annRunnerTemplate] == hash
	forRelease, reboots := unchanged, false
	if unchanged {
		forRelease, reboots = r.runnerNeedsPodForRelease(ctx, owner, existing)
	}
	if unchanged && !forRelease {
		return false, r.repairRunnerDeploymentMeta(ctx, owner, existing, dep)
	}

	const waiting = "vm runner: the pod changed, waiting for other runners to finish rolling"
	r.runnerRollMu.Lock()
	_, free, err := r.runnerRollPlace(ctx, owner, dep.Name, waiting, true)
	r.runnerRollMu.Unlock()
	if err != nil || !free {
		if !free {
			r.forgetRunnerCacheOutage(ctx, existing)
		}
		return false, err
	}
	ready, unreadable := r.readyMachines(ctx, owner)
	interrupted, waits, over := r.runnerRollWaitsForIdle(ctx, owner, existing, reboots, ready, unreadable && !forRelease)
	if waits {
		// UNIT_BOUNDARY_DESCRIPTION: a missing label or owner reference waits with the roll, since the roll's own write is what puts them back: a pass that waits restores nothing, and the runner keeps what it has until the roll starts. KNOWN CEILING: the owner reference of a Deployment written by a controller older than this is therefore restored only once that Deployment's roll lands, so an uninstall that removes the runner's service account while the roll waits leaves the runner behind for that window.
		return false, nil
	}
	r.runnerRollMu.Lock()
	defer r.runnerRollMu.Unlock()
	rolling, free, err := r.runnerRollPlace(ctx, owner, dep.Name, waiting, true)
	if err != nil || !free {
		return false, err
	}
	dep.Annotations = map[string]string{}
	for k, v := range existing.Annotations {
		dep.Annotations[k] = v
	}
	delete(dep.Annotations, annRunnerAwaiting)
	delete(dep.Annotations, annRunnerStalled)
	delete(dep.Annotations, annRunnerBusy)
	delete(dep.Annotations, annRunnerCacheDown)
	for _, ann := range []string{annRunnerRelease, annRunnerReleaseNamedAt, annRunnerHandoffAt, annRunnerHandoffAwaiting, annRunnerHandoffStalled} {
		delete(dep.Annotations, ann)
	}
	dep.Annotations[annRunnerTemplate] = hash
	dep.Annotations[annRunnerRolledAt] = time.Now().UTC().Format(time.RFC3339)
	if len(ready) > 0 {
		dep.Annotations[annRunnerAwaiting] = strings.Join(ready, ",")
	}
	dep.ResourceVersion, dep.Status = existing.ResourceVersion, existing.Status
	updated, err := cli.Update(ctx, dep, metav1.UpdateOptions{})
	if err != nil {
		return false, err
	}
	r.forgetRunnerHandoffUnstaged(dep.Name)
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	if !slices.Contains(rolling, dep.Name) {
		r.runnerRoll.rolling = append(rolling, dep.Name)
		sort.Strings(r.runnerRoll.rolling)
	}
	if err := r.client.CoreV1().ConfigMaps(dep.Namespace).Delete(ctx, dep.Name+legacyRunnerReleaseSuffix, metav1.DeleteOptions{}); err != nil && !k8serrors.IsNotFound(err) {
		slog.Warn("vm runner: removing the release ConfigMap the rolled pod no longer mounts", "owner", owner, "error", err)
	}
	slog.Info("vm runner: rolling the pod", "owner", owner, "template", hash, "machines", dep.Annotations[annRunnerAwaiting])
	if over.reason != "" {
		r.runnerEvent(ctx, updated, corev1.EventTypeWarning, over.reason, over.message)
	}
	if reboots && len(interrupted) > 0 {
		slog.Warn("vm runner: the roll ended the turns of the owner's busy agents, as the release reboots the machines booted before it", "owner", owner, "release", r.config.VM.Runner.Image, "busy", interrupted)
	}
	return false, nil
}

// UNIT_BOUNDARY_DESCRIPTION: a runner that was scaled to zero has no pod to reboot, so the next start writes the pod the controller renders now, at once and outside the roll's width: the machines it will boot are not running, so no turn is ended and no owner waits for a place. The annotations of a roll, a hand-off or a scale-down describe a pod that no longer exists and are dropped; the rest of the Deployment's own state stays. The node it last ran on is preferred and the pod is sized for the demand, so the wake neither pulls the image cache again nor waits for a resize. Writing the rendered image also means the new pod boots the configured release, which is why no hand-off follows it.
func (r *AgentReconciler) startRunnerFromZero(ctx context.Context, owner string, rendered, existing *appsv1.Deployment, hash string, up runnerDemand) error {
	retired, err := r.runnerPods(ctx, owner, false)
	if err != nil {
		return fmt.Errorf("listing the pods a scaled-down runner may still have: %w", err)
	}
	// UNIT_BOUNDARY_DESCRIPTION: a conflict retries the roll with the rendered Deployment, which it hashes again, so the size and node written here go on a copy.
	dep := rendered.DeepCopy()
	dep.Annotations = map[string]string{}
	for k, v := range existing.Annotations {
		dep.Annotations[k] = v
	}
	for _, ann := range []string{annRunnerAwaiting, annRunnerStalled, annRunnerBusy, annRunnerCacheDown, annRunnerRelease, annRunnerReleaseNamedAt, annRunnerHandoffAt, annRunnerHandoffAwaiting, annRunnerHandoffStalled, annRunnerRolledAt, annRunnerScaledDownAt} {
		delete(dep.Annotations, ann)
	}
	dep.Annotations[annRunnerTemplate] = hash
	dep.Spec.Replicas = new(int32(1))
	dep.ResourceVersion, dep.Status = existing.ResourceVersion, existing.Status
	if dep.Spec.Template.Annotations == nil {
		dep.Spec.Template.Annotations = map[string]string{}
	}
	dep.Spec.Template.Annotations[annRunnerStartedAt] = time.Now().UTC().Format(time.RFC3339Nano)
	r.presizeRunnerTemplate(dep, up)
	preferRunnerNode(dep, existing.Annotations[annRunnerLastNode])
	updated, err := r.client.AppsV1().Deployments(dep.Namespace).Update(ctx, dep, metav1.UpdateOptions{})
	if err != nil {
		return err
	}
	r.forgetRunnerHandoffUnstaged(dep.Name)
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	r.resetRunnerRollView()
	r.fenceRetiredRunnerPods(owner, updated.UID, retired)
	slog.Info("vm runner: scaling the owner's runner up from zero", "owner", owner, "node", existing.Annotations[annRunnerLastNode], "machines", up.memoryMiB)
	return nil
}

// UNIT_BOUNDARY_DESCRIPTION: the pod is what the hash covers, so a runner whose pod is unchanged is not rolled — but its own labels and owner references can still drift, from a hand edit or from the runner ServiceAccount being recreated with a new UID, and a Deployment owned by nothing outlives the release. Those are put back with a metadata-only update, which does not change the pod and so restarts no machine. An owner reference the controller could not resolve this pass is not written, rather than stripping the one the runner has.
// UNIT_BOUNDARY_DESCRIPTION: the hashes a runner was written before this controller left its memory and CPU out of the roll (runnerRollSpec), one for each vintage that shipped: the first covered the memory limit and request it was rendered with — the install's, even for an owner whose UserBudget already set `memory` — and the CPU limit and request; the second, which is what a runner out there carries now, dropped the memory and kept both CPU fields. Both are the pod this controller renders in all but what the resize sets in place, so each is rebuilt from the runner's own template: the CPU fields always, the memory fields for the first vintage, since the second never hashed them. A runner whose stored hash matches either takes the new hash in a metadata-only update rather than rolling every machine of every owner once.
func legacyRunnerTemplateHashes(desired, existing appsv1.DeploymentSpec) []string {
	var out []string
	for _, memory := range []bool{true, false} {
		legacy := runnerRollSpec(desired)
		for i := range legacy.Template.Spec.Containers {
			c := &legacy.Template.Spec.Containers[i]
			old := slices.IndexFunc(existing.Template.Spec.Containers, func(o corev1.Container) bool { return o.Name == c.Name })
			if old < 0 {
				continue
			}
			res := existing.Template.Spec.Containers[old].Resources
			if c.Resources.Limits == nil {
				c.Resources.Limits = corev1.ResourceList{}
			}
			if c.Resources.Requests == nil {
				c.Resources.Requests = corev1.ResourceList{}
			}
			names := []corev1.ResourceName{corev1.ResourceCPU}
			if memory {
				names = append(names, corev1.ResourceMemory)
			}
			for _, name := range names {
				if q, ok := res.Limits[name]; ok {
					c.Resources.Limits[name] = q
				}
				if q, ok := res.Requests[name]; ok {
					c.Resources.Requests[name] = q
				}
			}
		}
		hash, err := runnerTemplateHash(legacy)
		if err != nil {
			continue
		}
		out = append(out, hash)
	}
	return out
}

// UNIT_BOUNDARY_DESCRIPTION: the revision history limit is not part of the pod, so a runner written before the controller rendered one takes it in a spec write that restarts nothing; the Deployment controller then deletes the old ReplicaSets beyond it, all of them at zero replicas. A runner that keeps no ReplicaSet keeps its wake fence: the pods it retires are listed by the owner's label, not read back from an old ReplicaSet. A render with no limit is left alone, since the API server defaults a missing one to ten and there would be nothing to compare against.
func adoptRevisionHistoryLimit(dep *appsv1.Deployment, limit *int32) bool {
	if limit == nil || (dep.Spec.RevisionHistoryLimit != nil && *dep.Spec.RevisionHistoryLimit == *limit) {
		return false
	}
	dep.Spec.RevisionHistoryLimit = limit
	return true
}

func (r *AgentReconciler) repairRunnerDeploymentMeta(ctx context.Context, owner string, existing, desired *appsv1.Deployment) error {
	_, waited := existing.Annotations[annRunnerBusy]
	_, cacheDown := existing.Annotations[annRunnerCacheDown]
	delete(existing.Annotations, annRunnerBusy)
	delete(existing.Annotations, annRunnerCacheDown)
	changed := repairRunnerMeta(&existing.ObjectMeta, desired.Labels, desired.OwnerReferences)
	changed = adoptRevisionHistoryLimit(existing, desired.Spec.RevisionHistoryLimit) || changed
	if !changed && !waited && !cacheDown {
		return nil
	}
	if _, err := r.client.AppsV1().Deployments(existing.Namespace).Update(ctx, existing, metav1.UpdateOptions{}); err != nil {
		return err
	}
	slog.Info("vm runner: repaired the runner's own fields", "owner", owner)
	return nil
}

func repairRunnerMeta(meta *metav1.ObjectMeta, labels map[string]string, refs []metav1.OwnerReference) bool {
	changed := false
	for k, v := range labels {
		if meta.Labels[k] != v {
			if meta.Labels == nil {
				meta.Labels = map[string]string{}
			}
			meta.Labels[k] = v
			changed = true
		}
	}
	if len(refs) > 0 && !slices.EqualFunc(meta.OwnerReferences, refs, func(a, b metav1.OwnerReference) bool { return a.UID == b.UID && a.Name == b.Name && a.Kind == b.Kind }) {
		meta.OwnerReferences = refs
		changed = true
	}
	return changed
}

// UNIT_BOUNDARY_DESCRIPTION: a roll reboots every machine of the owner, and an agent in the middle of a turn loses that turn. So a changed runner whose owner has a busy agent — one whose `/api/status` does not say `idle`, the idle checker's own probe — does not take its place in the roll: it holds no place, so other owners roll meanwhile, and the next pass or sweep offers it again. The agents are probed at once, so an owner with many machines waits one probe timeout rather than one per machine. `rollout.idleWait` bounds the wait from the first pass that found it busy, recorded on the Deployment so a controller restart does not start the wait over; past it, the runner rolls with the agent busy, since an owner who is never idle must still get the release. An agent that does not answer counts as idle. A runner whose machines cannot all be read waits the same way, bounded by the same `rollout.idleWait`: an inventory it could not read is not a runner with no machine. A roll that exists for a release whose machines must reboot onto it waits for nothing: that release's fix reaches a machine only by rebooting it, so waiting out a busy agent is what leaves the fix off it. It returns the machines in a turn, and the roll reports them once it wrote the Deployment, so the report names a roll that happened rather than one another runner took the place ahead of. A roll for a changed pod shape keeps the wait, since nothing of that release rides on it.
// UNIT_BOUNDARY_DESCRIPTION: a runner that cannot reach the node's image cache service boots only the trees its own machines already hold, so every image its owner has not booted yet is refused, and the image update job holds every move it makes. Waiting for a turn to end protects that turn and, once the cache is truly gone, costs the owner every image move for as long as the idle wait — so such a runner rolls without waiting. Only that case, asked of the runner itself: a runner that answers nothing at all may still have a working cache and is waited for as before. And only once the refusal has lasted `defaultRunnerCacheDownGrace`: one refused connect is also what a cache service restarted or a socket rebound under a healthy runner looks like, and rolling on it would end the turns the wait exists to protect. The first pass that sees the refusal records when it saw it on the Deployment; the pass that finds it older than the grace rolls, or keeps waiting while the write that would clear it does not land.
// UNIT_BOUNDARY_DESCRIPTION: a hold is recorded and reported once per transition rather than once per pass, and only after the write that records it landed: a pass whose annotation write conflicts reads the runner as it was, would report the same transition again, and the read-your-writes cache keeps that from happening at all. Its age is observed as a metric while it lasts. A pass that is about to roll writes nothing first: every stamp it would clear is cleared by the roll's own write, which carries the resource version this pass read, so an expired grace is never spent on a write the roll then loses to a conflict.
func (r *AgentReconciler) runnerRollWaitsForIdle(ctx context.Context, owner string, existing *appsv1.Deployment, reboots bool, ready []string, unreadable bool) (busy []string, waits bool, over rollWaitOver) {
	busy = r.busyAgents(ctx, ready)
	if reboots || len(busy) == 0 && !unreadable {
		telemetry.RunnerRollEnded(owner)
		return busy, false, rollWaitOver{}
	}
	if refused := r.runnerImageCacheRefused(ctx, owner); refused != "" {
		since, down := runnerHoldSince(existing, annRunnerCacheDown)
		now := time.Now()
		if !down {
			if updated := r.annotateRunner(ctx, existing, annRunnerCacheDown, now.UTC().Format(time.RFC3339)); updated != nil {
				slog.Info("vm runner: the runner cannot reach the node's image cache, holding its roll a moment in case the cache comes back", "owner", owner, "imageCache", refused)
				r.runnerEvent(ctx, updated, corev1.EventTypeNormal, reasonRollHeldForCache, fmt.Sprintf("holding this runner's changed pod back for %s: it cannot reach the node's image cache, so it boots only images its machines already hold, and its roll skips the idle wait if no service answers by then. %s", defaultRunnerCacheDownGrace, refused))
			}
			telemetry.RunnerRollHeld(owner, now)
			return busy, true, rollWaitOver{}
		}
		held := time.Since(since)
		if held < defaultRunnerCacheDownGrace {
			telemetry.RunnerRollHeld(owner, since)
			return busy, true, rollWaitOver{}
		}
		slog.Warn("vm runner: the runner has not reached the node's image cache for longer than the grace, rolling it without waiting for its owner's agents to go idle", "owner", owner, "since", since, "imageCache", refused)
		mount := ""
		if source := runnerImageCacheSource(existing); source != "" {
			mount = " It mounts the node's " + source + " as its image cache."
		}
		telemetry.RunnerRollEnded(owner)
		return busy, false, rollWaitOver{reason: reasonRollImageCacheUnreachable, message: fmt.Sprintf("rolling this runner without waiting for its owner's agents to go idle: it has not reached the node's image cache for %s, so it boots only images its machines already hold.%s %s", held.Truncate(time.Minute), mount, refused)}
	}
	wait := r.config.VM.Runner.Rollout.IdleWait.AsDuration()
	if wait <= 0 {
		wait = defaultRunnerIdleWait
	}
	since, held := runnerHoldSince(existing, annRunnerBusy)
	if held {
		if age := time.Since(since); age >= wait {
			slog.Warn("vm runner: the roll waited out the idle wait, rolling anyway", "owner", owner, "busy", busy, "unreadable", unreadable, "since", since, "idleWait", wait)
			telemetry.RunnerRollEnded(owner)
			message := fmt.Sprintf("rolling this runner past the idle wait: %s stayed busy for %s, the whole %s, and its machines reboot when it rolls", strings.Join(busy, ", "), age.Truncate(time.Minute), wait)
			if len(busy) == 0 {
				message = fmt.Sprintf("rolling this runner past the idle wait: its machines could not all be read for %s, the whole %s, and they reboot when it rolls", age.Truncate(time.Minute), wait)
			}
			return busy, false, rollWaitOver{reason: reasonRollIdleWaitOver, message: message}
		}
	}
	existing = r.runnerHoldEnds(ctx, existing, annRunnerCacheDown)
	if held {
		telemetry.RunnerRollHeld(owner, since)
		return busy, true, rollWaitOver{}
	}
	now := time.Now()
	if updated := r.annotateRunner(ctx, existing, annRunnerBusy, now.UTC().Format(time.RFC3339)); updated != nil {
		slog.Info("vm runner: the pod changed, holding its roll back", "owner", owner, "busy", busy, "unreadable", unreadable, "idleWait", wait)
		message := fmt.Sprintf("holding this runner's changed pod back until %s goes idle, at most %s; its machines reboot when it rolls", strings.Join(busy, ", "), wait)
		if len(busy) == 0 {
			message = fmt.Sprintf("holding this runner's changed pod back until all its machines can be read, at most %s; its machines reboot when it rolls", wait)
		}
		r.runnerEvent(ctx, updated, corev1.EventTypeNormal, reasonRollHeldForIdle, message)
	}
	telemetry.RunnerRollHeld(owner, now)
	return busy, true, rollWaitOver{}
}

// UNIT_BOUNDARY_DESCRIPTION: what a roll that passed its wait says on the runner once it wrote the Deployment, so a roll another runner's place kept from starting this pass does not announce a roll that did not happen.
type rollWaitOver struct {
	reason, message string
}

// UNIT_BOUNDARY_DESCRIPTION: forgets an outage this pass could not ask the runner about. The grace counts only the time a pass watched the refusal, since a cache that recovers while every place in the roll is taken is never seen to recover, and a stamp from before that recovery would let the next outage pass the minute at once.
func (r *AgentReconciler) forgetRunnerCacheOutage(ctx context.Context, existing *appsv1.Deployment) {
	if _, down := runnerHoldSince(existing, annRunnerCacheDown); down {
		r.annotateRunner(ctx, existing, annRunnerCacheDown, "")
	}
}

// UNIT_BOUNDARY_DESCRIPTION: which of the machines ready before a roll have an agent in a turn, probed at once so an owner with many machines waits one probe timeout rather than one per machine. An agent that does not answer counts as idle.
func (r *AgentReconciler) busyAgents(ctx context.Context, ready []string) []string {
	probed := make([]bool, len(ready))
	var wg sync.WaitGroup
	for i, id := range ready {
		wg.Go(func() { probed[i] = r.busyProbe(ctx, id) })
	}
	wg.Wait()
	var busy []string
	for i, id := range ready {
		if probed[i] {
			busy = append(busy, id)
		}
	}
	return busy
}

// UNIT_BOUNDARY_DESCRIPTION: when the hold a runner's annotation names started, and whether it names one at all: a missing or unreadable stamp is no hold, since the pass that writes the next one reports it.
func runnerHoldSince(dep *appsv1.Deployment, key string) (time.Time, bool) {
	since, err := time.Parse(time.RFC3339, dep.Annotations[key])
	return since, err == nil
}

// UNIT_BOUNDARY_DESCRIPTION: clears a hold stamp the runner no longer justifies, and answers with the Deployment as it now stands rather than as the pass read it, so a later write of another stamp carries this clearing rather than undoing it. A stamp left behind when the write fails is one pass worse than a lost transition, and the next pass writes it again.
func (r *AgentReconciler) runnerHoldEnds(ctx context.Context, dep *appsv1.Deployment, key string) *appsv1.Deployment {
	if _, held := runnerHoldSince(dep, key); !held {
		return dep
	}
	if updated := r.annotateRunner(ctx, dep, key, ""); updated != nil {
		return updated
	}
	return dep
}

// UNIT_BOUNDARY_DESCRIPTION: writes one annotation on the runner Deployment and answers with the object as written, or nil when the write did not land. The read-your-writes cache takes the write, so the next pass reads what this one wrote rather than the informer's copy from before it, and a transition is reported once; a failed write reports nothing and leaves the same transition to the next pass. The caller writes from the object it got back rather than from the one it read: a second stamp written from the older copy would put back the first one.
func (r *AgentReconciler) annotateRunner(ctx context.Context, existing *appsv1.Deployment, key, value string) *appsv1.Deployment {
	dep := existing.DeepCopy()
	if dep.Annotations == nil {
		dep.Annotations = map[string]string{}
	}
	if value == "" {
		delete(dep.Annotations, key)
	} else {
		dep.Annotations[key] = value
	}
	updated, err := r.client.AppsV1().Deployments(dep.Namespace).Update(ctx, dep, metav1.UpdateOptions{})
	if err != nil {
		slog.Warn("vm runner: recording the runner's roll state", "runner", dep.Name, "annotation", key, "error", err)
		return nil
	}
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	return updated
}

// UNIT_BOUNDARY_DESCRIPTION: whether the owner's runner says right now that it cannot reach the node's image cache service, and what it says about the socket. A runner that cannot be asked at all is not this case: it may have a working cache, and its absence is its own fault that the roll's settle timeout handles.
func (r *AgentReconciler) runnerImageCacheRefused(ctx context.Context, owner string) string {
	client, err := r.runnerFor(ctx, owner)
	if err != nil {
		return ""
	}
	cache, err := client.ImageCache(ctx)
	if err != nil {
		slog.Warn("vm runner: asking a runner about its image cache", "owner", owner, "error", err)
		return ""
	}
	return cache.Error
}

// UNIT_BOUNDARY_DESCRIPTION: the node directory this owner's runner mounts as its image cache, read from its Deployment rather than from what the controller would render now, so a runner left behind by a move names the directory it actually holds. A runner the install runs outside the cluster has no Deployment, and then nothing is named.
func (r *AgentReconciler) runnerImageCacheSourceOf(ctx context.Context, owner string) string {
	dep, err := r.runnerDeployment(ctx, r.runnerName(owner), true)
	if err != nil {
		return ""
	}
	return runnerImageCacheSource(dep)
}

// UNIT_BOUNDARY_DESCRIPTION: the node directory the runner in this Deployment mounts as its image cache.
func runnerImageCacheSource(dep *appsv1.Deployment) string {
	for _, volume := range dep.Spec.Template.Spec.Volumes {
		if volume.Name == "image-cache" && volume.HostPath != nil {
			return volume.HostPath.Path
		}
	}
	return ""
}

// UNIT_BOUNDARY_DESCRIPTION: the machines of an owner's runner that are ready right now, which are the ones a roll reboots and waits for, and whether any of them could not be read: a runner that cannot be dialled or listed, a machine whose status read failed, and a machine the runner answers as unknown, which is one whose state it cannot read. Each leaves machines the roll cannot see, and an empty list of them is not a runner with no machine.
func (r *AgentReconciler) readyMachines(ctx context.Context, owner string) (ready []string, unreadable bool) {
	client, err := r.runnerFor(ctx, owner)
	if err != nil {
		slog.Warn("vm runner: cannot reach the owner's runner to list the machines to wait for after the roll", "owner", owner, "error", err)
		return nil, true
	}
	ids, err := client.List(ctx)
	if err != nil {
		slog.Warn("vm runner: cannot list the machines to wait for after the roll", "owner", owner, "error", err)
		return nil, true
	}
	for _, id := range ids {
		st, err := client.Status(ctx, id)
		if err != nil {
			slog.Warn("vm runner: cannot read a machine to wait for after the roll", "owner", owner, "machine", id, "error", err)
			unreadable = true
			continue
		}
		if st.State == vmrunner.StateUnknown {
			slog.Warn("vm runner: the runner cannot read a machine's state, so the roll cannot tell whether it is busy", "owner", owner, "machine", id)
			unreadable = true
			continue
		}
		if st.Ready {
			ready = append(ready, id)
		}
	}
	sort.Strings(ready)
	return ready, unreadable
}

// UNIT_BOUNDARY_DESCRIPTION: the runners still mid-roll or mid-hand-off, read from the Deployments' annotations alone. Every owner's roll decision reads this under one lock, so it calls no runner: a hung runner would hold that lock for a call timeout and stall every owner's agent starts. Whether a runner's machines came back, or its runner took a new release, is asked on that owner's own turn (settleRunnerRoll, settleRunnerHandoff), which clears the annotations. A roll that has settled by its annotations alone — its new pod is ready and it had no machines to wait for — has them removed here, so the next pass reads it as settled. A roll whose new pod became ready but whose machines did not all come back within `rollout.settleTimeout` stops holding its place: a machine that never comes back, for a cause the owner's turn cannot read off its Agent, must not stall every other owner's upgrade. A machine whose Agent stopped during the roll is dropped from the wait on the owner's turn instead (agentLeftTheRoll), without waiting for the timeout. A roll whose new pod never became ready keeps its place instead — a pod that does not start is a broken runner release, and letting the next owner roll would break them too — and is marked stalled, reported at error level and counted, once — unless the pod never started for a fault of its owner alone (runnerPodStuckOnItsOwner), which is skipped, or its place has been held past `rollout.stalledTimeout` beside a ready peer on its pod shape (runnerRollGivenUp), which releases it and keeps the stalled mark until its pod is ready.
func (r *AgentReconciler) runnersMidRoll(ctx context.Context) (rolling []string, total int, err error) {
	if !r.runnerRoll.at.IsZero() && time.Since(r.runnerRoll.at) < r.rollViewTTL {
		return r.runnerRoll.rolling, r.runnerRoll.total, nil
	}
	cli := r.client.AppsV1().Deployments(r.config.Namespace)
	list, err := cli.List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + vmRunnerComponent})
	if err != nil {
		return nil, 0, err
	}
	_, timeout := runnerRolloutLimits(r.config.VM.Runner)
	for i := range list.Items {
		dep := &list.Items[i]
		if r.runnerHandoffHolds(dep) {
			rolling = append(rolling, dep.Name)
		}
		if dep.Annotations[annRunnerRolledAt] == "" {
			continue
		}
		settled, stalled := r.runnerRollSettled(ctx, dep, timeout)
		if !settled {
			if stalled {
				if dep.Annotations[annRunnerStalled] == "" {
					r.markRunnerRollStalled(ctx, dep, timeout)
				} else if r.runnerRollGivenUp(ctx, dep) {
					if r.giveUpRunnerRoll(ctx, dep) != nil {
						continue
					}
				}
			}
			if !slices.Contains(rolling, dep.Name) {
				rolling = append(rolling, dep.Name)
			}
			continue
		}
		// UNIT_BOUNDARY_DESCRIPTION: the clear removes the three annotations that record a roll and touches nothing else of the runner, as one merge patch of three removed keys. It needs no resourceVersion from the list it read, since those three keys are written only where a roll starts — which every turn does under runnerRollMu, this one included — and where one settles, which removes the same keys; so it cannot undo another turn's write. A whole-object write of the object read here could: the fake the tests run against checks no resource version, so there a write puts back whatever another turn wrote after that read, and a hand-off place so put back holds a slot no turn is settling, which leaves the next owner's turn without a place in the width. A real API server refuses such a write as a conflict instead, and clears nothing.
		patch := []byte(fmt.Sprintf(`{"metadata":{"annotations":{%q:null,%q:null,%q:null}}}`, annRunnerRolledAt, annRunnerAwaiting, annRunnerStalled))
		if updated, err := cli.Patch(ctx, dep.Name, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
			slog.Warn("vm runner: clearing a settled roll", "runner", dep.Name, "error", err)
		} else if r.runnerDeploys != nil {
			r.runnerDeploys.Mutation(updated)
		}
	}
	sort.Strings(rolling)
	r.runnerRoll = runnerRollView{at: time.Now(), rolling: rolling, total: len(list.Items)}
	return rolling, len(list.Items), nil
}

// UNIT_BOUNDARY_DESCRIPTION: drops the stalled mark of a roll that gave up its place once its pod is ready, so the mark lasts exactly as long as this runner's release has not gone further. A pod that is still not ready keeps it.
func (r *AgentReconciler) clearRunnerStallMark(ctx context.Context, dep *appsv1.Deployment) *appsv1.Deployment {
	cleared := dep.DeepCopy()
	delete(cleared.Annotations, annRunnerStalled)
	updated, err := r.client.AppsV1().Deployments(dep.Namespace).Update(ctx, cleared, metav1.UpdateOptions{})
	if err != nil {
		slog.Warn("vm runner: clearing the mark of a roll whose pod is ready", "runner", dep.Name, "error", err)
		return dep
	}
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	return updated
}

// UNIT_BOUNDARY_DESCRIPTION: an Event on the runner's Deployment, so a roll held back, or let through, is legible in `kubectl get events` and across the fleet without reading the controller's log and without one line per reconcile. Its name carries the nanosecond, as the controller's other Events do, so two transitions write two Events. An Event that cannot be written is logged and never fails the roll.
func (r *AgentReconciler) runnerEvent(ctx context.Context, dep *appsv1.Deployment, eventType, reason, message string) {
	now := metav1.Now()
	event := &corev1.Event{
		ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("%s.%x", dep.Name, now.UnixNano()), Namespace: dep.Namespace},
		InvolvedObject: corev1.ObjectReference{
			APIVersion: "apps/v1",
			Kind:       "Deployment",
			Name:       dep.Name,
			Namespace:  dep.Namespace,
			UID:        dep.UID,
		},
		Reason:         reason,
		Message:        message,
		Type:           eventType,
		Source:         corev1.EventSource{Component: "platform-controller"},
		FirstTimestamp: now,
		LastTimestamp:  now,
		Count:          1,
	}
	if _, err := r.client.CoreV1().Events(dep.Namespace).Create(ctx, event, metav1.CreateOptions{}); err != nil {
		slog.Warn("vm runner: writing an event on the runner failed", "runner", dep.Name, "reason", reason, "error", err)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: records the stall on the runner Deployment and reports it once, after the write that records it landed: a write the API server refuses leaves no mark, so the next pass reports the same transition again, and a mark the pass reads back from the informer's older copy does too. The write's own response is what the mark and the read-your-writes cache carry, so the give-up that follows writes from the resource version this one landed at. A failed write answers nil and reports nothing.
func (r *AgentReconciler) markRunnerRollStalled(ctx context.Context, dep *appsv1.Deployment, timeout time.Duration) *appsv1.Deployment {
	owner := dep.Labels[envoyOwnerLabel]
	stalled := dep.DeepCopy()
	stalled.Annotations[annRunnerStalled] = time.Now().UTC().Format(time.RFC3339)
	updated, err := r.client.AppsV1().Deployments(dep.Namespace).Update(ctx, stalled, metav1.UpdateOptions{})
	if err != nil {
		slog.Warn("vm runner: marking a stalled roll", "runner", dep.Name, "error", err)
		return nil
	}
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	slog.Error("vm runner: the rolled pod is not ready after the settle timeout; the roll is halted until it is ready or the runner pod changes again",
		"owner", owner, "runner", dep.Name, "rolledAt", updated.Annotations[annRunnerRolledAt], "timeout", timeout)
	telemetry.RunnerRollStalled(ctx)
	r.runnerEvent(ctx, updated, corev1.EventTypeWarning, reasonRollStalled, fmt.Sprintf("this runner's new pod is not ready %s after the roll started: the roll is halted here, so the release goes no further until the pod becomes ready or the pod changes again, and its place is given up %s after the roll started if it does not and another runner is ready on this pod", timeout, runnerStalledTimeout(r.config.VM.Runner)))
	return updated
}

// UNIT_BOUNDARY_DESCRIPTION: whether a roll whose new pod never became ready has held its place past `rollout.stalledTimeout` while another owner's runner is ready on the same pod shape. The stalled mark has to be there already: it is what keeps saying, after the place is gone, that this runner's release went no further. Without a ready peer no runner has ever started on the new pod, which is what a broken release looks like, so the place is kept for good and the fleet stays halted: giving it up would take every owner's runner down in turn.
func (r *AgentReconciler) runnerRollGivenUp(ctx context.Context, dep *appsv1.Deployment) bool {
	rolledAt, err := time.Parse(time.RFC3339, dep.Annotations[annRunnerRolledAt])
	return err == nil && dep.Annotations[annRunnerStalled] != "" && time.Since(rolledAt) > runnerStalledTimeout(r.config.VM.Runner) && r.runnerTemplateRunsElsewhere(ctx, dep)
}

// UNIT_BOUNDARY_DESCRIPTION: gives up a stalled roll's place in the width, so the next runner may roll, and keeps the stalled mark and a Warning Event on the Deployment as the signal that this runner's release went no further. Only a runner beside a ready peer on its pod shape gets here, so one owner's stall does not freeze every owner's upgrade, while a broken release, which no runner starts on, still halts the fleet. The mark stays until the runner's pod is ready, which is where it is cleared. It answers nil when the write did not land: the runner still holds its annotations, so its place has to stay taken until a later pass releases it, and only the write that frees the place reports the transition.
func (r *AgentReconciler) giveUpRunnerRoll(ctx context.Context, dep *appsv1.Deployment) *appsv1.Deployment {
	given := dep.DeepCopy()
	delete(given.Annotations, annRunnerRolledAt)
	delete(given.Annotations, annRunnerAwaiting)
	updated, err := r.client.AppsV1().Deployments(dep.Namespace).Update(ctx, given, metav1.UpdateOptions{})
	if err != nil {
		slog.Warn("vm runner: giving up the place of a roll whose pod never became ready", "runner", dep.Name, "error", err)
		return nil
	}
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	rolledAt, _ := time.Parse(time.RFC3339, dep.Annotations[annRunnerRolledAt])
	held := time.Since(rolledAt)
	slog.Warn("vm runner: the rolled pod is still not ready past the stalled timeout, giving up its place in the roll so the next runner may roll", "owner", dep.Labels[envoyOwnerLabel], "runner", dep.Name, "rolledAt", dep.Annotations[annRunnerRolledAt], "stalledAt", dep.Annotations[annRunnerStalled], "held", held)
	r.runnerEvent(ctx, updated, corev1.EventTypeWarning, reasonRollStallGivenUp, fmt.Sprintf("this runner's new pod has not become ready in %s, so the roll gives up its place and other runners may roll: this runner still targets the pod that did not start, its Deployment keeps the stalled mark until a pod is ready, and it runs no machine until then", held.Truncate(time.Minute)))
	return updated
}

func (r *AgentReconciler) runnerRollSettled(ctx context.Context, dep *appsv1.Deployment, timeout time.Duration) (settled, stalled bool) {
	owner := dep.Labels[envoyOwnerLabel]
	rolledAt, err := time.Parse(time.RFC3339, dep.Annotations[annRunnerRolledAt])
	if err != nil {
		return true, false
	}
	podReady := runnerPodRolledOut(dep)
	if time.Since(rolledAt) > timeout {
		if !podReady {
			if r.runnerPodStuckOnItsOwner(ctx, dep) {
				slog.Error("vm runner: the rolled pod never started for a reason of its own owner, skipping it so the next runner may roll", "owner", owner, "runner", dep.Name, "timeout", timeout)
				telemetry.RunnerRollSkipped(ctx)
				return true, false
			}
			return false, true
		}
		slog.Warn("vm runner: the roll's machines did not all come back in time, the next runner may roll", "owner", owner, "timeout", timeout)
		return true, false
	}
	return podReady && dep.Annotations[annRunnerAwaiting] == "", false
}

// UNIT_BOUNDARY_DESCRIPTION: settles the owner's own roll once its new pod is ready and every machine that was ready before the roll is ready again, or its Agent no longer asks it to run (agentLeftTheRoll), and gives the wait up at `rollout.settleTimeout` whatever the pod is doing. It runs on the owner's turn, under the owner's lock and outside the roll lock, so the runner it calls holds up only this owner. The timeout is checked here and not only where a place in the roll is asked for: a runner already on its configured pod asks for no place, so a wait it never finishes would otherwise outlive the timeout that bounds it — and that wait is what pins its machines awake. A pod that never became ready keeps its place, since its release goes no further, and is marked stalled; the mark is also what stops the pin, so a broken release cannot hold the owner's machines up for good. A roll of a runner with no ready machines waits on nothing, so its own turn ends it as soon as the new pod is ready: the mark that records the roll keeps the idle checker from scaling that runner to zero, and the last such runner of an upgrade has no other owner's roll left to clear it.
func (r *AgentReconciler) settleRunnerRoll(ctx context.Context, owner string, dep *appsv1.Deployment) *appsv1.Deployment {
	awaiting := dep.Annotations[annRunnerAwaiting]
	rolledAt, err := time.Parse(time.RFC3339, dep.Annotations[annRunnerRolledAt])
	if err != nil {
		if dep.Annotations[annRunnerStalled] != "" && runnerPodRolledOut(dep) {
			return r.clearRunnerStallMark(ctx, dep)
		}
		return dep
	}
	// UNIT_BOUNDARY_DESCRIPTION: the pod's own state is read before the machines, since a roll whose pod never started has no machine to ask about and still has a place to give up. A roll of a runner with no ready machines writes no awaiting list, so a check behind that list would never bound the last such runner of an upgrade, whose owner is the only one that would ever settle it.
	_, timeout := runnerRolloutLimits(r.config.VM.Runner)
	timedOut := time.Since(rolledAt) > timeout
	if !runnerPodRolledOut(dep) {
		if !timedOut {
			return dep
		}
		if r.runnerPodStuckOnItsOwner(ctx, dep) {
			slog.Error("vm runner: the rolled pod never started for a reason of its own owner, skipping it so the next runner may roll", "owner", owner, "runner", dep.Name, "timeout", timeout)
			telemetry.RunnerRollSkipped(ctx)
			r.releaseRunnerRoll(ctx, dep, "skipped, its pod never started for a reason of its own owner")
			return dep
		}
		if dep.Annotations[annRunnerStalled] == "" {
			if marked := r.markRunnerRollStalled(ctx, dep, timeout); marked != nil {
				return marked
			}
			return dep
		}
		if r.runnerRollGivenUp(ctx, dep) {
			if given := r.giveUpRunnerRoll(ctx, dep); given != nil {
				return given
			}
		}
		return dep
	}
	if awaiting == "" {
		if updated := r.releaseRunnerRoll(ctx, dep, ""); updated != nil {
			return updated
		}
		return dep
	}
	if dep.Annotations[annRunnerStalled] != "" {
		dep = r.clearRunnerStallMark(ctx, dep)
	}
	if timedOut {
		slog.Warn("vm runner: the roll's machines did not all come back in time, the next runner may roll", "owner", owner, "awaiting", awaiting, "timeout", timeout)
		r.releaseRunnerRoll(ctx, dep, "gave up at the settle timeout, its machines did not all come back")
		return dep
	}
	client, err := r.runnerFor(ctx, owner)
	if err != nil {
		return dep
	}
	for _, id := range strings.Split(awaiting, ",") {
		if st, err := client.Status(ctx, id); err == nil && st.Ready {
			continue
		}
		if r.agentLeftTheRoll(ctx, id) {
			continue
		}
		return dep
	}
	if updated := r.releaseRunnerRoll(ctx, dep, ""); updated != nil {
		return updated
	}
	return dep
}

// UNIT_BOUNDARY_DESCRIPTION: whether a machine the roll waits on will not come back because its Agent no longer asks it to: the Agent is gone, a stop was asked of it, or its hibernation is published and nothing has woken it since. It is read off the Agent and never off the runner: right after the pod rolls, the new runner has booted no machine yet, so every machine reads stopped or absent there, and a roll that counted that as settled would end before any machine came back. A hand-off can read the runner instead, since its machines keep running in place. A hibernated Agent that has been woken again asks to run, so its machine is waited for like any other. An Agent that cannot be read is waited for, and the settle timeout bounds that wait.
func (r *AgentReconciler) agentLeftTheRoll(ctx context.Context, id string) bool {
	agent, err := r.backend.Get(ctx, id)
	if k8serrors.IsNotFound(err) {
		return true
	}
	if err != nil {
		return false
	}
	annotations := agent.GetAnnotations()
	if annotations[annStopRequested] != "" {
		return true
	}
	idleTimeout := effectiveIdleTimeout(hibernationOverride(agent), r.config.AgentBase)
	return hibernationPublished(agent) && !shouldRun(annotations, idleTimeout, time.Now().UTC())
}

// UNIT_BOUNDARY_DESCRIPTION: clears the three annotations that record a roll, in the one write that ends the wait, so the pin a roll holds on its machines lasts exactly as long as the wait. Nothing else clears them on this path: the kept view is dropped beside it, since a runner that stops being mid-roll frees its place.
func (r *AgentReconciler) releaseRunnerRoll(ctx context.Context, dep *appsv1.Deployment, why string) *appsv1.Deployment {
	settled := dep.DeepCopy()
	delete(settled.Annotations, annRunnerRolledAt)
	delete(settled.Annotations, annRunnerAwaiting)
	delete(settled.Annotations, annRunnerStalled)
	updated, err := r.client.AppsV1().Deployments(dep.Namespace).Update(ctx, settled, metav1.UpdateOptions{})
	if err != nil {
		slog.Warn("vm runner: clearing a settled roll", "runner", dep.Name, "why", why, "error", err)
		return nil
	}
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	r.resetRunnerRollView()
	return updated
}

// UNIT_BOUNDARY_DESCRIPTION: a runner can hold its place by two records at once, a pod roll and a hand-off, and one settling says nothing of the other. So a settle drops the kept view, and the next decision reads both records again.
func (r *AgentReconciler) resetRunnerRollView() {
	r.runnerRollMu.Lock()
	defer r.runnerRollMu.Unlock()
	r.runnerRoll = runnerRollView{}
}

// UNIT_BOUNDARY_DESCRIPTION: whether the roll has a place for this runner: fewer than the roll's width (`rollout.maxConcurrent`, or `rollout.maxConcurrentPercent` of the install's runners) of the others are mid-roll or mid-hand-off. A runner already mid-roll or mid-hand-off holds one of those places, and a new roll or hand-off of it replaces a target that failed without taking another, so both ask in place (`inPlace`): a fleet that shrinks under a stalled roll still takes a corrective one — where counting its peers alone would let the shrunken width block every runner that is stuck. The caller holds runnerRollMu. A runner that finds one asks its own runner which machines are ready with the lock released, then asks again with it held before it takes the place, so no runner call is made under the lock.
func (r *AgentReconciler) runnerRollPlace(ctx context.Context, owner, name, waiting string, inPlace bool) (rolling []string, free bool, err error) {
	rolling, total, err := r.runnersMidRoll(ctx)
	if err != nil {
		return nil, false, err
	}
	limit := runnerRollWidth(r.config.VM.Runner, total)
	others := slices.DeleteFunc(slices.Clone(rolling), func(n string) bool { return n == name })
	if !(inPlace && slices.Contains(rolling, name)) && len(others) >= limit {
		// UNIT_BOUNDARY_DESCRIPTION: a runner waiting for a place finds none on every turn until one frees, which across a fleet rolling one runner at a time is hundreds of lines a minute, so a wait is logged once, when it starts, and again only after the runner has had a place or waits for the other kind of change.
		if r.runnerRollWaitLogged[name] != waiting {
			slog.Info(waiting, "owner", owner, "rolling", others, "width", limit)
			if r.runnerRollWaitLogged == nil {
				r.runnerRollWaitLogged = map[string]string{}
			}
			r.runnerRollWaitLogged[name] = waiting
		}
		return rolling, false, nil
	}
	delete(r.runnerRollWaitLogged, name)
	return rolling, true, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether a rolled pod that is not ready failed for its owner alone rather than for the release. Only states a release cannot plausibly cause count: a pod still creating its containers, none ever started, whose volume the attach controller refuses as Multi-Attach (the claim is still held on another node), or an old pod that never finishes terminating because its node is gone or not ready — and no pod at all where admission refused the create and another owner's runner already runs this very template. A pod the scheduler cannot place halts the roll, because a release that adds a node selector or raises a request makes every runner unschedulable; so do a started container that is not ready, an image that does not pull, no pod at all without that pair, and a failed read.
func (r *AgentReconciler) runnerPodStuckOnItsOwner(ctx context.Context, dep *appsv1.Deployment) bool {
	owner := dep.Labels[envoyOwnerLabel]
	pods, err := r.runnerPods(ctx, owner, true)
	if err != nil {
		slog.Warn("vm runner: listing the rolled pod to tell an owner's fault from a broken release", "owner", owner, "error", err)
		return false
	}
	if len(pods) == 0 {
		return r.runnerPodRefusedForItsOwner(ctx, dep)
	}
	for _, pod := range pods {
		if pod.DeletionTimestamp != nil {
			if !r.nodeLost(ctx, pod.Spec.NodeName) {
				return false
			}
			continue
		}
		for _, c := range slices.Concat(pod.Status.InitContainerStatuses, pod.Status.ContainerStatuses) {
			if c.RestartCount > 0 || c.State.Waiting == nil || (c.State.Waiting.Reason != "ContainerCreating" && c.State.Waiting.Reason != "PodInitializing") {
				return false
			}
		}
		if pod.Spec.NodeName == "" || !r.multiAttachRefused(ctx, &pod) {
			return false
		}
	}
	return true
}

// UNIT_BOUNDARY_DESCRIPTION: whether a rolled runner with no pod at all was refused for its owner alone. Admission refusing the create leaves no Pod object and one record, the ReplicaSet condition `ReplicaFailure` of `FailedCreate`; a failed read is not a refusal, so it halts the roll. The condition is read from the ReplicaSet that runs the pod template the Deployment holds now, ignoring the `pod-template-hash` label its controller generates, since an older revision's failure describes a pod shape this roll no longer asks for. That refusal says nothing of the release only when another owner's runner already runs this very pod and is ready: every runner shares one namespace, one ServiceAccount and one security policy, so a refusal a release causes reaches all of them, and a peer that runs the shape proves it is admissible. A peer is not proof of the contrary when the refusal is about this owner's own objects; but then only this owner is stuck, and the stalled bound releases its place.
func (r *AgentReconciler) runnerPodRefusedForItsOwner(ctx context.Context, dep *appsv1.Deployment) bool {
	sets, err := r.client.AppsV1().ReplicaSets(dep.Namespace).List(ctx, metav1.ListOptions{LabelSelector: metav1.FormatLabelSelector(dep.Spec.Selector)})
	if err != nil {
		slog.Warn("vm runner: listing the ReplicaSets of a rolled runner to tell an owner's fault from a broken release", "runner", dep.Name, "error", err)
		return false
	}
	refused := slices.ContainsFunc(sets.Items, func(rs appsv1.ReplicaSet) bool {
		return metav1.IsControlledBy(&rs, dep) &&
			sameRunnerTemplate(rs.Spec.Template, dep.Spec.Template) &&
			slices.ContainsFunc(rs.Status.Conditions, func(c appsv1.ReplicaSetCondition) bool {
				return c.Type == appsv1.ReplicaSetReplicaFailure && c.Status == corev1.ConditionTrue && c.Reason == "FailedCreate"
			})
	})
	return refused && r.runnerTemplateRunsElsewhere(ctx, dep)
}

// UNIT_BOUNDARY_DESCRIPTION: whether a ReplicaSet runs the pod template it is given, ignoring the one label the Deployment controller writes into every ReplicaSet's template and never into the Deployment's own: `pod-template-hash`, which it appends to tell a new revision's pods from an old one's. Comparing that label would say no ReplicaSet of a Deployment ever runs its template. Kubernetes' own `FindNewReplicaSet` compares templates the same way, by deleting that label from both copies.
func sameRunnerTemplate(rs, dep corev1.PodTemplateSpec) bool {
	strip := func(t corev1.PodTemplateSpec) corev1.PodTemplateSpec {
		t = *t.DeepCopy()
		delete(t.Labels, appsv1.DefaultDeploymentUniqueLabelKey)
		return t
	}
	return equality.Semantic.DeepEqual(strip(rs), strip(dep))
}

// UNIT_BOUNDARY_DESCRIPTION: whether another owner's runner already runs this Deployment's pod shape and is ready, which is what tells a refusal that names one owner from one the release causes for every runner: the runners share a namespace, a ServiceAccount and a security policy, so a refusal of the pod shape refuses them all, and one ready peer on that shape proves it is admitted. A pod refused for its owner's own objects leaves its peers standing, so a ready peer is what says the refusal names one owner. A runner scaled to zero reports zero replicas as its settled state, which says a pod was ready once rather than that one serves this shape now, so the peer must have a ready replica of its current revision.
func (r *AgentReconciler) runnerTemplateRunsElsewhere(ctx context.Context, dep *appsv1.Deployment) bool {
	want, err := runnerShapeHash(dep, dep.Name)
	if err != nil {
		return false
	}
	list, err := r.client.AppsV1().Deployments(dep.Namespace).List(ctx, metav1.ListOptions{LabelSelector: "app.kubernetes.io/component=" + vmRunnerComponent})
	if err != nil {
		slog.Warn("vm runner: listing the other runners to tell an owner's refusal from a broken release", "runner", dep.Name, "error", err)
		return false
	}
	return slices.ContainsFunc(list.Items, func(peer appsv1.Deployment) bool {
		if peer.Name == dep.Name || !runnerPodRolledOut(&peer) || peer.Status.UpdatedReplicas < 1 || peer.Status.ReadyReplicas < 1 {
			return false
		}
		shape, err := runnerShapeHash(&peer, peer.Name)
		return err == nil && shape == want
	})
}

// UNIT_BOUNDARY_DESCRIPTION: the hash of a pod template with the owner's name and the runner's own name replaced by placeholders, which is the part of a runner's shape every owner shares: one install's runners differ in the owner label and in the claim, Secret and volume names built from the runner's name, and in nothing else. Every field admission reads is kept — the image and its pull policy, the resource limits and requests, the priority class, the security context, the capability list — since a peer on an image or a limit that is not the candidate's says nothing about whether the candidate is admitted. So the whole stored template is hashed, not the rollout's equivalence form, which drops the image, the resources and the priority class. The one field left out is the marker a wake from zero writes, which no release sets and the rendered pod never carries. The replacement is textual on the marshalled spec rather than field by field, since those names appear in it many ways.
func runnerShapeHash(dep *appsv1.Deployment, name string) (string, error) {
	template := *dep.Spec.Template.DeepCopy()
	delete(template.Annotations, annRunnerStartedAt)
	raw, err := json.Marshal(template)
	if err != nil {
		return "", err
	}
	shape := strings.ReplaceAll(string(raw), name, "<runner>")
	sum := sha256.Sum256([]byte(strings.ReplaceAll(shape, dep.Labels[envoyOwnerLabel], "<owner>")))
	return hex.EncodeToString(sum[:8]), nil
}

// UNIT_BOUNDARY_DESCRIPTION: a roll of an owner's runner that never finishes because its pod is stuck terminating: its node has gone, or stopped reporting ready, which no roll outgrows — unlike a pod still shutting down on a healthy node.
func (r *AgentReconciler) nodeLost(ctx context.Context, name string) bool {
	if name == "" {
		return false
	}
	node, known := r.node(ctx, name)
	if !known {
		return false
	}
	return node == nil || !slices.ContainsFunc(node.Status.Conditions, func(c corev1.NodeCondition) bool {
		return c.Type == corev1.NodeReady && c.Status == corev1.ConditionTrue
	})
}

// UNIT_BOUNDARY_DESCRIPTION: whether a runner pod is on a node the cluster has lost, which no wait outgrows: the node has stopped reporting ready, and either its pod has begun terminating there — the eviction that leaves the claim on a node that cannot finish it — or its Ready has been off for longer than the grace, past which the kubelet gives up on the pod. A node that only blips is not lost, and neither is one that reports ready: it comes back with the pod, and a pod terminating on it is a pod on its way out on a node that can still finish the job. A node the cluster no longer lists is not lost either, since it collects that node's pods within a minute. known is false when the node cannot be read at all, and then nothing is reported lost on a guess.
func (r *AgentReconciler) nodeLostFor(ctx context.Context, pod *corev1.Pod) (lost, known bool) {
	if pod.Spec.NodeName == "" {
		return false, true
	}
	node, known := r.node(ctx, pod.Spec.NodeName)
	if !known || node == nil {
		return false, known
	}
	for _, c := range node.Status.Conditions {
		if c.Type != corev1.NodeReady {
			continue
		}
		if c.Status == corev1.ConditionTrue {
			return false, true
		}
		return pod.DeletionTimestamp != nil || time.Since(c.LastTransitionTime.Time) > runnerNodeLostGrace, true
	}
	return false, true
}

// UNIT_BOUNDARY_DESCRIPTION: the node by name, nil when the cluster no longer lists it, and known false when it cannot be read — a watch that has not synced, or a read that failed — which tells no node's state apart from another's.
func (r *AgentReconciler) node(ctx context.Context, name string) (*corev1.Node, bool) {
	if r.nodeCache != nil {
		if r.nodeCacheSynced != nil && !r.nodeCacheSynced() {
			return nil, false
		}
		node, err := r.nodeCache.Get(name)
		if err != nil {
			slog.Warn("vm runner: reading a node of the cluster", "node", name, "error", err)
			return nil, false
		}
		return node, true
	}
	node, err := r.client.CoreV1().Nodes().Get(ctx, name, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return nil, true
	}
	if err != nil {
		slog.Warn("vm runner: reading a node of the cluster", "node", name, "error", err)
		return nil, false
	}
	return node, true
}

func (r *AgentReconciler) multiAttachRefused(ctx context.Context, pod *corev1.Pod) bool {
	events, err := r.client.CoreV1().Events(pod.Namespace).List(ctx, metav1.ListOptions{FieldSelector: "involvedObject.name=" + pod.Name})
	if err != nil {
		slog.Warn("vm runner: reading the events of a runner pod stuck creating", "pod", pod.Name, "error", err)
		return false
	}
	return slices.ContainsFunc(events.Items, func(e corev1.Event) bool {
		return e.InvolvedObject.UID == pod.UID && e.Reason == "FailedAttachVolume" && strings.Contains(e.Message, "Multi-Attach")
	})
}

func runnerPodRolledOut(dep *appsv1.Deployment) bool {
	want := int32(1)
	if dep.Spec.Replicas != nil {
		want = *dep.Spec.Replicas
	}
	st := dep.Status
	return st.ObservedGeneration >= dep.Generation && st.Replicas == want && st.UpdatedReplicas == want && st.ReadyReplicas == want
}

// UNIT_BOUNDARY_DESCRIPTION: a changed runner pod is applied when one of that owner's agents reconciles, and a hibernated owner's agents may not reconcile for days. The sweep offers every runner its turn, so a roll reaches the whole install even where nothing else would ask. Each turn holds the owner's lock and only updates a runner that still exists, so it cannot race the orphan sweep into recreating a runner that sweep has just removed. As many turns run at once as the roll is wide — `rollout.maxConcurrent` runners, or `rollout.maxConcurrentPercent` of the install's — handed out in name order: a turn that names a release waits for it to settle, and a turn that finds no free place returns at once, so the width is what bounds the waiting and a pass over the install takes about owners / width hand-offs rather than one hand-off per owner.
func (r *AgentReconciler) ReconcileRunnerRollout(ctx context.Context) {
	r.rollOwnerGateways(ctx)
	if r.config.VM.Runner.HostAddress != "" {
		return
	}
	list, err := r.client.AppsV1().Deployments(r.config.Namespace).List(ctx, metav1.ListOptions{
		LabelSelector: "app.kubernetes.io/component=" + vmRunnerComponent,
	})
	if err != nil {
		slog.Warn("vm runner rollout: listing runners failed", "error", err)
		return
	}
	sort.Slice(list.Items, func(i, j int) bool { return list.Items[i].Name < list.Items[j].Name })
	r.pruneRunnerHandoffUnstaged(ctx, list.Items)
	refs := r.runnerOwnerRef(ctx)
	turns := make(chan string)
	var wg sync.WaitGroup
	for range runnerRollWidth(r.config.VM.Runner, len(list.Items)) {
		wg.Go(func() {
			for owner := range turns {
				lock := r.ownerLock(owner)
				lock.Lock()
				err := r.applyRunnerDeployment(ctx, owner, refs, false, nil)
				lock.Unlock()
				if err != nil && !errors.Is(err, errRunnerTerminating) {
					slog.Warn("vm runner rollout: applying a runner failed", "owner", owner, "error", err)
				}
				r.followIdleRunnerHandoff(ctx, owner)
			}
		})
	}
	for i := range list.Items {
		if owner := list.Items[i].Labels[envoyOwnerLabel]; owner != "" && list.Items[i].DeletionTimestamp == nil {
			turns <- owner
		}
	}
	close(turns)
	wg.Wait()
}
