import { TerminationCode } from "api-server-api";
import { storageFullMessage } from "../../budgets/domain/vm-usage.js";
export type WakeFailureCause =
  | { kind: "not-found" }
  | { kind: "over-budget"; message: string }
  | { kind: "hibernated-not-scaled" }
  | { kind: "agent-start-failed"; terminationReason: string }
  | { kind: "agent-not-ready" }
  | { kind: "gateway-not-ready" }
  | { kind: "gateway-pod-failed"; gatewayReason: string }
  | { kind: "reconcile-error"; message: string; backoffExceeded: boolean }
  | { kind: "unknown" };

export interface WakeConditionsSnapshot {
  ready: boolean;
  hibernated: boolean;
  overBudget?: boolean;
  overBudgetMessage?: string;
  error?: string;
  reconciledReason?: string;
  podTerminationReason?: string;
  machineNotReadyReason?: string;
  gatewayPodReady?: boolean;
  gatewayPodNotReadyReason?: string;
}

export const MACHINE_FAILURE_REASONS: ReadonlySet<string> = new Set([
  TerminationCode.OutOfMemory,
  TerminationCode.HomeVolumeFull,
  TerminationCode.ImagePullFailure,
  TerminationCode.InvalidImageName,
  TerminationCode.ContainerTerminated,
  TerminationCode.MachineBootFailed,
  TerminationCode.MachineImageUnavailable,
  TerminationCode.MachineImageCacheUnreachable,
  TerminationCode.MachineRunnerUnschedulable,
  TerminationCode.MachineRunnerNodeLost,
  TerminationCode.MachineAllocationUnreadable,
  TerminationCode.RunnerOutOfMemory,
  TerminationCode.MachineStorageFull,
  TerminationCode.MachineImageCacheFull,
  TerminationCode.MachineOutOfPorts,
]);

export const GATEWAY_FAILURE_REASONS = new Set([
  ...MACHINE_FAILURE_REASONS,
  "StuckOnSupersededRevision",
]);
// UNIT_BOUNDARY_DESCRIPTION: the refusals of a vm machine's start that this wake will not outgrow: the owner's VM storage is full, the node's image cache has no room for the image, every port the runner offers is taken, the image cannot be pulled or unpacked, the runner cannot reach the node's image cache, the guest did not boot, the node holding the owner's runner is gone, or a node that has gone a minute without reporting what it granted the runner has had that published as the start's own diagnosis. A wake fails on one at once rather than at its timeout, the cache refusal and the named diagnosis with them: no wait of this wake's brings the machine up, and a node that starts reporting is met by the controller's retry and the next wake, not by this one's. An unschedulable runner is left out, because a node can free up or be added while the wake waits, and so is a grant still inside its first minute, which reads AwaitingAllocation. A pull or boot still in progress reads MachineNotReady, so it never matches on its own, while a retry already under way can carry the refusal of the attempt before it — which is what this set says, and what the wake fails on.
export const REFUSED_START_REASONS: ReadonlySet<string> = new Set([
  TerminationCode.MachineStorageFull,
  TerminationCode.MachineImageCacheFull,
  TerminationCode.MachineOutOfPorts,
  TerminationCode.MachineImageUnavailable,
  TerminationCode.MachineImageCacheUnreachable,
  TerminationCode.MachineBootFailed,
  TerminationCode.MachineRunnerNodeLost,
  TerminationCode.MachineAllocationUnreadable,
]);

// UNIT_BOUNDARY_DESCRIPTION: the refusals that come from the node a machine runs on rather than from the image it was asked to boot: the runner cannot reach the node's image cache service, or that cache has no room, or every port the runner offers is taken, so nothing about the image itself can be judged. An image update that meets one holds the upgrade and says so: moving the Agent back would convict an image that starts fine on every other node, and silently drop the upgrade the owner is waiting for.
export const NODE_FAULT_REASONS: ReadonlySet<string> = new Set([
  TerminationCode.MachineImageCacheUnreachable,
  TerminationCode.MachineImageCacheFull,
  TerminationCode.MachineOutOfPorts,
]);

export function classifyWakeFailure(
  s: WakeConditionsSnapshot | null,
): WakeFailureCause {
  if (s === null) return { kind: "not-found" };
  if (s.overBudget)
    return {
      kind: "over-budget",
      message:
        s.overBudgetMessage ||
        "starting this agent would exceed your compute budget — delete an agent you no longer use to free room",
    };
  if (s.hibernated) return { kind: "hibernated-not-scaled" };
  if (s.error !== undefined) {
    return {
      kind: "reconcile-error",
      message: s.error,
      backoffExceeded: s.reconciledReason === "BackoffLimitExceeded",
    };
  }
  if (
    s.machineNotReadyReason !== undefined &&
    MACHINE_FAILURE_REASONS.has(s.machineNotReadyReason)
  ) {
    return {
      kind: "agent-start-failed",
      terminationReason: s.machineNotReadyReason,
    };
  }
  if (s.machineNotReadyReason !== undefined) {
    return { kind: "agent-not-ready" };
  }
  if (s.gatewayPodReady === false) {
    if (
      s.gatewayPodNotReadyReason !== undefined &&
      GATEWAY_FAILURE_REASONS.has(s.gatewayPodNotReadyReason)
    ) {
      return {
        kind: "gateway-pod-failed",
        gatewayReason: s.gatewayPodNotReadyReason,
      };
    }
    return { kind: "gateway-not-ready" };
  }
  return { kind: "unknown" };
}

