package reconciler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/util/retry"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
	"github.com/dam-agents/dam/packages/controller/pkg/telemetry"
	"github.com/dam-agents/dam/packages/controller/pkg/vmrunner"
)

const (
	idleSweepsPerTimeout = 6
	minIdleCheckInterval = 15 * time.Second
	maxIdleCheckInterval = 5 * time.Minute
	vmStartHold          = 15 * time.Minute
	// UNIT_BOUNDARY_DESCRIPTION: how many sweeps in a row an agent may leave the busy probe unanswered while its machine reads ready before the sweep says so out loud. KNOWN CEILING: a machine the runner's own prober reports ready that the controller's probe never reaches is never hibernated by this path, so it holds its CPU and memory until the machine stops reading ready, an operator stops it, or the path recovers. A guest that stops answering is not that case: the runner restarts it within about a minute, and a restarted machine does not read ready until it answers. So what this spares is the controller's own path to a healthy machine — the same Service the api-server's relay uses — and an outage there shows up as relays failing as well. The upgrade path is a durable "turn running" signal in the store, a pin the api-server's relay writes while a session reports a turn, which the sweep could read instead of asking the guest at all.
	silentProbeWarnAfter = 10
)

type IdleChecker struct {
	client                  kubernetes.Interface
	dynamic                 dynamic.Interface
	backend                 AgentBackend
	config                  *config.Config
	halt                    MachineHalt
	ownerLock               func(owner string) *sync.Mutex
	ownerLocks              map[string]*sync.Mutex
	ownerLocksMu            sync.Mutex
	shortestObservedTimeout atomic.Int64
	// UNIT_BOUNDARY_DESCRIPTION: the runtime's own idle flag and whether it answered at all, which the sweep has to tell apart: only an answer of idle proves an agent quiet, and an answer of busy proves it at work, while a probe that does not answer proves nothing and must never be the reason a machine goes down.
	idleProbe func(ctx context.Context, agentName string) (idle, answered bool)
	// UNIT_BOUNDARY_DESCRIPTION: the sweeps in a row an agent has left its busy probe unanswered, kept only to make a guest that stopped answering visible in the log: no count reaches a hibernation, and the map is rebuilt on every sweep, so an answer clears it.
	unanswered map[string]int
}

func (c *IdleChecker) WithMachineHalt(halt MachineHalt) *IdleChecker {
	c.halt = halt
	return c
}

// UNIT_BOUNDARY_DESCRIPTION: hibernation and a runner roll start are serialized on the owner's lock, which the rollout takes too, so a roll cannot begin between the sweep's read of what a roll waits on and its scale-down. Without it the sweep decides from a snapshot, a roll starts while the pod is being probed, and the machine it needs comes back down.
func (c *IdleChecker) WithOwnerLock(lock func(owner string) *sync.Mutex) *IdleChecker {
	c.ownerLock = lock
	return c
}

func (c *IdleChecker) lockOf(owner string) *sync.Mutex {
	if c.ownerLock != nil {
		return c.ownerLock(owner)
	}
	c.ownerLocksMu.Lock()
	defer c.ownerLocksMu.Unlock()
	if c.ownerLocks == nil {
		c.ownerLocks = map[string]*sync.Mutex{}
	}
	if c.ownerLocks[owner] == nil {
		c.ownerLocks[owner] = &sync.Mutex{}
	}
	return c.ownerLocks[owner]
}

// UNIT_BOUNDARY_DESCRIPTION: WithAgentBackend points the sweep at the same Agent store as the reconciler,
// UNIT_BOUNDARY_DESCRIPTION: so the decisions it makes from a row are safe under the same gate.
func (c *IdleChecker) WithAgentBackend(backend AgentBackend) *IdleChecker {
	c.backend = backend
	return c
}

func NewIdleChecker(client kubernetes.Interface, dyn dynamic.Interface, cfg *config.Config) *IdleChecker {
	c := &IdleChecker{client: client, dynamic: dyn, config: cfg,
		backend: crAgentBackend{dynamic: dyn, namespace: cfg.Namespace}}
	c.idleProbe = func(ctx context.Context, name string) (bool, bool) {
		return agentIdleStatus(ctx, c.config.Namespace, name)
	}
	return c
}

