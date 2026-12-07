import type { WakeFailureCause } from "../../agents/index.js";

export function wakeFailureUserCopy(c: WakeFailureCause): string {
  switch (c.kind) {
    case "not-found":
      return "This agent no longer exists — it may have been deleted.";
    case "hibernated-not-scaled":
      return (
        "The agent couldn't be woken — the platform never started it. " +
        "Try again; if this keeps happening, contact an admin."
      );
    case "over-budget":
      return (
        "This agent can't start right now: its owner's agents are using all " +
        "the room they have. It may start by itself once room frees up; if it " +
        "doesn't, contact its owner."
      );
    case "agent-start-failed":
      switch (c.terminationReason) {
        case "ImagePullFailure":
        case "InvalidImageName":
          return (
            "This agent failed to start: its image can't be pulled " +
            "(check the image name and registry credential). " +
            "Check the agent's settings or contact its owner."
          );
        case "OutOfMemory":
          return (
            "This agent failed to start: it ran out of memory. " +
            "Check the agent's settings or contact its owner."
          );
        case "HomeVolumeFull":
          return (
            "This agent failed to start: its storage is full. " +
            "Contact its owner — it needs files deleted or more storage."
          );
        case "MachineImageUnavailable":
          return (
            "This agent failed to start: its image isn't available. " +
            "Check the agent's settings or contact its owner."
          );
        case "MachineImageCacheUnreachable":
          return (
            "This agent failed to start: the server that runs its owner's " +
            "agents can't reach its image cache. Ask an admin to check the " +
            "server's image cache."
          );
        case "MachineBootFailed":
          return (
            "This agent failed to start: its VM didn't boot. " +
            "Check the agent's settings or contact its owner."
          );
        case "MachineStorageFull":
          return (
            "This agent can't start right now: its owner's agents have run " +
            "out of storage. Contact its owner."
          );
        case "MachineImageCacheFull":
          return (
            "This agent can't start right now: the server that runs its " +
            "owner's agents has no room left in its image cache. Ask an admin " +
            "to check that server."
          );
        case "MachineOutOfPorts":
          return (
            "This agent can't start right now: the server that runs its " +
            "owner's agents has every port its agents may use taken. Tell an " +
            "admin."
          );
        case "MachineRunnerUnschedulable":
          return (
            "This agent failed to start: no server can run it right now. " +
            "Tell an admin."
          );
        case "MachineRunnerNodeLost":
          return (
            "This agent can't start right now: the server running its owner's " +
            "agents is down. Tell an admin."
          );
        case "MachineAllocationUnreadable":
          return (
            "This agent can't start right now: the server running its owner's " +
            "agents has not reported how much memory it gave them. Tell an " +
            "admin."
          );
        case "RunnerOutOfMemory":
          return (
            "This agent restarted: its owner's agents ran out of memory " +
            "together. Contact its owner — deleting an agent no longer in " +
            "use frees memory."
          );
        default:
          return (
            "This agent failed to start: it crashed while starting. " +
            "Check the agent's settings or contact its owner."
          );
      }
    case "reconcile-error":
      return (
        "This agent failed to start: its configuration couldn't be " +
        "applied. Check the agent's settings or contact its owner."
      );
    case "agent-not-ready":
      return "The agent is still warming up — give it a minute and try again.";
    case "gateway-not-ready":
      return (
        "The agent is still warming up (its network gateway is starting) — " +
        "give it a minute and try again."
      );
    case "gateway-pod-failed":
      switch (c.gatewayReason) {
        case "StuckOnSupersededRevision":
          return (
            "This agent can't reach the network: its gateway is stuck on an " +
            "outdated configuration. The platform is replacing it — try again " +
            "shortly, and tell an admin if this keeps happening."
          );
        case "ImagePullFailure":
        case "InvalidImageName":
          return (
            "This agent can't reach the network: its gateway image can't be " +
            "pulled. Check the agent's settings or contact its owner."
          );
        case "OutOfMemory":
          return (
            "This agent can't reach the network: its gateway ran out of " +
            "memory. Check the agent's settings or contact its owner."
          );
        default:
          return (
            "This agent can't reach the network: its gateway crashed while " +
            "starting. Check the agent's settings or contact its owner."
          );
      }
    case "unknown":
      return "The agent didn't become ready in time — try again in a minute.";
  }
}
