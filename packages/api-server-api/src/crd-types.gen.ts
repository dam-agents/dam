/* Code generated from the agent-platform.ai CRDs by `mise run //packages/api-server-api:fix:crd-types`. DO NOT EDIT. */

/**
 * AgentSpec is the desired state of an Agent — the sole durable per-agent
 * resource after Instance was collapsed into Agent. The api-server is the
 * sole writer.
 *
 * There is no desiredState field: running-vs-hibernated is not stored intent
 * but observed status the controller derives from activity. Security context
 * is chart-only (config.AgentBase); scheduling is chart-wide except
 * RuntimeClassName/NodeSelector, which are per-template for GPU workloads.
 */
export interface AgentSpecCR {
  /**
   * AgentHome is the resolved HOME inside the agent container. Any $HOME
   * literals in Mounts are already resolved against it at write
   * time, so the controller never sees $HOME.
   */
  agentHome?: string;
  /**
   * Avatar is the agent's chosen avatar, one of the built-in characters. Unset, or a value no character names, means a character picked from its owner and name.
   */
  avatar?: string;
  /**
   * Backend selects the isolation substrate the agent workload runs on;
   * nil = container. Immutable after create (enforced by the api-server,
   * the sole spec writer), except that a runtime migration moves a
   * container agent to `vm`, never back. `vm` runs the agent as a persistent microVM on
   * its owner's VM runner instead of a StatefulSet: the controller
   * drives the runner's machine API, and the agent Service resolves to the
   * machine's published port; the paired gateway is unaffected.
   */
  backend?: {
    type: "container" | "vm";
    /**
     * VM carries vm-backend props; present only when type == "vm".
     */
    vm?: {
      /**
       * NestedVirtualization asks for this agent's machine to get the node's
       * virtualization extensions, so the guest can run KVM itself. It takes
       * effect only on an install with virtualization.runner.nestedVirtualization
       * and a node whose KVM allows nesting; the NestedVirtualization condition
       * says whether it did. Other machines on the same runner are unaffected.
       * Changing it restarts the agent's machine.
       */
      nestedVirtualization?: boolean;
    };
  };
  /**
   * DerivedCredentials name, for a granted connection whose grant has a
   * scope of its own, the derived credential of that connection that
   * matches the scope. The gateway sends exactly that credential's Secret
   * for the connection, and never the connection's own, even while the
   * derived Secret is missing.
   *
   * Items: DerivedCredential is the derived credential of a connection that one
   * agent's scoped grant uses.
   */
  derivedCredentials?: {
    /**
     * ConnectionID is the granted connection.
     */
    connectionId: string;
    /**
     * Key names the connection's derived credential that matches the grant's scope.
     */
    key: string;
  }[];
  /**
   * Description is an optional human-readable description.
   */
  description?: string;
  /**
   * Env are plain environment variables projected into the agent container.
   *
   * Items: EnvVar is a plain name/value environment variable.
   */
  env?: {
    name: string;
    value: string;
  }[];
  /**
   * EnvironmentOf names the Agent that owns this one as an Environment: a
   * sandbox that runs software for others to open, with no harness, on its
   * owner's VM runner beside the owning Agent. Set at create, never changed;
   * the guest reads it as PLATFORM_ENVIRONMENT_OF.
   */
  environmentOf?: string;
  /**
   * GrantedConnectionIDs are the connection IDs granted to this agent.
   */
  grantedConnectionIds?: string[];
  /**
   * GrantedSecretIDs are the credential Secret IDs granted to this agent's
   * egress — intent written by the api-server. These live in spec rather
   * than a ConfigMap annotation, because they are reconciled by the
   * controller into the credential set mounted on the gateway.
   */
  grantedSecretIds?: string[];
  /**
   * Harness names the harness the agent image runs (claude-code, codex,
   * pi, bob, copilot, mock). One image serves every harness, and the agent reads
   * this as PLATFORM_HARNESS; empty leaves the image's own default.
   */
  harness?: string;
  /**
   * HibernationTimeout overrides the chart-wide idle timeout for this Agent: "0s" never hibernates, omitted inherits the default. A vm Agent reads the chart-wide vm idle timeout instead of the container one when it carries no override. The UI writes it (presented in minutes); the controller and api-server resolve the effective value.
   */
  hibernationTimeout?: string;
  /**
   * Image is the agent container image.
   */
  image: string;
  /**
   * ImagePullPolicy overrides the chart-wide default; empty = inherit.
   */
  imagePullPolicy?: string;
  /**
   * ImagePullSecretRef names a kubernetes.io/dockerconfigjson Secret the
   * controller reads to fetch the agent image from a private registry. The
   * image cache does the fetch for the runner, so the credential never enters
   * the machine. Unlike SecretRef it is never projected into the agent's
   * environment. When set it takes precedence over the install-wide default
   * pull secrets, which are retained as a fallback. It is used only for a
   * Secret carrying this Agent's owner label, or with no owner label, which
   * marks the install's own.
   */
  imagePullSecretRef?: string;
  /**
   * Init is an optional one-shot init script run before the agent starts.
   */
  init?: string;
  /**
   * L7Hosts are hosts promoted onto the gateway's TLS-terminating (L7)
   * interception chain without a credential, so path/method/port egress
   * rules are enforceable over HTTPS — the L4 catch-all sees only SNI.
   * Written by the api-server when such a rule exists for this agent;
   * per-agent grain so a rule on one agent never reshapes a sibling's
   * gateway. Run executors inherit the parent agent's L7Hosts (the parent owner
   * stays the egress policy authority for foreign turns).
   *
   * The item pattern is a hard boundary: each entry is interpolated into
   * the gateway's Envoy bootstrap (an unescaped `text/template` field)
   * and into cert-manager SANs, so admission rejects anything that isn't
   * a DNS hostname (optionally a `*.` wildcard) — no quotes, whitespace,
   * or YAML metacharacters can reach the rendered config. maxItems caps
   * the leaf SAN list a single agent can demand.
   *
   * @maxItems 256
   */
  l7Hosts?: string[];
  /**
   * LinkFrom names the Agent that launched this one: an Environment's owning
   * Agent, or the driver of a sub-agent made through an Invocation. Set at
   * create, never changed; the machine carries it as PLATFORM_LINK_FROM. It
   * admits no link: a link between machines opens only on a ticket the
   * api-server gives after its access decision.
   */
  linkFrom?: string;
  /**
   * Mounts declares the agent's volumes; a persisted mount becomes a PVC.
   *
   * Items: Mount declares a volume mounted into the agent container.
   */
  mounts?: {
    /**
     * Path is the absolute mount path inside the container.
     */
    path: string;
    /**
     * Persist marks the mount as backed by a retained PVC rather than an
     * emptyDir that dies with the pod.
     */
    persist: boolean;
    /**
     * Size is an optional K8s resource Quantity (e.g. "2Gi") for a persisted
     * mount's PVC. Empty falls back to StorageSize, then the chart default.
     * Ignored when Persist is false.
     */
    size?: string;
  }[];
  /**
   * Name is an optional human-readable name.
   */
  name?: string;
  /**
   * NodeSelector overrides the chart-wide node selector; empty = inherit.
   * Container backend only — rejected on the vm backend, whose machine is
   * placed with its owner's VM runner.
   */
  nodeSelector?: {
    [k: string]: string;
  };
  /**
   * RequireConnectionAddress tells the platform to offer the agent a browser
   * panel, which only such an agent has. It does not change what the gateway
   * injects: a Connection's credential is added only to a request that names
   * that Connection, by its token placeholder or its path prefix, on every
   * agent, so a request that names none goes upstream with the credential it
   * already carries.
   */
  requireConnectionAddress?: boolean;
  /**
   * Resources are the agent container's resource requests and limits.
   */
  resources?: {
    limits?: {
      [k: string]: string;
    };
    requests?: {
      [k: string]: string;
    };
  };
  /**
   * RuntimeClassName overrides the chart-wide runtime class; empty = inherit.
   * Selects among *container* runtimes only — rejected on the vm backend.
   */
  runtimeClassName?: string;
  /**
   * SecretRef names a K8s Secret whose keys are envFrom-projected into the
   * agent container (operator-supplied envs).
   */
  secretRef?: string;
  /**
   * StorageClass pins the storage class this Agent's workspace volumes
   * provision on, and the destination its storage migration targets — an
   * Agent pinned to the class its workspaces already sit on is exempt from
   * a fleet-wide drain. Empty inherits the install-wide class. A pinned
   * Agent bypasses the warm PVC pool unless the pool provisions exactly
   * this class.
   */
  storageClass?: string;
  /**
   * StorageSize overrides the chart-wide default PVC size; empty = inherit.
   */
  storageSize?: string;
  /**
   * TelemetryAttributionID is the agent id stamped as the trusted telemetry
   * attribution (`x-platform-agent-id`) instead of this agent's own id. Set
   * by the api-server for Invocation targets to their root Driver, so a
   * target's spend credits the agent that drove it rather than the
   * short-lived target. When set, the gateway also stamps
   * `x-platform-invocation-id` with this agent's own id, keeping child rows
   * distinguishable after their attribution is merged. Never user-settable —
   * a user-supplied value would forge attribution onto an agent the caller
   * does not drive; it is service-only input, like the pre-minted id.
   */
  telemetryAttributionId?: string;
  /**
   * WebSearchControl makes the agent's gateway read the whole body of every
   * request on a model-provider chain and send it to the ext_authz check, so
   * a Messages API request that declares a native web search tool is held
   * for the owner's approval. A body larger than the gateway reads is
   * refused rather than passed. Off, the gateway reads no body.
   */
  webSearchControl?: boolean;
  /**
   * WhispersOff stops people in the conversations the agent is connected to from whispering to it privately; unset means whispers are on.
   */
  whispersOff?: boolean;
}