func (c *IdleChecker) RunLoop(ctx context.Context) {
	c.check(ctx)

	interval := c.checkInterval()
	slog.Info("idle checker started",
		"timeout", c.config.AgentBase.VMIdleTimeout.AsDuration(), "interval", interval)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.check(ctx)
			if next := c.checkInterval(); next != interval {
				interval = next
				ticker.Reset(interval)
				slog.Info("idle checker interval adjusted", "interval", interval)
			}
		}
	}
}

func (c *IdleChecker) shortestEffectiveTimeout() time.Duration {
	global := c.config.AgentBase.VMIdleTimeout.AsDuration()
	observed := time.Duration(c.shortestObservedTimeout.Load())
	if observed > 0 && (global <= 0 || observed < global) {
		return observed
	}
	return global
}

func (c *IdleChecker) checkInterval() time.Duration {
	timeout := c.shortestEffectiveTimeout()
	if timeout <= 0 {
		return maxIdleCheckInterval
	}
	return min(max(timeout/idleSweepsPerTimeout, minIdleCheckInterval), maxIdleCheckInterval)
}

// UNIT_BOUNDARY_DESCRIPTION: whether an Agent's definition asks for the vm backend at all. Only a custom resource can ask for another one, and the controller refuses such an Agent before it reconciles it, so a sweep leaves it out of the fleet it stops: it has no machine to put to sleep and no pair this release owns.
func isVMAgent(agent *unstructured.Unstructured) bool {
	backend, _, _ := unstructured.NestedString(agent.Object, "spec", "backend", "type")
	return backend == "vm"
}

func (c *IdleChecker) check(ctx context.Context) {
	ctx, finish := telemetry.StartPass(ctx, "idle check")
	var passErr error
	defer func() { finish(passErr) }()
	// UNIT_BOUNDARY_DESCRIPTION: the silences this pass saw, keyed by agent, which replace the last pass's: a pass that did not run forgets them, so the count is consecutive sweeps and nothing else.
	unanswered := map[string]int{}
	defer func() { c.unanswered = unanswered }()
	start := time.Now()
	// UNIT_BOUNDARY_DESCRIPTION: a store that cannot answer lately cannot say who went quiet. A sweep that hibernated from a stale fleet is exactly the decision this gate exists for, so the pass does nothing and the next one asks again.
	if err := c.backend.Healthy(); err != nil {
		slog.WarnContext(ctx, "idle checker: not sweeping, the Agent store is not answering", "error", err)
		passErr = err
		return
	}
	agents, err := c.backend.List(ctx, labels.Everything())
	if err != nil {
		slog.ErrorContext(ctx, "idle checker: listing agents", "error", err)
		passErr = err
		return
	}

	now := time.Now().UTC()
	atZero := c.agentsAtZero(ctx)
	hibernated := 0
	shortest := time.Duration(0)
	for i := range agents {
		agent := &agents[i]
		name := agent.GetName()
		if c.backend.SpecWritable() && !isVMAgent(agent) {
			continue
		}
		effective := effectiveIdleTimeout(hibernationOverride(agent), c.config.AgentBase)
		if effective > 0 && (shortest == 0 || effective < shortest) {
			shortest = effective
		}
		if shouldRun(agent.GetAnnotations(), effective, now) {
			continue
		}

		if atZero[name] && hibernationPublished(agent) {
			continue
		}

		if vmKeepsMachineUp(agent, effective, atZero[name], now) {
			continue
		}

		// UNIT_BOUNDARY_DESCRIPTION: only what the runtime and the runner answer can take a machine down. An answer of idle is the runtime proving the agent quiet and hibernates it; a probe that does not answer proves nothing and never permits hibernation, since a working guest that misses three seconds is exactly the turn this sweep must not end. A silence is then read against the runner's own report of the machine: a machine that is stopped or gone answers no probe, so it hibernates on that report, and one the runner still calls running holds its machine and is logged when the silence lasts.
		idle, answered := c.idleProbe(ctx, name)
		if answered && !idle {
			slog.Info("idle checker: skipping busy agent", "agent", name)
			continue
		}
		why := "the busy probe answered idle"
		if !answered {
			// UNIT_BOUNDARY_DESCRIPTION: a silence is read against the readiness the runner's own prober publishes, the same condition the sweep already holds, so this costs no call: a machine that reads ready is answering the runner, and the sweep's own path to it is what failed, so the agent keeps its machine; a machine that does not read ready is down, still coming up, or failed to start, and its silence is its state — it hibernates, as it did before.
			if machineReadsReady(agent) {
				n := unanswered[name] + 1
				unanswered[name] = n
				if n == 1 {
					slog.Info("idle checker: not hibernating, the busy probe did not answer while the machine reads ready", "agent", name)
				}
				// UNIT_BOUNDARY_DESCRIPTION: at the threshold and then at each doubling of it, so a machine spared for hours does not fill the log.
				if m := n / silentProbeWarnAfter; n%silentProbeWarnAfter == 0 && m&(m-1) == 0 {
					slog.Warn("idle checker: an agent has left its busy probe unanswered while its machine reads ready, and it stays up", "agent", name, "sweeps", n)
				}
				continue
			}
			why = "the busy probe did not answer and the machine does not read ready"
		}

		hibernated += c.hibernateIdle(ctx, agent, name, why, atZero[name], !answered)
	}
	c.shortestObservedTimeout.Store(int64(shortest))
	slog.Debug("idle checker sweep complete",
		"scanned", len(agents), "hibernated", hibernated, "duration", time.Since(start))
}

