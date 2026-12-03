package reconciler

import (
	"context"
	"log/slog"
	"slices"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

// UNIT_BOUNDARY_DESCRIPTION: an owner's runner is one pod holding every machine of that owner, and while all their agents sleep it holds none of them: its reserve and little else, on a node where another owner could run a machine. So it is scaled to zero once every machine it reported is stopped and no agent of the owner has been active for `idleScaleDown`, and the first start scales it back up. What holds the machines' disks — the claim, the credentials, the Service — stays, because none of it is a pod. The node the pod ran on is kept for the wake: a runner that comes back elsewhere boots every image again.
const (
	annRunnerLastNode     = "agent-platform.ai/vm-runner-last-node"
	annRunnerScaledDownAt = "agent-platform.ai/vm-runner-scaled-down-at"
	// UNIT_BOUNDARY_DESCRIPTION: stamped on the pod template at every scale-up from zero, so the scale-up is always a new ReplicaSet: a pod the scale-down had not yet removed is then replaced rather than kept, which is what the wake's fence waits for. The rendered pod never carries it, so the roll's hash never sees it.
	annRunnerStartedAt = "agent-platform.ai/vm-runner-started-at"
)

// UNIT_BOUNDARY_DESCRIPTION: a runner is scaled down when its Deployment asks for no pod at all. An unset count is Kubernetes' one, so a runner the controller never scaled down is not one.
func runnerScaledDown(dep *appsv1.Deployment) bool {
	return dep.Spec.Replicas != nil && *dep.Spec.Replicas == 0
}

// UNIT_BOUNDARY_DESCRIPTION: the node of the runner's live pod, which a scale-up prefers so that a wake does not have to pull every image on another node; empty when the runner has no pod that is running and not terminating. The pod comes from the cache: a scale-down is decided on a sweep or on the reconcile of the agent that just stopped, and neither is worth a live List.
func (r *AgentReconciler) runnerPodNode(ctx context.Context, owner string) string {
	pods, err := r.runnerPods(ctx, owner, true)
	if err != nil {
		return ""
	}
	for i := range pods {
		pod := &pods[i]
		if pod.DeletionTimestamp == nil && pod.Status.Phase == corev1.PodRunning && pod.Spec.NodeName != "" {
			return pod.Spec.NodeName
		}
	}
	return ""
}

// UNIT_BOUNDARY_DESCRIPTION: scaling down needs every one of these to hold, so each one that does not ends the check where it stands: the threshold is on, this is a runner pod, that pod is not already going, no roll and no hand-off is in flight, every agent of the owner is asleep, and the runner itself says every machine it holds has stopped. It answers the time left until the owner is idle long enough, which the reconcile of the agent that just stopped asks to be requeued for, so the scale-down that follows the last stop does not wait for a sweep; zero means it scaled the runner down or that nothing applies. The caller holds the owner's lock, which is what keeps an agent from starting while the pod it would start on is being taken away. The Deployment is read from the cache, since every hibernated agent's reconcile asks this: a cache that is behind makes the update conflict, and the next pass decides again.
func (r *AgentReconciler) scaleDownIdleRunner(ctx context.Context, owner string, runner *vmrunner.Client) time.Duration {
	threshold := r.config.VM.Runner.IdleScaleDown.AsDuration()
	if threshold <= 0 || r.config.VM.Runner.HostAddress != "" {
		return 0
	}
	name := r.runnerName(owner)
	dep, err := r.runnerDeployment(ctx, name, true)
	if err != nil || dep.DeletionTimestamp != nil || runnerScaledDown(dep) {
		return 0
	}
	// UNIT_BOUNDARY_DESCRIPTION: a stalled hand-off is a release the runner refused or failed on and fell back from; the next start writes the configured image, which would boot the pod on that release, so the runner keeps the pod it has until an operator moves the release on.
	if dep.Annotations[annRunnerRolledAt] != "" || dep.Annotations[annRunnerHandoffAt] != "" || dep.Annotations[annRunnerHandoffStalled] != "" {
		return 0
	}
	items, err := r.ownerAgents(ctx, owner)
	if err != nil || len(items) == 0 {
		return 0
	}
	var newest time.Time
	claimed := map[string]bool{}
	for _, obj := range items {
		agent, err := FromCacheObject[apiv1.Agent](obj)
		if err != nil {
			return 0
		}
		claimed[agent.Name] = true
		if r.specFromCustomResources() && !agent.Spec.IsVM() {
			continue
		}
		if running, err := r.peerShouldRun(ctx, agent.Name); err != nil {
			return 0
		} else if running {
			return 0
		}
		// UNIT_BOUNDARY_DESCRIPTION: a sleep the owner asks for resets the activity stamp to the epoch so the agent reads idle at once, so the activity stamp alone would date a just-used agent by its creation. The machine's own up and down stamps and the stop request each mark a moment the owner was there, and the newest of them all is when the owner left.
		activity := agent.CreationTimestamp.Time
		for _, key := range []string{annLastActivity, annMachineUp, annMachineDown, annStopRequested} {
			if at, err := time.Parse(time.RFC3339Nano, agent.Annotations[key]); err == nil && at.After(activity) {
				activity = at
			}
		}
		if activity.After(newest) {
			newest = activity
		}
	}
	if !newest.IsZero() {
		if left := time.Until(newest.Add(threshold)); left > 0 {
			return left
		}
	}
	usage, err := runner.Usage(ctx)
	if err != nil {
		return 0
	}
	// UNIT_BOUNDARY_DESCRIPTION: a machine no agent of the owner names is a deleted agent's disk the delete queue is still removing, or an orphan the sweep collects after its grace. Either needs the pod, and scaling it down would undo the start that delete asked for, so the runner stays up until the machine is gone.
	for _, machine := range usage.Machines {
		if !claimed[machine.ID] || machine.State != vmrunner.StateStopped && machine.State != vmrunner.StateAbsent {
			return 0
		}
	}
	if wait := r.trimRunnerClaim(ctx, owner, dep, newest); wait > 0 {
		return wait
	}
	updated := dep.DeepCopy()
	updated.Spec.Replicas = new(int32(0))
	if updated.Annotations == nil {
		updated.Annotations = map[string]string{}
	}
	if node := r.runnerPodNode(ctx, owner); node != "" {
		updated.Annotations[annRunnerLastNode] = node
	}
	updated.Annotations[annRunnerScaledDownAt] = time.Now().UTC().Format(time.RFC3339)
	updated, err = r.client.AppsV1().Deployments(updated.Namespace).Update(ctx, updated, metav1.UpdateOptions{})
	if err != nil {
		slog.Warn("vm runner: scaling the idle owner's runner to zero", "owner", owner, "error", err)
		return 0
	}
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	r.unwatchRunnerPressure(owner)
	// UNIT_BOUNDARY_DESCRIPTION: the old pod drains for up to its grace period and refuses every start meanwhile; a kept connection would reach it after a wake scaled the runner up, where a new dial skips a terminating pod.
	runner.HTTP.CloseIdleConnections()
	idleFor := threshold
	if !newest.IsZero() {
		idleFor = time.Since(newest)
	}
	slog.Info("vm runner: scaled the idle owner's runner to zero; its claim, credentials and Service stay", "owner", owner, "idleFor", idleFor.Round(time.Second))
	return 0
}

// UNIT_BOUNDARY_DESCRIPTION: the csi-addons job that trims one claim. On a claim a node has mounted, it runs fstrim there, which returns to the storage under the claim the blocks its filesystem has freed: the guests' discards punch holes in the machine disks, and ext4 under them frees those blocks but discards nothing without a trim. Where the storage also schedules this job, it trims only the claims mounted when it fires.
var reclaimSpaceJobGVR = schema.GroupVersionResource{Group: "csiaddons.openshift.io", Version: "v1alpha1", Resource: "reclaimspacejobs"}

const (
	// UNIT_BOUNDARY_DESCRIPTION: how often a scale-down that waits for its trim looks again. A trim of a claim whose machines are stopped takes seconds.
	runnerTrimPoll = 15 * time.Second
	// UNIT_BOUNDARY_DESCRIPTION: the longest a scale-down waits for its trim, csi-addons' own default retry deadline. A trim that has not finished by then does not keep the pod up.
	runnerTrimWait = 10 * time.Minute
)

// UNIT_BOUNDARY_DESCRIPTION: trims the owner's claim while its pod still mounts it, right before the scale-down, because a claim that is not mounted cannot be trimmed: the runner itself has no capability to trim, and a scheduled trim reaches only mounted claims. It answers how long to wait before the next look, or zero when the runner may scale down: the trim finished or failed, it outlasted runnerTrimWait, or the cluster has no csi-addons, where nothing trims and the scale-down goes on as before. The job is named after the runner and owned by its Deployment, so a deleted runner takes it along; a job created before the owner's last activity trimmed less than the owner has freed since, so it is replaced.
func (r *AgentReconciler) trimRunnerClaim(ctx context.Context, owner string, dep *appsv1.Deployment, idleSince time.Time) time.Duration {
	jobs := r.dynamic.Resource(reclaimSpaceJobGVR).Namespace(dep.Namespace)
	name := dep.Name + "-trim"
	job, err := jobs.Get(ctx, name, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		job = &unstructured.Unstructured{Object: map[string]any{
			"apiVersion": reclaimSpaceJobGVR.GroupVersion().String(),
			"kind":       "ReclaimSpaceJob",
			"metadata": map[string]any{
				"name":            name,
				"namespace":       dep.Namespace,
				"labels":          map[string]any{"app.kubernetes.io/component": vmRunnerComponent, envoyOwnerLabel: owner},
				"ownerReferences": []any{map[string]any{"apiVersion": "apps/v1", "kind": "Deployment", "name": dep.Name, "uid": string(dep.UID)}},
			},
			"spec": map[string]any{"target": map[string]any{"persistentVolumeClaim": r.runnerName(owner)}},
		}}
		if _, err := jobs.Create(ctx, job, metav1.CreateOptions{}); err != nil {
			if !k8serrors.IsNotFound(err) {
				slog.Warn("vm runner: trimming the idle owner's claim before scaling the runner to zero, it scales down untrimmed", "owner", owner, "error", err)
			}
			return 0
		}
		slog.Info("vm runner: trimming the idle owner's claim before scaling the runner to zero", "owner", owner)
		return runnerTrimPoll
	}
	if err != nil {
		slog.Warn("vm runner: reading the trim of the idle owner's claim, the runner scales down untrimmed", "owner", owner, "error", err)
		return 0
	}
	created := job.GetCreationTimestamp().Time
	result, _, _ := unstructured.NestedString(job.Object, "status", "result")
	if created.Before(idleSince) {
		// UNIT_BOUNDARY_DESCRIPTION: a stale job that cannot be removed, or whose removal has not ended within runnerTrimWait, must not keep the pod up, so the runner then scales down untrimmed.
		if deleting := job.GetDeletionTimestamp(); deleting != nil && time.Since(deleting.Time) > runnerTrimWait {
			return 0
		}
		if err := jobs.Delete(ctx, name, metav1.DeleteOptions{}); err != nil && !k8serrors.IsNotFound(err) {
			slog.Warn("vm runner: removing an old trim of the idle owner's claim, the runner scales down untrimmed", "owner", owner, "error", err)
			return 0
		}
		return runnerTrimPoll
	}
	if result == "" && time.Since(created) < runnerTrimWait {
		return runnerTrimPoll
	}
	message, _, _ := unstructured.NestedString(job.Object, "status", "message")
	slog.Info("vm runner: the trim of the idle owner's claim ended, scaling the runner to zero", "owner", owner, "result", result, "message", message, "took", time.Since(created).Round(time.Second))
	if err := jobs.Delete(ctx, name, metav1.DeleteOptions{}); err != nil && !k8serrors.IsNotFound(err) {
		slog.Warn("vm runner: removing the finished trim of the idle owner's claim", "owner", owner, "error", err)
	}
	return 0
}

// UNIT_BOUNDARY_DESCRIPTION: the pod a scaled-down runner's next start boots is rendered fresh, so it is given what the running pod would have been resized to: its memory request covers the machines that should run, and its CPU limit covers their vCPUs. Without it a wake starts at the install's request, and its first machine waits seconds for the in-place resize that gives it room. Both fields are outside the roll's hash (`runnerRollSpec`), so writing them here rolls nothing later.
func (r *AgentReconciler) presizeRunnerTemplate(dep *appsv1.Deployment, demand runnerDemand) {
	containers := dep.Spec.Template.Spec.Containers
	i := slices.IndexFunc(containers, func(c corev1.Container) bool { return c.Name == vmRunnerComponent })
	if i < 0 {
		return
	}
	res := &containers[i].Resources
	if limit, ok := res.Limits[corev1.ResourceMemory]; ok {
		// UNIT_BOUNDARY_DESCRIPTION: the floor is the install's request, which is what the pod would otherwise start at, and the limit where the install asks for none — the rule the running pod is resized by.
		floor := limit
		if cfg := r.config.VM.Runner.Resources; cfg != nil {
			if request, ok := cfg.Requests[corev1.ResourceMemory]; ok && request.Cmp(limit) < 0 {
				floor = request
			}
		}
		res.Requests[corev1.ResourceMemory] = runnerMemoryRequest(demand.memoryMiB, r.config.VM.Runner.ReserveMiB, res.Requests[corev1.ResourceMemory], floor, limit)
	}
	if limit, ok := res.Limits[corev1.ResourceCPU]; ok {
		res.Limits[corev1.ResourceCPU] = runnerCPULimit(demand.vCPUs, r.config.VM.Runner.MachineCPUs, res.Requests[corev1.ResourceCPU], &limit)
	}
}

// UNIT_BOUNDARY_DESCRIPTION: a scaled-down runner's next pod is placed on the node it last ran on where that node has room, since that node's image cache holds the trees its machines booted and another node pulls them again. Preferred and never required: a full node or a lost one must not strand the wake, and a wake that lands elsewhere still runs. Affinity is part of the pod the roll hashes, but the hash is taken from the rendered pod and never from the stored one, so the preference this writes does not roll the runner on the next pass.
func preferRunnerNode(dep *appsv1.Deployment, node string) {
	if node == "" {
		return
	}
	affinity := dep.Spec.Template.Spec.Affinity
	if affinity == nil {
		affinity = &corev1.Affinity{}
	} else {
		affinity = affinity.DeepCopy()
	}
	if affinity.NodeAffinity == nil {
		affinity.NodeAffinity = &corev1.NodeAffinity{}
	}
	affinity.NodeAffinity.PreferredDuringSchedulingIgnoredDuringExecution = append(affinity.NodeAffinity.PreferredDuringSchedulingIgnoredDuringExecution,
		corev1.PreferredSchedulingTerm{
			Weight: 100,
			Preference: corev1.NodeSelectorTerm{MatchFields: []corev1.NodeSelectorRequirement{{
				Key: "metadata.name", Operator: corev1.NodeSelectorOpIn, Values: []string{node},
			}}},
		})
	dep.Spec.Template.Spec.Affinity = affinity
}

// UNIT_BOUNDARY_DESCRIPTION: a pod sized for the waking machines asks the scheduler for that memory up front, where a pod at the install's request would have been placed and waited for its resize instead. When no node has that room, the pre-size is dropped back to the install's request, so the runner gets a node and the start waits for memory the way every start on a running pod does, and a pool lowered since is not held to the request it was sized from.
func (r *AgentReconciler) dropRunnerPresize(ctx context.Context, owner string) {
	dep, err := r.runnerDeployment(ctx, r.runnerName(owner), false)
	if err != nil || runnerScaledDown(dep) {
		return
	}
	shrunk := dep.DeepCopy()
	// UNIT_BOUNDARY_DESCRIPTION: the limit is the owner's pool as it reads now, or the install's where the owner sets none, not the one the pod was sized against: where the install sets no memory request the floor is that limit, so a pool lowered since the wake is what lets the pod fit.
	pool, err := r.vmPoolOf(ctx, owner)
	if err != nil {
		return
	}
	limit := pool.memory
	if limit == nil && r.config.VM.Runner.Resources != nil {
		if q, ok := r.config.VM.Runner.Resources.Limits[corev1.ResourceMemory]; ok {
			limit = &q
		}
	}
	if limit != nil {
		for i := range shrunk.Spec.Template.Spec.Containers {
			if c := &shrunk.Spec.Template.Spec.Containers[i]; c.Name == vmRunnerComponent && c.Resources.Limits != nil {
				c.Resources.Limits[corev1.ResourceMemory] = *limit
			}
		}
	}
	r.presizeRunnerTemplate(shrunk, runnerDemand{})
	if equality.Semantic.DeepEqual(shrunk.Spec.Template, dep.Spec.Template) {
		return
	}
	updated, err := r.client.AppsV1().Deployments(shrunk.Namespace).Update(ctx, shrunk, metav1.UpdateOptions{})
	if err != nil {
		slog.Warn("vm runner: dropping the pre-size of a runner pod no node has room for", "owner", owner, "error", err)
		return
	}
	if r.runnerDeploys != nil {
		r.runnerDeploys.Mutation(updated)
	}
	slog.Info("vm runner: no node has room for the pre-sized runner pod, it starts at the install's request instead", "owner", owner)
}

// UNIT_BOUNDARY_DESCRIPTION: the pods a runner still had when it was scaled up from zero, by identity, under the Deployment it was. The Deployment deletes such a pod only after the scale-up is written, and the runner inside takes work until it is signalled, so the Deployment's ready count can name it while it is about to stop; a template the wake left unchanged keeps it in the very ReplicaSet the Deployment counts as current. Identity is the one thing a replacement never shares.
type runnerWake struct {
	deployment types.UID
	retired    map[types.UID]bool
}

func (r *AgentReconciler) fenceRetiredRunnerPods(owner string, deployment types.UID, pods []corev1.Pod) {
	retired := map[types.UID]bool{}
	for i := range pods {
		if pods[i].Status.Phase != corev1.PodSucceeded && pods[i].Status.Phase != corev1.PodFailed {
			retired[pods[i].UID] = true
		}
	}
	if len(retired) == 0 {
		r.runnerWakes.Delete(owner)
		return
	}
	r.runnerWakes.Store(owner, runnerWake{deployment: deployment, retired: retired})
}

// UNIT_BOUNDARY_DESCRIPTION: whether a runner the controller scaled up from zero has a ready pod that is not one it had before, so no start is sent to a pod about to stop. A runner of another identity — deleted and created again since — owes nothing to the fence, and the fence goes once a new pod is ready.
func (r *AgentReconciler) runnerPastWake(ctx context.Context, owner string, dep *appsv1.Deployment) bool {
	held, ok := r.runnerWakes.Load(owner)
	if !ok {
		return true
	}
	wake := held.(runnerWake)
	if wake.deployment != dep.UID {
		r.runnerWakes.Delete(owner)
		return true
	}
	pods, err := r.runnerPods(ctx, owner, true)
	if err != nil {
		return false
	}
	for i := range pods {
		if pods[i].DeletionTimestamp == nil && !wake.retired[pods[i].UID] && isPodReady(pods[i]) {
			r.runnerWakes.Delete(owner)
			return true
		}
	}
	return false
}
