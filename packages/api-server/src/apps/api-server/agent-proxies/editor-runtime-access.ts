import {
  editorEmailOf,
  holds,
  type Scope,
  type UserIdentity,
} from "api-server-api";
import { securityLog } from "../../../core/security-log.js";

const RUNTIME_PROCEDURES: ReadonlyMap<string, Scope> = new Map([
  ["harnessConfig.current", "settings:read"],
  ["harnessConfig.models", "settings:read"],
  ["harnessConfig.watch", "settings:read"],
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

const RUNTIME_NAMESPACES: ReadonlyMap<string, Scope> = new Map([
  ["files", "sessions:manage"],
  ["browser", "sessions:manage"],
  ["changes", "sessions:manage"],
]);

const PROCEDURE_PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;

export interface EditorStanding {
  ownerSub: string;
  scopes: readonly Scope[];
}

export type EditorStandingOf = (
  agentId: string,
  caller: { sub: string; editorEmail: string },
) => Promise<EditorStanding | null>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Which calls an Agent Editor may make to a Shared
 * Agent's own runtime, over HTTP and over the runtime's tRPC socket. The
 * runtime's procedures are not in the platform's record, so each one an
 * editor may ever reach names here the scope it needs: the session screen and
 * its side panels (files, browser, changes, running processes) need
 * `sessions:manage`, the live model settings need `settings:read`, the list of
 * what runs in the background needs `backgroundWork:read`, and startup items
 * and a pending restart need `lifecycle:manage`. The editor is answered by the
 * list every editor holds. A procedure not on the map stays with the owner: SSH keys, publishing and the platform's own
 * calls. A path with any character a procedure name cannot have is refused,
 * so a percent-escaped comma cannot hide a second procedure from this check
 * when tRPC decodes the path. A change an editor makes is an audit record
 * naming them.
 */
export function editorMayCall(scopes: readonly Scope[], path: string): boolean {
  if (!PROCEDURE_PATH.test(path)) return false;
  const needs =
    RUNTIME_PROCEDURES.get(path) ??
    RUNTIME_NAMESPACES.get(path.split(".")[0] ?? "");
  return needs !== undefined && holds(scopes, needs);
}

export function auditEditorRuntimeCall(
  editorSub: string,
  agentId: string,
  ownerSub: string,
  procedure: string,
): void {
  securityLog("info", "agent.editor_act", {
    category: "authz",
    actor: editorSub,
    actorKind: "user",
    agentId,
    result: "success",
    decision: "allow",
    detail: { ownerSub, procedure },
  });
}

export type EditorRuntimeAccess = (
  agentId: string,
  user: UserIdentity,
  call: { paths: readonly string[]; mutation: boolean },
) => Promise<boolean>;

export function createEditorRuntimeAccess(deps: {
  editorStanding: EditorStandingOf;
}): EditorRuntimeAccess {
  return async (agentId, user, { paths, mutation }) => {
    const editorEmail = editorEmailOf(user);
    if (editorEmail === null || paths.length === 0) return false;
    const standing = await deps.editorStanding(agentId, {
      sub: user.sub,
      editorEmail,
    });
    if (!standing) return false;
    if (!paths.every((path) => editorMayCall(standing.scopes, path)))
      return false;
    if (mutation)
      auditEditorRuntimeCall(
        user.sub,
        agentId,
        standing.ownerSub,
        paths.join(","),
      );
    return true;
  };
}
