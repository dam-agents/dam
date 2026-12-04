package v1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// DerivedCredential is the derived credential of a connection that one
// agent's scoped grant uses.
type DerivedCredential struct {
	// ConnectionID is the granted connection.
	ConnectionID string `json:"connectionId"`
	// Key names the connection's derived credential that matches the grant's scope.
	Key string `json:"key"`
}

// AgentSpec is the desired state of an Agent — the sole durable per-agent
// resource after Instance was collapsed into Agent. The api-server is the
// sole writer.
//
// There is no desiredState field: running-vs-hibernated is not stored intent
// but observed status the controller derives from activity. Security context
// is chart-only (config.AgentBase); scheduling is chart-wide except
// RuntimeClassName/NodeSelector, which are per-template for GPU workloads.
// +kubebuilder:validation:XValidation:rule="!has(self.backend) || self.backend.type != 'vm' || !has(self.runtimeClassName)",message="runtimeClassName selects a container runtime and is invalid on the vm backend"
// +kubebuilder:validation:XValidation:rule="!has(self.backend) || self.backend.type != 'vm' || !has(self.nodeSelector)",message="nodeSelector places a pod and is invalid on the vm backend, whose machine is placed with its owner's VM runner"
// +kubebuilder:validation:XValidation:rule="!has(self.environmentOf) || (has(self.backend) && self.backend.type == 'vm')",message="an Environment runs on the vm backend"
// +kubebuilder:validation:XValidation:rule="has(self.environmentOf) == has(oldSelf.environmentOf)",message="environmentOf is set at create and never added or removed"
// +kubebuilder:validation:XValidation:rule="has(self.linkFrom) == has(oldSelf.linkFrom)",message="linkFrom is set at create and never added or removed"
type AgentSpec struct {
	// Image is the agent container image.
	Image string `json:"image"`

	// Name is an optional human-readable name.
	// +optional
	Name string `json:"name,omitempty"`
	// Description is an optional human-readable description.
	// +optional
	Description string `json:"description,omitempty"`
	// Avatar is the agent's chosen avatar, one of the built-in characters. Unset, or a value no character names, means a character picked from its owner and name.
	// +optional
	Avatar string `json:"avatar,omitempty"`
	// WhispersOff stops people in the conversations the agent is connected to from whispering to it privately; unset means whispers are on.
	// +optional
	WhispersOff bool `json:"whispersOff,omitempty"`
	// Init is an optional one-shot init script run before the agent starts.
	// +optional
	Init string `json:"init,omitempty"`
	// Mounts declares the agent's volumes; a persisted mount becomes a PVC.
	// +optional
	Mounts []Mount `json:"mounts,omitempty"`
	// Env are plain environment variables projected into the agent container.
	// +optional
	Env []EnvVar `json:"env,omitempty"`
	// Resources are the agent container's resource requests and limits.
	// +optional
	Resources ResourceSpec `json:"resources,omitempty"`

	// HibernationTimeout overrides the chart-wide idle timeout for this Agent: "0s" never hibernates, omitted inherits the default. A vm Agent reads the chart-wide vm idle timeout instead of the container one when it carries no override. The UI writes it (presented in minutes); the controller and api-server resolve the effective value.
	// +optional
	HibernationTimeout *metav1.Duration `json:"hibernationTimeout,omitempty"`

	// ImagePullPolicy overrides the chart-wide default; empty = inherit.
	// +optional
	ImagePullPolicy string `json:"imagePullPolicy,omitempty"`
	// StorageSize overrides the chart-wide default PVC size; empty = inherit.
	// +optional
	StorageSize string `json:"storageSize,omitempty"`
	// StorageClass pins the storage class this Agent's workspace volumes
	// provision on, and the destination its storage migration targets — an
	// Agent pinned to the class its workspaces already sit on is exempt from
	// a fleet-wide drain. Empty inherits the install-wide class. A pinned
	// Agent bypasses the warm PVC pool unless the pool provisions exactly
	// this class.
	// +optional
	StorageClass string `json:"storageClass,omitempty"`
	// AgentHome is the resolved HOME inside the agent container. Any $HOME
	// literals in Mounts are already resolved against it at write
	// time, so the controller never sees $HOME.
	// +optional
	AgentHome string `json:"agentHome,omitempty"`

	// RuntimeClassName overrides the chart-wide runtime class; empty = inherit.
	// Selects among *container* runtimes only — rejected on the vm backend.
	// +optional
	RuntimeClassName string `json:"runtimeClassName,omitempty"`
	// NodeSelector overrides the chart-wide node selector; empty = inherit.
	// Container backend only — rejected on the vm backend, whose machine is
	// placed with its owner's VM runner.
	// +optional
	NodeSelector map[string]string `json:"nodeSelector,omitempty"`

	// Backend selects the isolation substrate the agent workload runs on;
	// nil = container. Immutable after create (enforced by the api-server,
	// the sole spec writer), except that a runtime migration moves a
	// container agent to `vm`, never back. `vm` runs the agent as a persistent microVM on
	// its owner's VM runner instead of a StatefulSet: the controller
	// drives the runner's machine API, and the agent Service resolves to the
	// machine's published port; the paired gateway is unaffected.
	// +optional
	Backend *Backend `json:"backend,omitempty"`

	// Harness names the harness the agent image runs (claude-code, codex,
	// pi, bob, copilot, mock). One image serves every harness, and the agent reads
	// this as PLATFORM_HARNESS; empty leaves the image's own default.
	// +optional
	Harness string `json:"harness,omitempty"`

	// EnvironmentOf names the Agent that owns this one as an Environment: a
	// sandbox that runs software for others to open, with no harness, on its
	// owner's VM runner beside the owning Agent. Set at create, never changed;
	// the guest reads it as PLATFORM_ENVIRONMENT_OF.
	// +optional
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="environmentOf cannot change"
	EnvironmentOf string `json:"environmentOf,omitempty"`

	// LinkFrom names the one Agent that may open the agent-to-agent link into
	// this one's machine: an Environment's owning Agent, or a sub-agent's
	// driver. Set at create, never changed; the guest reads it as
	// PLATFORM_LINK_FROM. An Environment created before the field accepts from
	// its EnvironmentOf.
	// +optional
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="linkFrom cannot change"
	LinkFrom string `json:"linkFrom,omitempty"`

	// SecretRef names a K8s Secret whose keys are envFrom-projected into the
	// agent container (operator-supplied envs).
	// +optional
	SecretRef string `json:"secretRef,omitempty"`

	// ImagePullSecretRef names a kubernetes.io/dockerconfigjson Secret the
	// controller reads to fetch the agent image from a private registry. The
	// image cache does the fetch for the runner, so the credential never enters
	// the machine. Unlike SecretRef it is never projected into the agent's
	// environment. When set it takes precedence over the install-wide default
	// pull secrets, which are retained as a fallback. It is used only for a
	// Secret carrying this Agent's owner label, or with no owner label, which
	// marks the install's own.
	// +optional
	ImagePullSecretRef string `json:"imagePullSecretRef,omitempty"`

	// GrantedSecretIDs are the credential Secret IDs granted to this agent's
	// egress — intent written by the api-server. These live in spec rather
	// than a ConfigMap annotation, because they are reconciled by the
	// controller into the credential set mounted on the gateway.
	// +optional
	GrantedSecretIDs []string `json:"grantedSecretIds,omitempty"`
	// GrantedConnectionIDs are the connection IDs granted to this agent.
	// +optional
	GrantedConnectionIDs []string `json:"grantedConnectionIds,omitempty"`
	// DerivedCredentials name, for a granted connection whose grant has a
	// scope of its own, the derived credential of that connection that
	// matches the scope. The gateway sends exactly that credential's Secret
	// for the connection, and never the connection's own, even while the
	// derived Secret is missing.
	// +optional
	DerivedCredentials []DerivedCredential `json:"derivedCredentials,omitempty"`

	// L7Hosts are hosts promoted onto the gateway's TLS-terminating (L7)
	// interception chain without a credential, so path/method/port egress
	// rules are enforceable over HTTPS — the L4 catch-all sees only SNI.
	// Written by the api-server when such a rule exists for this agent;
	// per-agent grain so a rule on one agent never reshapes a sibling's
	// gateway. Run executors inherit the parent agent's L7Hosts (the parent owner
	// stays the egress policy authority for foreign turns).
	//
	// The item pattern is a hard boundary: each entry is interpolated into
	// the gateway's Envoy bootstrap (an unescaped `text/template` field)
	// and into cert-manager SANs, so admission rejects anything that isn't
	// a DNS hostname (optionally a `*.` wildcard) — no quotes, whitespace,
	// or YAML metacharacters can reach the rendered config. maxItems caps
	// the leaf SAN list a single agent can demand.
	// +optional
	// +kubebuilder:validation:MaxItems=256
	// +kubebuilder:validation:items:MaxLength=253
	// +kubebuilder:validation:items:Pattern=`^(\*\.)?([a-zA-Z0-9]([-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?)*$`
	L7Hosts []string `json:"l7Hosts,omitempty"`

	// TelemetryAttributionID is the agent id stamped as the trusted telemetry
	// attribution (`x-platform-agent-id`) instead of this agent's own id. Set
	// by the api-server for Invocation targets to their root Driver, so a
	// target's spend credits the agent that drove it rather than the
	// short-lived target. When set, the gateway also stamps
	// `x-platform-invocation-id` with this agent's own id, keeping child rows
	// distinguishable after their attribution is merged. Never user-settable —
	// a user-supplied value would forge attribution onto an agent the caller
	// does not drive; it is service-only input, like the pre-minted id.
	// +optional
	TelemetryAttributionID string `json:"telemetryAttributionId,omitempty"`
	// RequireConnectionAddress tells the platform to offer the agent a browser
	// panel, which only such an agent has. It does not change what the gateway
	// injects: a Connection's credential is added only to a request that names
	// that Connection, by its token placeholder or its path prefix, on every
	// agent, so a request that names none goes upstream with the credential it
	// already carries.
	// +optional
	RequireConnectionAddress bool `json:"requireConnectionAddress,omitempty"`
	// WebSearchControl makes the agent's gateway read the whole body of every
	// request on a model-provider chain and send it to the ext_authz check, so
	// a Messages API request that declares a native web search tool is held
	// for the owner's approval. A body larger than the gateway reads is
	// refused rather than passed. Off, the gateway reads no body.
	// +optional
	WebSearchControl bool `json:"webSearchControl,omitempty"`
}

