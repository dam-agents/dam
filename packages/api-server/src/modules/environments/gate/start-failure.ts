import { match } from "ts-pattern";
import {
  isAgentStoppedError,
  isAgentWakeTimeoutError,
} from "../../agents/index.js";

const MACHINE_FAILURES = new Map(
  Object.entries({
    OutOfMemory: "The App's machine ran out of memory.",
    RunnerOutOfMemory:
      "The machines sharing the App's server ran out of memory.",
    HomeVolumeFull: "The App's storage is full.",
    MachineStorageFull:
      "There is not enough storage to start the App's machine.",
    ImagePullFailure: "The App's machine image could not be downloaded.",
    InvalidImageName: "The App's machine image reference is invalid.",
    MachineImageUnavailable: "The App's machine image is not available.",
    MachineImageCacheUnreachable:
      "The server cannot reach its machine image cache.",
    MachineImageCacheFull: "The server's machine image cache is full.",
    MachineBootFailed: "The App's machine failed to boot.",
    MachineRunnerUnschedulable:
      "No server has room to run the App's machine right now.",
    MachineRunnerNodeLost:
      "The server running the App's machine is unavailable.",
    MachineAllocationUnreadable:
      "The server has not reported the App's memory allocation.",
    MachineOutOfPorts: "The server has no free ports for the App's machine.",
  }),
);

// UNIT_BOUNDARY_DESCRIPTION: a startup failure an admitted App visitor may read. Only known causes become explanations; raw errors and controller messages can contain private infrastructure details.
export function describeAppStartFailure(error: unknown): string {
  if (isAgentStoppedError(error))
    return error.disabled
      ? "This App is disabled. Its owner must enable it before it can start."
      : "This App is stopped. Try again in a moment, or ask its owner to wake it.";
  if (!isAgentWakeTimeoutError(error))
    return "The App could not be started. Try again, or ask the person who sent you the link for help.";

  const reason = match(error.failure)
    .with({ kind: "not-found" }, () => "The App's machine no longer exists.")
    .with(
      { kind: "over-budget" },
      () => "Starting this App would exceed its owner's compute budget.",
    )
    .with(
      { kind: "hibernated-not-scaled" },
      () => "The platform did not wake the App's machine.",
    )
    .with(
      { kind: "agent-start-failed" },
      ({ terminationReason }) =>
        MACHINE_FAILURES.get(terminationReason) ??
        "The App's machine failed to start.",
    )
    .with(
      { kind: "agent-not-ready" },
      () => "The App's machine did not become ready in time.",
    )
    .with(
      { kind: "gateway-not-ready" },
      () => "The App's network gateway did not become ready in time.",
    )
    .with(
      { kind: "gateway-pod-failed" },
      () => "The App's network gateway failed to start.",
    )
    .with(
      { kind: "reconcile-error" },
      () => "The platform could not apply the App's configuration.",
    )
    .with(
      { kind: "unknown" },
      () => "The App did not become ready in time. No cause was reported.",
    )
    .exhaustive();
  return `${reason} Ask the person who sent you the link for help.`;
}