// UNIT_BOUNDARY_DESCRIPTION: hibernates one idle Agent, unless a runner roll started since the sweep read which machines are pinned, an activity signal now says the Agent runs, or a machine now holds it up. The owner's lock is the one a roll start takes, so holding it here makes the pin read and the halt one decision: a roll that begins while the pod is being probed is seen by the read inside the lock, and the machine it waits on is left up. The probe stays outside the lock, so the lock is never held for its three seconds.
func (c *IdleChecker) hibernateIdle(ctx context.Context, agent *unstructured.Unstructured, name, why string, atZero, silent bool) int {
	owner := agent.GetLabels()[envoyOwnerLabel]
	lock := c.lockOf(owner)
	lock.Lock()
	defer lock.Unlock()
	pinned, err := c.machinesAwaitingRoll(ctx, owner)
	if err != nil {
		slog.ErrorContext(ctx, "idle checker: reading the machines a runner roll awaits", "agent", name, "error", err)
		return 0
	}
	if pinned[name] {
		slog.Info("idle checker: skipping a machine a runner roll waits on", "agent", name)
		return 0
	}
	// UNIT_BOUNDARY_DESCRIPTION: the sweep decided from the fleet it read at the start of the pass, and a wake, a Session or a Schedule fire writes activity and pins without taking the owner's lock, so the Agent is read again here, inside the lock and beside the halt: one a newer activity stamp or a pin now holds awake, one whose UID shows the name was deleted and made again, and one a machine now holds up — a boot that turned ready, a parked Invocation target, or a machine that answers the runner for the probe the sweep could not reach — keeps its machine. The rules are the ones the sweep applied to its snapshot, so starting and stopping still never disagree.
	live, err := c.backend.Get(ctx, name)
	if err != nil {
		slog.ErrorContext(ctx, "idle checker: re-reading the agent before stopping its machine", "agent", name, "error", err)
		return 0
	}
	if live.GetUID() != agent.GetUID() {
		slog.Info("idle checker: skipping, the agent was replaced since the sweep read it", "agent", name)
		return 0
	}
	effective := effectiveIdleTimeout(hibernationOverride(live), c.config.AgentBase)
	now := time.Now().UTC()
	if shouldRun(live.GetAnnotations(), effective, now) {
		slog.Info("idle checker: skipping an agent that woke since the sweep read it", "agent", name)
		return 0
	}
	// UNIT_BOUNDARY_DESCRIPTION: the boot hold is the one guard the sweep's own reading of whether the pair is at zero can switch off, and a wake brings a pair up without taking the owner's lock, so an Agent the sweep read at zero is read again here when a boot hold is what it now has: one whose gateway came up is copying a disk, and the sweep must not stop it. A read that fails skips the stop, since a pair this sweep cannot place is one it must not decide for.
	if atZero && vmStartHolds(live, effective, now) {
		zero, err := c.agentAtZero(ctx, name)
		if err != nil {
			slog.ErrorContext(ctx, "idle checker: re-reading whether the pair is at zero", "agent", name, "error", err)
			return 0
		}
		if !zero {
			slog.Info("idle checker: skipping an agent whose gateway woke since the sweep read it", "agent", name)
			return 0
		}
	}
	if vmKeepsMachineUp(live, effective, atZero, now) || (silent && machineReadsReady(live)) {
		slog.Info("idle checker: skipping an agent a machine now holds up", "agent", name)
		return 0
	}
	slog.Info("hibernating idle agent", "agent", name, "why", why)
	if err := c.hibernate(ctx, owner, name); err != nil {
		slog.Error("idle checker: hibernating", "agent", name, "error", err)
		return 0
	}
	return 1
}

