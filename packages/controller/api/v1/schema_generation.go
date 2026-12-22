package v1

// CRD schema generations. Shared-cluster CRDs are frozen for
// environment deploys, so the controller asserts at startup that the live CRD
// carries at least the generation it was built against. On any schema change,
// bump the constant together with the matching
// +kubebuilder:metadata:annotations marker on the type; the api/v1 test fails
// if they drift from the generated manifests.
const (
	SchemaGenerationAnnotation = "agent-platform.ai/crd-schema-generation"

	// Agent gen 2: imagePullSecretRef added to AgentSpec (#930/#932).
	// Agent gen 3: hibernationTimeout (per-agent idle-timeout override, duration) added to AgentSpec.
	// Agent gen 4: runtimeClassName + nodeSelector added to AgentSpec for
	// per-template scheduling.
	// Agent gen 5: l7Hosts added to AgentSpec — per-agent L7 promotion
	// replaces the owner-scoped allow-only marker Secrets (#2865).
	// Agent gen 6: backend added to AgentSpec — discriminated union selecting
	// the isolation substrate (container | vm); vm runs the agent as a
	// microVM on its owner's VM runner instead of in the agent StatefulSet.
	// Agent gen 7: telemetryAttributionId added to AgentSpec — an agent id the
	// gateway stamped as the trusted telemetry attribution in place of the
	// agent's own (#3041); no longer read.
	// Agent gen 8: agentPodRestarts + agentPodRestartReason added to
	// AgentStatus — the crash signal that outlives a recovered pod, read by
	// the api-server instead of pod reads (#3318).
	// Agent gen 9: storageClass added to AgentSpec — a per-agent pin for the
	// class its workspace volumes provision on and the destination its
	// storage migration targets; empty inherits the install-wide class.
	// Agent gen 10: the vm backend no longer rejects secretRef — the
	// controller reads the Secret and folds its keys into the machine's env.
	// Agent gen 11: the vm backend now rejects nodeSelector too — it places a
	// pod, and a vm agent's machine is placed with its owner's VM runner.
	// Agent gen 12: movedFrom added to Mount — the path outside HOME a
	// runtime migration moved a persisted mount from, which the vm backend
	// puts back on every boot; an older CRD would prune it.
	// Agent gen 13: runtimeMigrationAttempts added to AgentStatus — the copy
	// attempts of a runtime migration, which fails once they run out.
	// Agent gen 14: movedFrom removed from Mount — a runtime migration now
	// carries only HOME, so no mount is ever moved.
	// Agent gen 15: requireConnectionAddress added to AgentSpec — the agent's
	// gateway injects a Connection's credential only into a request that names
	// that Connection (#4246).
	// Agent gen 16: nestedVirtualization added to the vm backend — the agent's
	// machine alone gets the node's virtualization extensions, where the
	// install and the node allow it; an older CRD would prune the ask.
	// Agent gen 17: harness added to AgentSpec — which harness the one vm
	// image runs, read in the guest as PLATFORM_HARNESS; an older CRD would
	// prune it.
	// Agent gen 18: avatar added to AgentSpec — the avatar character the owner
	// picked; an older CRD would prune it.
	// Agent gen 19: whispersOff added to AgentSpec — the owner turned off
	// whispers to the agent in every conversation; an older CRD would prune it.
	// Agent gen 20: environmentOf added to AgentSpec — the Agent that owns this
	// one as an Environment, immutable; an older CRD would prune it.
	// Agent gen 21: linkFrom added to AgentSpec — the one Agent that may open
	// the link into this one's machine, immutable; an older CRD would prune it.
	// Agent gen 22: webSearchControl added to AgentSpec — the agent's gateway
	// reads model-provider request bodies so a web search can be held for
	// approval (#4311); an older CRD would prune it.
	// Agent gen 23: derivedCredentials added to AgentSpec — the derived
	// credential of a connection that a scoped grant uses in place of the
	// connection's own (#6892); an older CRD would prune it.
	// Agent gen 24: heldThroughParent added to AgentSpec — the parent whose
	// own grants a sub-agent's gateway sends for the connections it holds
	// through it (#7583); an older CRD would prune it, and the sub-agent's
	// gateway would then send nothing for those connections.
	AgentSchemaGeneration = 24
	// UserBudget gen 1: per-user concurrent-compute ceiling (#1900).
	// Ceilings must be positive quantities; owner must be name-constructible
	// (DNS-1123, ≤246 chars) so `budget-<owner>` is a legal object name.
	// (Folded into gen 1 pre-release — this CRD ships first with this PR.)
	// UserBudget gen 2: cpu and memory are optional and also set the user's
	// VM pool; storage added — the ceiling of their VM runner's claim.
	UserBudgetSchemaGeneration = 2
)