// Backend is a discriminated union selecting the agent's isolation substrate
// (K8s convention: `type` plus a sub-block named after the variant).
// +kubebuilder:validation:XValidation:rule="self.type == 'vm' || !has(self.vm)",message="vm block requires type: vm"
type Backend struct {
	// +kubebuilder:validation:Enum=container;vm
	Type string `json:"type"`
	// VM carries vm-backend props; present only when type == "vm".
	// +optional
	VM *VMBackend `json:"vm,omitempty"`
}

// VMBackend carries the props only a vm-backend agent has. Scratch sizing and
// placement are chart-level policy (config.VM).
type VMBackend struct {
	// NestedVirtualization asks for this agent's machine to get the node's
	// virtualization extensions, so the guest can run KVM itself. It takes
	// effect only on an install with virtualization.runner.nestedVirtualization
	// and a node whose KVM allows nesting; the NestedVirtualization condition
	// says whether it did. Other machines on the same runner are unaffected.
	// Changing it restarts the agent's machine.
	// +optional
	NestedVirtualization bool `json:"nestedVirtualization,omitempty"`
}

// IsVM reports whether the spec selects the vm backend.
func (s *AgentSpec) IsVM() bool {
	return s.Backend != nil && s.Backend.Type == "vm"
}

// Condition types on an Agent's status. Conditions are the source of truth for
// operational state; the api-server routes on ConditionReady. There is no phase
// field — the conditions are the only status the api-server reads.
const (
	// ConditionReady is the agent's overall readiness — the intersection of
	// the agent and gateway pod readiness. The api-server treats this as the
	// authoritative "can I route to this agent?" signal (supersedes the
	// earlier agent-pod-only live check).
	ConditionReady = "Ready"
	// ConditionAgentPodReady mirrors the agent machine's observed Ready condition.
	ConditionAgentPodReady = "AgentPodReady"
	// ConditionGatewayPodReady mirrors the paired gateway pod's observed Ready
	// condition. The agent cannot make credentialed egress without it, so it is
	// a required input to ConditionReady.
	ConditionGatewayPodReady = "GatewayPodReady"
	// ConditionReconciled reports whether the controller accepted and rendered
	// the spec; its message carries the last reconcile error, if any.
	ConditionReconciled = "Reconciled"
	// ConditionRuntimeMigrating reports a runtime migration from the
	// container backend to the vm backend. It is absent when none runs.
	// True while the migration is under way, its reason naming the phase;
	// False with ReasonRuntimeMigrationFailed once it gave up. The api-server
	// switches the Backend when the reason is ReasonRuntimeMigrationVerified.
	ConditionRuntimeMigrating = "RuntimeMigrating"
	// ConditionNestedVirtualization is present only on an Agent that asks for
	// spec.backend.vm.nestedVirtualization, and says whether its machine got it.
	ConditionNestedVirtualization = "NestedVirtualization"
	// ConditionStartFailed is present only while the pod or machine that runs
	// the spec its observedGeneration names keeps failing after it started:
	// its container keeps exiting (ReasonCrashLoop), or it runs without
	// becoming ready (ReasonNeverReady); or while admission refuses the agent
	// StatefulSet that spec's image (ReasonAdmissionDenied). AgentPodReady's
	// termination cause can come from the pod a roll replaces; this condition
	// never does, so the api-server can roll an image update back on it.
	ConditionStartFailed = "StartFailed"
	// ConditionRunnerCapacity is present only on a vm agent whose owner's
	// runner pod the node cannot give what the owner's pool asks of it: an
	// in-place resize it deferred (ReasonRunnerResizeDeferred) or found
	// infeasible (ReasonRunnerResizeInfeasible). Status False, the kubelet's
	// account in the message. The machine keeps running at what the pod has,
	// so readiness does not follow it; it is for operators.
	ConditionRunnerCapacity = "RunnerCapacity"
)

