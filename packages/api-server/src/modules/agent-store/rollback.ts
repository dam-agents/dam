import type { KubeObject } from "../agents/infrastructure/k8s.js";
import type { InstallIdentity } from "./absorb.js";
import { installMatches } from "./absorb.js";

export type RollbackVerdict =
  | { action: "noop"; reason: string }
  | { action: "refuse"; reason: string }
  | { action: "restore" };

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a rollback may do to a cluster, decided before
 * it touches anything.
 *
 * The command is run by a person under pressure, sometimes twice, sometimes
 * against the wrong database. An empty store is not a fleet that vanished: it is
 * a database that was never absorbed, another install's database, or a rollback
 * that already finished — and in the first two cases the only safe action is
 * none. So the stamp and the cluster's marker decide, the rows are never allowed
 * to translate into "delete every custom resource", and a rerun after a finished
 * rollback is a no-op.
 */
export function rollbackVerdict(input: {
  absorbedAt: Date | null;
  markerStore: string | null;
  markerAbsorbedAt: string | null;
  markerContracted?: boolean;
  install: InstallIdentity | null;
  liveInstall: InstallIdentity;
  agentRows: number;
  liveAgents: number;
}): RollbackVerdict {
  if (input.absorbedAt === null) {
    if (input.markerStore === "postgres")
      return {
        action: "refuse",
        reason:
          "the cluster's marker says postgres but the database holds no absorb stamp: DATABASE_URL names another install's database, or the store was never absorbed",
      };
    return {
      action: "noop",
      reason:
        "the Agent store is not absorbed (or the rollback already finished); no custom resource is touched",
    };
  }
  // UNIT_BOUNDARY_DESCRIPTION: a missing marker with a stamp is the one window a killed rollback leaves (the marker is deleted before the rows), so it finishes rather than refuses; any other marker value is a cluster that was pinned without rolling back.
  if (input.markerStore === "postgres" && input.markerContracted === true)
    return {
      action: "refuse",
      reason:
        "the cluster's marker records a passed contract gate, and no rollback exists after the window closed: pin the switch release instead",
    };
  if (input.markerStore !== null && input.markerStore !== "postgres")
    return {
      action: "refuse",
      reason: `the cluster's marker says ${input.markerStore}, so this database is not the store the cluster serves`,
    };
  if (!installMatches(input.install, input.liveInstall))
    return {
      action: "refuse",
      reason: `this database was absorbed by another install (${input.install?.releaseName ?? "unknown"}/${input.install?.namespace ?? "unknown"} at ${input.install?.apiServer ?? "unknown"}), not by ${input.liveInstall.releaseName}/${input.liveInstall.namespace} at ${input.liveInstall.apiServer ?? "unknown"}: writing this cluster's resources from its rows would mix two installs. The identity includes the API server address the absorb used, so run the rollback in a pod in the cluster, not from a workstation`,
    };
  if (
    input.markerAbsorbedAt !== null &&
    input.markerAbsorbedAt !== input.absorbedAt.toISOString()
  )
    return {
      action: "refuse",
      reason: `the cluster's marker names an absorb at ${input.markerAbsorbedAt}, but this database was absorbed at ${input.absorbedAt.toISOString()}: the two are not the same store`,
    };
  if (input.agentRows === 0 && input.liveAgents > 0)
    return {
      action: "refuse",
      reason: `the store is absorbed but holds no Agent rows while ${input.liveAgents} Agent custom resource(s) are live: not a state a rollback can restore, and deleting every custom resource is what it must not do`,
    };
  return { action: "restore" };
}