export function wakeFailureReasonToken(c: WakeFailureCause): string {
  switch (c.kind) {
    // UNIT_BOUNDARY_DESCRIPTION: a stored token and one a running client holds keep the historical pod wording they were recorded under; only the cause's own name changed.
    case "agent-start-failed":
      return `wake-timeout:agent-pod-failed:${c.terminationReason}`;
    case "agent-not-ready":
      return "wake-timeout:agent-pod-not-ready";
    case "gateway-pod-failed":
      return `wake-timeout:gateway-pod-failed:${c.gatewayReason}`;
    case "over-budget":
      return "wake-rejected:over-budget";
    default:
      return `wake-timeout:${c.kind}`;
  }
}

export function isTransientWakeFailure(c: WakeFailureCause): boolean {
  return (
    c.kind === "agent-not-ready" ||
    c.kind === "gateway-not-ready" ||
    c.kind === "unknown"
  );
}

export function describeWakeFailure(c: WakeFailureCause): string {
  switch (c.kind) {
    case "not-found":
      return "the agent no longer exists";
    case "over-budget":
      return c.message;
    case "hibernated-not-scaled":
      return "the platform didn't start it";
    case "agent-start-failed":
      switch (c.terminationReason) {
        case "OutOfMemory":
          return "the agent ran out of memory";
        case "HomeVolumeFull":
          return "the agent's storage is full";
        case "ImagePullFailure":
          return "the agent image cannot be pulled";
        case "InvalidImageName":
          return "the agent image reference is invalid";
        case "MachineImageUnavailable":
          return "the agent image is not available";
        case "MachineImageCacheUnreachable":
          return "the server running its owner's agents cannot reach its image cache — tell an admin";
        case "MachineBootFailed":
          return "its VM didn't boot";
        case "MachineRunnerUnschedulable":
          return "no server can run it right now — tell an admin";
        case "MachineRunnerNodeLost":
          return "the server running its owner's agents is down — tell an admin";
        case "MachineAllocationUnreadable":
          return "the server running its owner's agents has not reported how much memory it gave them — tell an admin";
        case "RunnerOutOfMemory":
          return "its owner's VM agents ran out of memory together and the ones that were running restarted — deleting an agent you no longer use frees memory";
        case "MachineStorageFull":
          return storageFullMessage();
        case "MachineImageCacheFull":
          return "the server running its owner's agents has no room left in its image cache — tell an admin";
        case "MachineOutOfPorts":
          return "the server running its owner's agents has every port its machines may use taken — tell an admin";
        default:
          return "the agent crashed while starting";
      }
    case "agent-not-ready":
      return "the agent is still starting";
    case "gateway-not-ready":
      return "the agent's gateway is still starting";
    case "gateway-pod-failed":
      switch (c.gatewayReason) {
        case "StuckOnSupersededRevision":
          return "the agent's gateway is stuck on an outdated configuration and has not been replaced yet";
        case "OutOfMemory":
          return "the agent's gateway ran out of memory";
        case "ImagePullFailure":
        case "InvalidImageName":
          return "the agent's gateway image cannot be pulled";
        default:
          return "the agent's gateway crashed while starting";
      }
    case "reconcile-error":
      return "the agent's configuration could not be applied";
    case "unknown":
      return "no failure cause was reported";
  }
}

export class AgentWakeTimeoutError extends Error {
  readonly agentId: string;
  readonly timeoutMs: number;
  readonly durationMs: number;
  readonly failure: WakeFailureCause;

  constructor(args: {
    agentId: string;
    timeoutMs: number;
    durationMs: number;
    failure: WakeFailureCause;
  }) {
    super(
      args.durationMs < args.timeoutMs || args.failure.kind === "over-budget"
        ? `agent ${args.agentId} was not started: ${describeWakeFailure(args.failure)}`
        : `agent ${args.agentId} did not become ready within ` +
            `${Math.round(args.timeoutMs / 1000)}s (${describeWakeFailure(args.failure)})`,
    );
    this.name = "AgentWakeTimeoutError";
    this.agentId = args.agentId;
    this.timeoutMs = args.timeoutMs;
    this.durationMs = args.durationMs;
    this.failure = args.failure;
  }
}

export function isAgentWakeTimeoutError(
  e: unknown,
): e is AgentWakeTimeoutError {
  return e instanceof AgentWakeTimeoutError;
}