// Reasons on ConditionRunnerCapacity.
const (
	ReasonRunnerResizeDeferred   = "RunnerResizeDeferred"
	ReasonRunnerResizeInfeasible = "RunnerResizeInfeasible"
)

// Reasons on ConditionStartFailed.
const (
	// ReasonCrashLoop: the current pod's agent container, or the machine's
	// guest, was restarted at least three times on this spec, and is not
	// ready now.
	ReasonCrashLoop = "CrashLoop"
	// ReasonNeverReady: the current pod's agent container, or the machine,
	// has run for ten minutes on this spec without becoming ready.
	ReasonNeverReady = "NeverReady"
	// ReasonAdmissionDenied: an admission webhook or policy refused the agent
	// StatefulSet with this spec's image, so the old pod keeps running.
	ReasonAdmissionDenied = "AdmissionDenied"
)

// Reasons on ConditionRuntimeMigrating. Until Verified the container spec is
// still the Agent's spec, so the migration can be aborted back to it.
const (
	// ReasonRuntimeMigrationRequested: the owner's runner and a stopped
	// machine are being made while the container keeps running (preflight).
	ReasonRuntimeMigrationRequested = "Requested"
	// ReasonRuntimeMigrationStopping: preflight passed; the container is
	// being stopped so its volumes can be copied.
	ReasonRuntimeMigrationStopping = "Stopping"
	// ReasonRuntimeMigrationCopying: the copy Job is streaming the volumes to
	// the runner as the machine's seed.
	ReasonRuntimeMigrationCopying = "Copying"
	// ReasonRuntimeMigrationBooting: the machine boots from the seed.
	ReasonRuntimeMigrationBooting = "Booting"
	// ReasonRuntimeMigrationVerified: the guest answered after booting from
	// the seed. The migration can no longer be aborted.
	ReasonRuntimeMigrationVerified = "Verified"
	// ReasonRuntimeMigrationFailed: the copy attempts or the time budget ran
	// out. Terminal until an operator retries or aborts.
	ReasonRuntimeMigrationFailed = "Failed"
)