// UNIT_BOUNDARY_DESCRIPTION: the machines a runner roll is waiting on, read from the runner Deployments' annotations. A hibernated machine never comes back ready: the roll then stops waiting for it (agentLeftTheRoll), so hibernating one of them would settle the roll without seeing a machine that was only idle come back on the new pod. The list is written when the roll starts and cleared in the same write that settles or gives up on it, so the pin lasts exactly as long as the wait. A roll marked stalled pins nothing: its own pod never became ready, so no machine of the owner's is what it waits on, and the mark outlives the settle timeout. An install without virtualization runs no runner, and its controller holds no grant on Deployments, so the read is skipped there rather than refused on every sweep. A read that fails on an install that does run them hibernates nothing this pass: the pin is what keeps a roll's machines up, and one sweep of waiting costs less than a roll that has to give up.
func (c *IdleChecker) machinesAwaitingRoll(ctx context.Context, owner string) (map[string]bool, error) {
	awaiting := map[string]bool{}
	selector := "app.kubernetes.io/component=" + vmRunnerComponent
	if owner != "" {
		selector += "," + envoyOwnerLabel + "=" + owner
	}
	deps, err := c.client.AppsV1().Deployments(c.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return nil, fmt.Errorf("listing runners for the machines a roll awaits: %w", err)
	}
	for i := range deps.Items {
		dep := &deps.Items[i]
		if dep.Annotations[annRunnerRolledAt] == "" || dep.Annotations[annRunnerStalled] != "" {
			continue
		}
		for _, id := range strings.Split(dep.Annotations[annRunnerAwaiting], ",") {
			if id != "" {
				awaiting[id] = true
			}
		}
	}
	return awaiting, nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether the Agent's published readiness is a resting one, ready or hibernated. Any other — a start or a stop under way, a parked start, a failure, or no status yet — is a change someone may be waiting on.
func AgentSettled(agent *unstructured.Unstructured) bool {
	ready, _, _ := vmStartConditions(agent)
	return ready != nil && (ready["status"] == string(metav1.ConditionTrue) || ready["reason"] == apiv1.ReasonHibernated)
}

func hibernationPublished(agent *unstructured.Unstructured) bool {
	conds, found, err := unstructured.NestedSlice(agent.Object, "status", "conditions")
	if err != nil || !found {
		return false
	}
	for _, raw := range conds {
		cond, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if cond["type"] == apiv1.ConditionReady && cond["reason"] == apiv1.ReasonHibernated {
			return true
		}
	}
	return false
}

// UNIT_BOUNDARY_DESCRIPTION: whether an Agent's machine must stay up although its activity signals are past the idle timeout: one that is booting, held like a machine that only just turned ready, and a sweepable Invocation target parked for room, which a hibernation would let the Agent Sweep delete. The pair has to be awake for the boot hold, since a hibernation the runner has not confirmed reads not ready too.
func vmKeepsMachineUp(agent *unstructured.Unstructured, idleTimeout time.Duration, atZero bool, now time.Time) bool {
	if !atZero && vmStartHolds(agent, idleTimeout, now) {
		return true
	}
	ready, podReady, _ := vmStartConditions(agent)
	return parkedTargetWaits(agent.GetAnnotations(), fmt.Sprint(ready["reason"]), fmt.Sprint(podReady["reason"]))
}

// UNIT_BOUNDARY_DESCRIPTION: whether the runner's own prober reports the machine ready, which is what a silence from the guest is read against: a machine that reads ready is answering the runner, so the controller's own path to it is what failed.
func machineReadsReady(agent *unstructured.Unstructured) bool {
	_, podReady, _ := vmStartConditions(agent)
	return podReady != nil && podReady["status"] == string(metav1.ConditionTrue)
}

// UNIT_BOUNDARY_DESCRIPTION: a cold first boot of a vm agent can outlast the idle timeout the wake started: an image no runner has cached, a fresh runner expanding its disk templates, a large nested guest. The idle clock therefore runs from the moment the agent turned ready, and a boot still in progress is never idle, so a scheduled fire is not lost to a hibernation mid-boot. A boot in progress is a machine not ready for no reason of its own and with no start failure decided — a machine the kernel, its seccomp filter or its runner's own OOM kill took down is booting again, and that reason says why it went down rather than that it is up to nothing; the start failure report ends the hold for a machine that runs without answering. The hold is capped at vmStartHold past the idle timeout, since a machine can read not ready for causes no start failure covers, such as an unreachable runner. A boot the runner reports copying a disk is held without that cap: the runner bounds it, for up to six hours, and a hibernation would stop the copy and start it again from nothing. It needs the pair awake, which the caller checks: a hibernation the runner has not confirmed reads not ready too.
func vmStartHolds(agent *unstructured.Unstructured, idleTimeout time.Duration, now time.Time) bool {
	ready, _, failed := vmStartConditions(agent)
	if idleTimeout <= 0 || failed {
		return false
	}
	if ready != nil && ready["status"] == string(metav1.ConditionTrue) {
		since, _ := ready["lastTransitionTime"].(string)
		t, err := time.Parse(time.RFC3339, since)
		return err == nil && now.Sub(t) <= idleTimeout
	}
	return vmBootInProgress(agent, idleTimeout, now)
}

func vmBootInProgress(agent *unstructured.Unstructured, idleTimeout time.Duration, now time.Time) bool {
	ready, podReady, failed := vmStartConditions(agent)
	if idleTimeout <= 0 || failed || ready != nil && ready["status"] == string(metav1.ConditionTrue) {
		return false
	}
	// UNIT_BOUNDARY_DESCRIPTION: a machine the kernel or its seccomp filter killed is booting again, which is held like any boot: the reason says why the machine went down, not that it is up to nothing.
	switch podReady["reason"] {
	case vmrunner.ReasonCopyingDisk:
		return true
	case vmrunner.ReasonNotReady, apiv1.ReasonMachineRestarting, vmrunner.ReasonOOMKilled, vmrunner.ReasonSeccompKilled, apiv1.ReasonRunnerOutOfMemory:
	default:
		return false
	}
	last, err := time.Parse(time.RFC3339, agent.GetAnnotations()[annLastActivity])
	return err == nil && now.Sub(last) <= idleTimeout+vmStartHold
}

func vmStartConditions(agent *unstructured.Unstructured) (ready, podReady map[string]any, failed bool) {
	conds, _, _ := unstructured.NestedSlice(agent.Object, "status", "conditions")
	for _, raw := range conds {
		cond, _ := raw.(map[string]any)
		switch cond["type"] {
		case apiv1.ConditionReady:
			ready = cond
		case apiv1.ConditionAgentPodReady:
			podReady = cond
		case apiv1.ConditionStartFailed:
			failed = true
		}
	}
	return ready, podReady, failed
}

func (c *IdleChecker) agentsAtZero(ctx context.Context) map[string]bool {
	sss, err := c.client.AppsV1().
		StatefulSets(c.config.Namespace).
		List(ctx, metav1.ListOptions{})
	if err != nil {
		slog.ErrorContext(ctx, "idle checker: listing statefulsets", "error", err)
		return nil
	}
	sets := map[string][]appsv1.StatefulSet{}
	for _, ss := range sss.Items {
		if name := ss.Labels[LabelAgent]; name != "" {
			sets[name] = append(sets[name], ss)
		}
	}
	atZero := map[string]bool{}
	for name := range sets {
		atZero[name] = pairAtZero(sets[name], nil)
	}
	svcs, err := c.client.CoreV1().Services(c.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelRole + "=" + RoleGateway})
	if err != nil {
		slog.ErrorContext(ctx, "idle checker: listing gateway services", "error", err)
		return atZero
	}
	gateways := map[string][]corev1.Service{}
	for _, svc := range svcs.Items {
		gateways[svc.Labels[LabelAgent]] = append(gateways[svc.Labels[LabelAgent]], svc)
	}
	for name, own := range gateways {
		atZero[name] = pairAtZero(sets[name], own)
	}
	return atZero
}

