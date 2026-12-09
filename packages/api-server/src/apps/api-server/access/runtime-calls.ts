import type { Permission } from "api-server-api";

const RUNTIME_PROCEDURES: ReadonlyMap<string, Permission> = new Map([
  ["harnessConfig.current", "harnessConfig:read"],
  ["harnessConfig.models", "harnessConfig:read"],
  ["harnessConfig.watch", "harnessConfig:read"],
  ["processes.list", "backgroundWork:read"],
  ["processes.watch", "sessions:manage"],
  ["processes.output", "sessions:manage"],
  ["processes.stop", "sessions:manage"],
  ["processes.setKeep", "sessions:manage"],
  ["processes.applyPendingRestart", "lifecycle:manage"],
  ["processes.restartStartupItem", "lifecycle:manage"],
  ["processes.stopStartupItem", "lifecycle:manage"],
  ["processes.setStartupItemEnabled", "lifecycle:manage"],
  ["processes.removeStartupItem", "lifecycle:manage"],
  ["sessions.list", "sessions:manage"],
  ["sessions.history", "sessions:manage"],
  ["sessions.setTitle", "sessions:manage"],
  ["sessions.watch", "sessions:manage"],
]);

const RUNTIME_NAMESPACES: ReadonlyMap<string, Permission> = new Map([
  ["files", "sessions:manage"],
  ["browser", "sessions:manage"],
  ["changes", "sessions:manage"],
]);

const PROCEDURE_PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The permission each procedure of an Agent's own
 * runtime needs, over HTTP and over the runtime's socket alike. The runtime's
 * procedures are not the platform's, so they are named here: the session
 * screen and its side panels (files, browser, changes, the processes it
 * runs) need `sessions:manage`, the live model settings `harnessConfig:read`,
 * the list of what runs in the background `backgroundWork:read`, and startup
 * items and a pending restart `lifecycle:manage`. Any other procedure, such as
 * skill writes or publishing, needs `terminal:manage`, since a terminal already
 * controls everything in the Agent. A path with any character a procedure
 * name cannot have is no procedure at all and is refused, so a
 * percent-escaped comma cannot hide a second procedure when tRPC decodes it.
 */
export function runtimePermissionOf(path: string): Permission | null {
  if (!PROCEDURE_PATH.test(path)) return null;
  return (
    RUNTIME_PROCEDURES.get(path) ??
    RUNTIME_NAMESPACES.get(path.split(".")[0] ?? "") ??
    "terminal:manage"
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: every permission a runtime procedure can need, for a socket to learn once which of them its caller holds. */
export const RUNTIME_PERMISSIONS: readonly Permission[] = [
  ...new Set([
    ...RUNTIME_PROCEDURES.values(),
    ...RUNTIME_NAMESPACES.values(),
    "terminal:manage" as const,
  ]),
];

/* UNIT_BOUNDARY_DESCRIPTION: what one call to an Agent's runtime needs, a batch of procedures included: reaching the runtime at all is using the Agent's sessions, so `sessions:manage` always, and each procedure's own permission besides. Null when a path is no procedure name. */
export function runtimeCallNeeds(
  paths: readonly string[],
): ReadonlySet<Permission> | null {
  const needs = new Set<Permission>(["sessions:manage"]);
  for (const path of paths) {
    const permission = runtimePermissionOf(path);
    if (permission === null) return null;
    needs.add(permission);
  }
  return needs;
}