// ReasonHibernated is stamped on the readiness conditions when the idle checker
// scales an agent to zero. It lets a consumer tell a hibernated agent (idle,
// scaled down) from one still starting — both report Ready=False.
const ReasonHibernated = "Hibernated"

// ReasonContainerBackendRemoved is stamped on Ready for an Agent whose spec still
// asks for the container backend, which this release neither runs nor can move:
// its machine would boot on a home its data is not on, while the volume that
// holds the home stays unread. The controller reconciles nothing for such an
// Agent, and only an operator's runtime migration on the release before this one
// moves it. An Agent whose spec names no backend counts as one of them, since
// that is how a release before this one wrote a container Agent.
const ReasonContainerBackendRemoved = "ContainerBackendRemoved"

// ReasonMachineStopping is stamped on AgentPodReady of a vm agent whose
// hibernation has begun but whose machine the runner is still stopping. The
// runner answers a stop before the guest has powered off, so the agent is not
// yet Hibernated; the api-server reads it as hibernating, not as starting.
const ReasonMachineStopping = "MachineStopping"

// ReasonMachineRestarting is stamped on AgentPodReady of a vm agent whose
// machine the runner is restarting, onto a new spec or because its guest
// stopped answering. The old guest can keep answering its health check until
// the runner stops it, so the api-server's relays wait for Ready on such an
// agent instead of trusting that answer.
const ReasonMachineRestarting = "MachineRestarting"