// UNIT_BOUNDARY_DESCRIPTION: whether one Agent's pair reads at zero now, by the rule the whole-fleet read applies to every Agent. The sweep's own reading is a pass old by the time it reaches an Agent, and a wake brings a pair up without taking the owner's lock, so the reading that decides whether a boot hold applies is taken again here, under that lock.
func (c *IdleChecker) agentAtZero(ctx context.Context, name string) (bool, error) {
	sss, err := c.client.AppsV1().StatefulSets(c.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelAgent + "=" + name})
	if err != nil {
		return false, fmt.Errorf("listing statefulsets for %s: %w", name, err)
	}
	svcs, err := c.client.CoreV1().Services(c.config.Namespace).List(ctx, metav1.ListOptions{LabelSelector: LabelRole + "=" + RoleGateway + "," + LabelAgent + "=" + name})
	if err != nil {
		return false, fmt.Errorf("listing gateway services for %s: %w", name, err)
	}
	return pairAtZero(sss.Items, svcs.Items), nil
}

// UNIT_BOUNDARY_DESCRIPTION: whether a pair reads at zero: the desired-up record of its gateway Services, written before the pods move, decides where there is one, and otherwise every StatefulSet of it holds no replica. A name nothing is known about is not at zero.
func pairAtZero(sets []appsv1.StatefulSet, gateways []corev1.Service) bool {
	atZero := len(sets) > 0
	for _, ss := range sets {
		if ss.Spec.Replicas == nil || *ss.Spec.Replicas != 0 {
			atZero = false
		}
	}
	for _, svc := range gateways {
		if up, ok := desiredUpRecord(&svc); ok {
			atZero = !up
		}
	}
	return atZero
}