export interface RestoreBody {
  body: Record<string, unknown>;
  status: Record<string, unknown> | undefined;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the object a rollback writes, whole.
 *
 * A merge patch keeps every field it omits, so a grant revoked, a host removed
 * or a flag turned off after the switch would come back with the value it had at
 * the switch — a restored credential the owner no longer grants. A replace
 * writes exactly what the rows hold, and keeps the fields the cluster owns: the
 * finalizers, the owner references and the version it read.
 */
export function restoreBody(input: {
  resource: { kind: string; resource: KubeObject };
  live: KubeObject | null;
  namespace: string;
}): RestoreBody {
  const body = JSON.parse(JSON.stringify(input.resource.resource)) as Record<
    string,
    unknown
  >;
  const metadata = (body.metadata ?? {}) as Record<string, unknown>;
  delete metadata.uid;
  delete metadata.generation;
  delete metadata.creationTimestamp;
  delete metadata.resourceVersion;
  metadata.namespace = input.namespace;
  if (input.live?.metadata) {
    const liveMeta = input.live.metadata as Record<string, unknown>;
    metadata.resourceVersion = liveMeta.resourceVersion;
    if (liveMeta.finalizers !== undefined)
      metadata.finalizers = liveMeta.finalizers;
    if (liveMeta.ownerReferences !== undefined)
      metadata.ownerReferences = liveMeta.ownerReferences;
  }
  const status = body.status as Record<string, unknown> | undefined;
  delete body.status;
  return { body, status };
}

export function statusBody(
  status: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (status === undefined) return undefined;
  const kept: Record<string, unknown> = {};
  for (const key of [
    "conditions",
    "observedGeneration",
    "agentPodRestarts",
    "agentPodRestartReason",
  ])
    if (status[key] !== undefined) kept[key] = status[key];
  return kept;
}

export function attestedDigestMatches(
  recorded: string | null | undefined,
  attested: string,
): boolean {
  return (
    typeof recorded === "string" &&
    recorded.toLowerCase() === attested.toLowerCase()
  );
}

export function snapshotMembership(
  documents: Array<{ kind: string; name: string; uid: string | null }>,
): Map<string, Map<string, string>> {
  const byKind = new Map<string, Map<string, string>>();
  for (const document of documents) {
    if (document.uid === null) continue;
    const byName = byKind.get(document.kind) ?? new Map<string, string>();
    byName.set(document.name, document.uid);
    byKind.set(document.kind, byName);
  }
  return byKind;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the custom resources a rollback removes: the ones
 * the absorb recorded and whose row is gone. A resource that was never absorbed
 * is left alone, so a wrong or stale snapshot can never delete a fleet, and a
 * budget removed in row mode stops existing when the previous release serves
 * again — the same rule for both kinds, or a removed override resurrects.
 */
export function absentAbsorbedResources(input: {
  kind: string;
  live: Array<{ name: string; uid: string | null }>;
  restored: Set<string>;
  membership: Map<string, Map<string, string>>;
}): string[] {
  const recorded =
    input.membership.get(input.kind) ?? new Map<string, string>();
  return input.live
    .filter((one) => one.name !== "" && !input.restored.has(one.name))
    .filter((one) => one.uid !== null && recorded.get(one.name) === one.uid)
    .map((one) => one.name);
}

export type RePointAction =
  { action: "repoint"; uid: string } | { action: "skip" } | { action: "throw" };

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the re-point does when the restored Agent has
 * no live object. A dry run creates nothing, so the missing uid is the run's own
 * doing and the child re-point is only reported; a real run that still lacks one
 * would orphan every child, so it refuses.
 */
export function rePointAction(input: {
  dryRun: boolean;
  liveUid: string | null;
}): RePointAction {
  if (input.liveUid !== null) return { action: "repoint", uid: input.liveUid };
  return input.dryRun ? { action: "skip" } : { action: "throw" };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the operator does once the rollback has run,
 * said in one place because the render is what enforces it: pinning the release
 * before the switch means `authority: crd`, and that release fails to render
 * while the acknowledgement the switch was given is still set. Clearing only the
 * freeze leaves an install that cannot deploy, discovered at the next render. A
 * dry run restores nothing and leaves the marker in place, so it says what it
 * would write and gives no last step: an operator who pinned the release after
 * it would crash-loop both components against a marker still saying postgres.
 */
export const describeRollback = (input: {
  dryRun: boolean;
  resources: number;
}): string =>
  input.dryRun
    ? `rollback checked: ${input.resources} resource(s) would be restored, and nothing is written; run it again without --dry-run`
    : `rollback complete: ${input.resources} resource(s) restored; pin the release before the switch with agentStore.authority=crd, and clear agentStore.frozen and agentStore.cutover.acknowledged when you deploy it; expect the composition to create no anchors in CR mode`;