// ReasonOverBudget is stamped on Ready when the agent wants to run but its
// start would push the owner's summed Sizes (`spec.resources.limits`) past
// their Ceiling (#1900). The pods stay at zero; the message carries the
// reserved/ceiling figures. Reverts to Hibernated once the activity window
// lapses.
const ReasonOverBudget = "OverBudget"

// ReasonAwaitingAllocation is stamped on Ready when a vm agent's machine is
// waiting for the node to grant its runner the memory the start needs. The
// owner's pool has room and, while the node is still enacting the resize,
// nothing they disable frees memory it has not handed over, so it is not
// ReasonOverBudget: a wake waits for it the way it waits for any start in
// progress, and no refusal is announced. Once the node defers or refuses that
// resize, the owner's idle agents are hibernated for the room it did grant,
// while the reason stays this one.
const ReasonAwaitingAllocation = "AwaitingAllocation"

// ReasonAwaitingWarmUp is stamped on Ready when a vm agent's start was refused
// for room while its owner's runner was inside the window after a restart, in
// which the machines the restart is bringing back are counted at their warm-up
// floors until they have warmed. They settle below those floors, so the pool has
// room once they have, and nothing the owner does frees it: the start is not
// ReasonOverBudget, a wake waits for it the way it waits for any start in
// progress, and no idle agent is put to sleep for the wave it is part of. The
// window is a bound on that wait rather than proof of room, so a refusal past it
// is the pool's again, and the owner's idle agents are then the room it has left.
const ReasonAwaitingWarmUp = "AwaitingWarmUp"

// ReasonAwaitingMemory is stamped on Ready when a vm agent's start was refused
// for room and that refusal already hibernated one of the owner's idle agents
// for it. The room those machines hold frees within seconds, so the start is
// not ReasonOverBudget: a wake waits for it the way it waits for any start in
// progress, and the owner is not asked to delete an agent for room the
// platform is making. The wait is bounded: a start nothing has freed room for in
// the last memoryReclaimWait is a refusal again, and reads ReasonOverBudget.
const ReasonAwaitingMemory = "AwaitingMemory"

// ReasonAllocationUnreadable is stamped on Ready when a vm agent's start has
// waited past the point where the node is merely late to report how much memory
// it granted the owner's VM runner. The start keeps holding and is retried at
// the parked tick: the platform cannot admit it without a figure, and the node
// may yet report one. It carries the Machine prefix every start failure the
// page shows as an error carries.
const ReasonAllocationUnreadable = "MachineAllocationUnreadable"

// ReasonStuckOnSupersededRevision marks a pod that will never become ready,
// its revision having been superseded — typically a template still referencing
// a deleted credential Secret. Terminal, unlike PodNotReady.
const ReasonStuckOnSupersededRevision = "StuckOnSupersededRevision"

// ReasonOwnerGatewayListenerStale marks a vm agent whose owner gateway does
// not yet serve the listener last rendered for it. Transient: Envoy applies
// the new file within seconds of the kubelet's sync.
const ReasonOwnerGatewayListenerStale = "OwnerGatewayListenerStale"

// ReasonMachineRunnerUnschedulable is stamped on AgentPodReady when a vm
// agent's owner has a VM runner pod the scheduler cannot place (no node
// offers the virtualization devices, say). The controller sets it from the
// runner pod's PodScheduled condition; the runner itself never reports it, so
// it is not part of the machine API's vocabulary. The message carries the
// scheduler's own account.
const ReasonMachineRunnerUnschedulable = "MachineRunnerUnschedulable"

// ReasonMachineRunnerNodeLost is stamped on AgentPodReady when a vm agent's
// owner has a VM runner pod on a node the cluster does not report ready. The
// pod cannot be replaced there — the claim stays attached to a node nothing
// runs on — so every agent of that owner is down until an operator brings the
// node back or fences it. Not a Machine* reason the runner can report: the
// runner is not running.
const ReasonMachineRunnerNodeLost = "MachineRunnerNodeLost"