func hibernationOverride(agent *unstructured.Unstructured) *metav1.Duration {
	s, found, err := unstructured.NestedString(agent.Object, "spec", "hibernationTimeout")
	if err != nil || !found || s == "" {
		return nil
	}
	d, err := time.ParseDuration(s)
	if err != nil {
		return nil
	}
	return &metav1.Duration{Duration: d}
}

// UNIT_BOUNDARY_DESCRIPTION: the most of a status the controller reads: a few booleans and counts, and the background work an Agent reports, bounded upstream at 64 items of a few hundred characters each per Session. Everything past this is a guest talking past the question, and reading it would be the guest's memory to spend in the controller. KNOWN CEILING: an Agent that kept hundreds of tasks at once reports a larger status, and is then read as running rather than as idle — which keeps it up, never stops it.
const idleStatusBodyLimit = 1 << 20

// UNIT_BOUNDARY_DESCRIPTION: the probe's transport disables transparent decompression so the read budget bounds wire bytes rather than what a compressed stream inflates to, and clones http.DefaultTransport lazily so test harnesses that wrap http.DefaultTransport in TestMain are inherited.
var (
	idleProbeTransportOnce sync.Once
	idleProbeTransport     http.RoundTripper
)

func getIdleProbeTransport() http.RoundTripper {
	idleProbeTransportOnce.Do(func() {
		if base, ok := http.DefaultTransport.(*http.Transport); ok {
			t := base.Clone()
			t.DisableCompression = true
			idleProbeTransport = t
			return
		}
		idleProbeTransport = http.DefaultTransport
	})
	return idleProbeTransport
}

func hasUnexpectedContentEncoding(h http.Header) bool {
	for _, v := range h.Values("Content-Encoding") {
		for _, tok := range strings.Split(v, ",") {
			enc := strings.TrimSpace(tok)
			if enc != "" && !strings.EqualFold(enc, "identity") {
				return true
			}
		}
	}
	return false
}

// UNIT_BOUNDARY_DESCRIPTION: reports whether the agent's `/api/status` says `idle`, and whether it answered at all within three seconds. A runner roll takes a silence as idle, so a stuck guest does not hold up the roll that would replace it; the idle checker asks twice, since a working guest that misses one probe is not an idle one; and a reclaim does not take it at all, since a guest saturated by a long turn is silent too.
func agentIdleStatus(ctx context.Context, namespace, agentName string) (idle, answered bool) {
	return readIdleStatus(ctx, fmt.Sprintf("http://%s.%s.svc:8080/api/status", agentName, namespace))
}

func readIdleStatus(ctx context.Context, url string) (idle, answered bool) {
	client := &http.Client{
		Timeout:   3 * time.Second,
		Transport: telemetry.WrapProbeTransport(getIdleProbeTransport()),
		/* UNIT_BOUNDARY_DESCRIPTION: an answer about the guest's state is the one this address gives: a redirect would let the guest hand the question to another service, and the address it hands it to answer instead. */
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return false, false
	}
	// UNIT_BOUNDARY_DESCRIPTION: nothing of this answer is kept for the next request: a connection the transport holds open would be drained past the read budget, so it is closed instead.
	req.Close = true
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := client.Do(req)
	if err != nil {
		return false, false
	}
	defer resp.Body.Close()
	/* UNIT_BOUNDARY_DESCRIPTION: only a request that succeeded is an answer about the guest's state, and only as much of it is read as a status takes. A guest that answered and then talks past the question is not taken for idle: it is clearly running, and a roll that reads a silence as idle must not read this as one. */
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return false, false
	}
	if resp.Uncompressed || hasUnexpectedContentEncoding(resp.Header) {
		return false, true
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, idleStatusBodyLimit+1))
	if err != nil {
		// UNIT_BOUNDARY_DESCRIPTION: the answer began and then broke, so the guest was up when it was asked: a roll that reads a silence as idle reboots a working Agent on this, so a broken answer is a running one.
		return false, true
	}
	if len(body) > idleStatusBodyLimit {
		return false, true
	}
	var status struct {
		Idle bool `json:"idle"`
	}
	if err := json.Unmarshal(body, &status); err != nil {
		// UNIT_BOUNDARY_DESCRIPTION: the guest answered 200 and ended its response, so it was up when asked: a roll that treats silence as idle must not reboot a working Agent on malformed JSON.
		return false, true
	}
	return status.Idle, true
}

func (c *IdleChecker) hibernate(ctx context.Context, owner, name string) error {
	_, err := hibernateAgentPair(ctx, c.client, c.backend, c.halt, owner, c.config.Namespace, name)
	return err
}