// ReasonRunnerOutOfMemory is stamped on AgentPodReady of each vm agent whose
// machine was holding memory on the owner's VM runner when the kernel
// OOM-killed it, for the ten minutes after the kill, from the runner pod's
// last termination. Every machine of the owner is a process of that pod, so
// they all restart at once; an agent woken after the kill carries nothing,
// since the kill did not take it down, and a reason the runner gives for one
// machine alone outranks the kill. Not a Machine* reason: the agent is
// starting again, not failed.
const ReasonRunnerOutOfMemory = "RunnerOutOfMemory"

// ReasonHomeVolumeFull is stamped on AgentPodReady when the agent container
// exited because its home volume ran out of space. agent-runtime reports it as
// the container's termination message, since the exit code alone cannot tell
// it apart from any other crash.
const ReasonHomeVolumeFull = "HomeVolumeFull"

// AgentStatus is the observed state of an Agent. The controller is the sole
// writer, via the status subresource.
type AgentStatus struct {
	// Conditions are the source of truth for the agent's operational state.
	// See the Condition* constants for the well-known types.
	// +optional
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty"`
	// ObservedGeneration is the spec generation last reconciled.
	// +optional
	ObservedGeneration int64 `json:"observedGeneration,omitempty"`
	// AgentPodRestarts is the highest observed restart count among the agent
	// pod's containers, for the pod currently backing this Agent. Published
	// because a restart is otherwise invisible once the pod recovers: the
	// readiness conditions report AgentPodReady=True again and the
	// termination cause on that condition is cleared. The api-server's
	// Invocation liveness sweep reads it to fail a one-shot target that
	// crashed mid-turn, and it must not read pods to learn this — conditions
	// and status are the whole of what it sees (see
	// docs/architecture/platform-topology.md).
	//
	// Counts container restarts within one pod, so it resets when the pod
	// itself is replaced rather than restarted; the vm backend has no
	// container statuses and never reports here.
	// +optional
	AgentPodRestarts int32 `json:"agentPodRestarts,omitempty"`
	// AgentPodRestartReason is the classified cause behind the most recent of
	// AgentPodRestarts (e.g. OutOfMemory), taken from the container's last
	// terminated state. Empty when the pod has never restarted, or when the
	// cause is one the classifier does not name.
	// +optional
	AgentPodRestartReason string `json:"agentPodRestartReason,omitempty"`
	// RuntimeMigrationAttempts counts the copy attempts of the runtime
	// migration in progress; the migration fails once they run out. Zero when
	// no migration runs.
	// +optional
	RuntimeMigrationAttempts int32 `json:"runtimeMigrationAttempts,omitempty"`
}

// Mount declares a volume mounted into the agent container.
type Mount struct {
	// Path is the absolute mount path inside the container.
	Path string `json:"path"`
	// Persist marks the mount as backed by a retained PVC rather than an
	// emptyDir that dies with the pod.
	Persist bool `json:"persist"`
	// Size is an optional K8s resource Quantity (e.g. "2Gi") for a persisted
	// mount's PVC. Empty falls back to StorageSize, then the chart default.
	// Ignored when Persist is false.
	// +optional
	Size string `json:"size,omitempty"`
}

// EnvVar is a plain name/value environment variable.
type EnvVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// ResourceSpec carries container resource requests and limits as K8s Quantity
// strings keyed by resource name (e.g. "cpu", "memory").
type ResourceSpec struct {
	// +optional
	Requests map[string]string `json:"requests,omitempty"`
	// +optional
	Limits map[string]string `json:"limits,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Namespaced,shortName=agt
// +kubebuilder:metadata:annotations=helm.sh/resource-policy=keep
// +kubebuilder:metadata:annotations=agent-platform.ai/crd-schema-generation=23
// +kubebuilder:printcolumn:name="Ready",type=string,JSONPath=`.status.conditions[?(@.type=="Ready")].status`
// +kubebuilder:printcolumn:name="Reason",type=string,JSONPath=`.status.conditions[?(@.type=="Ready")].reason`
// +kubebuilder:printcolumn:name="Image",type=string,JSONPath=`.spec.image`,priority=1
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// Agent is the durable, owned, runnable resource — definition, runtime state,
// and lifecycle in one custom resource.
type Agent struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   AgentSpec   `json:"spec,omitempty"`
	Status AgentStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// AgentList is a list of Agents.
type AgentList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []Agent `json:"items"`
}