// UNIT_BOUNDARY_DESCRIPTION: hibernation is published only once the agent's machine is stopped. The api-server trusts a health check answer on a wake from a published hibernation, because nothing should answer then, so a machine still running would pass for a woken one. When the runner cannot stop the machine, the gateway is scaled down anyway and readiness goes down, but the agent is not reported hibernated: the error makes the idle checker try again on its next sweep, and the agent's next reconcile stops the machine once the runner answers. A machine the runner is still stopping is no error: the agent reads as stopping, and its reconcile watches the machine and publishes hibernation once it reads stopped.
// UNIT_BOUNDARY_DESCRIPTION: it answers whether the pair is down beside its error, because a status write that fails after the stop was accepted and the gateway scaled down has already freed the room: the caller that freed it for a refused start counts that room, and the error still retries the publication.
func hibernateAgentPair(ctx context.Context, kube kubernetes.Interface, backend AgentBackend, halt MachineHalt, owner, namespace, name string) (bool, error) {
	var haltErr error
	if halt != nil {
		haltErr = halt(ctx, owner, name)
	}
	down := haltErr == nil || errors.Is(haltErr, errMachineStopping)
	if err := scaleAgentPairToZero(ctx, kube, nil, owner, namespace, name); err != nil {
		return false, err
	}
	if haltErr != nil {
		stopping := errors.Is(haltErr, errMachineStopping)
		reason, msg := vmrunner.ReasonNotReady, fmt.Sprintf("hibernating: the machine has not stopped yet: %v", haltErr)
		if stopping {
			reason, msg = apiv1.ReasonMachineStopping, "hibernating: the machine is stopping"
		}
		if err := backend.UpdateStatus(ctx, name, func(s *apiv1.AgentStatus) {
			setStatusCondition(s, apiv1.ConditionAgentPodReady, false, "PodReady", reason, msg, 0)
			setStatusCondition(s, apiv1.ConditionReady, false, "AllPodsReady", "PodsNotReady", "", 0)
		}); err != nil {
			return down, err
		}
		if stopping {
			return true, nil
		}
		return false, fmt.Errorf("stopping the machine of %s: %w", name, haltErr)
	}
	return true, publishHibernated(ctx, backend, name)
}

func publishHibernated(ctx context.Context, backend AgentBackend, name string) error {
	return backend.UpdateStatus(ctx, name, hibernatedStatus)
}

// UNIT_BOUNDARY_DESCRIPTION: the conditions a hibernated agent carries, for the reconcile that writes them beside the kill in one status update.
func hibernatedStatus(s *apiv1.AgentStatus) {
	setStatusCondition(s, apiv1.ConditionAgentPodReady, false, "PodReady", apiv1.ReasonHibernated, "", 0)
	setStatusCondition(s, apiv1.ConditionGatewayPodReady, false, "PodReady", apiv1.ReasonHibernated, "", 0)
	setStatusCondition(s, apiv1.ConditionReady, false, "AllPodsReady", apiv1.ReasonHibernated, "", 0)
	s.AgentPodRestarts = 0
	s.AgentPodRestartReason = ""
}

// UNIT_BOUNDARY_DESCRIPTION: a machine that cannot be stopped now — its runner is restarting or unreachable — does not keep the rest of the pair up. The gateway is scaled down anyway, and the agent's own next reconcile, which asks for the machine stopped because the agent should not run, stops it once the runner answers.
func scaleAgentPairToZero(ctx context.Context, kube kubernetes.Interface, halt MachineHalt, owner, namespace, name string) error {
	if halt != nil {
		if err := halt(ctx, owner, name); err != nil && !errors.Is(err, errMachineStopping) {
			slog.WarnContext(ctx, "stopping the agent's machine failed; scaling the rest down, the next reconcile stops the machine", "agent", name, "owner", owner, "error", err)
		}
	}
	if err := recordDesiredUp(ctx, kube, namespace, name, false); err != nil {
		return fmt.Errorf("recording %s down: %w", name, err)
	}
	sss, err := kube.AppsV1().StatefulSets(namespace).List(ctx, metav1.ListOptions{
		LabelSelector: LabelAgent + "=" + name,
	})
	if err != nil {
		return fmt.Errorf("listing statefulsets for %s: %w", name, err)
	}
	for i := range sss.Items {
		ss := &sss.Items[i]
		if ss.Spec.Replicas != nil && *ss.Spec.Replicas == 0 {
			continue
		}
		ssName := ss.Name
		if err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
			fresh, err := kube.AppsV1().StatefulSets(namespace).Get(ctx, ssName, metav1.GetOptions{})
			if err != nil {
				return err
			}
			zero := int32(0)
			fresh.Spec.Replicas = &zero
			_, err = kube.AppsV1().StatefulSets(namespace).Update(ctx, fresh, metav1.UpdateOptions{})
			return err
		}); err != nil {
			return fmt.Errorf("scaling down statefulset %s: %w", ssName, err)
		}
	}
	return nil
}

type MachineHalt func(ctx context.Context, owner, name string) error
