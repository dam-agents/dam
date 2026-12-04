import {
  editorEmailOf,
  type AgentPermission,
  type AgentTarget,
  type ApiContext,
  type UserIdentity,
} from "api-server-api";
import { securityLog } from "../../../core/security-log.js";
import type { TargetAgents } from "./agent-target.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The request's answer to an act on one Agent.
 * A caller bound to some Agents, such as an API key, is refused when a record
 * the input names belongs to an Agent outside its binding, and otherwise runs
 * bound to the Agents the input names. A caller who reaches every Agent and
 * is no Agent Editor of the Agent keeps their own context, so nothing changes
 * for owners or strangers: the owner-scoped services answer them. An editor
 * holding the permission, and any permission the target's records need, gets
 * a context made for the Agent's owner, bound to that one Agent and naming
 * the editor as the person acting. Each change an editor makes, and each
 * refusal, is an audit record naming the editor, the owner and the
 * procedure. A permission of null asks no editor check.
 */
export function createActOnAgent(deps: {
  user: UserIdentity;
  self: () => ApiContext;
  agentOfTarget: (target: AgentTarget) => Promise<TargetAgents>;
  editorStanding: (
    agentId: string,
    caller: { sub: string; editorEmail: string },
  ) => Promise<{ ownerSub: string; permissions: AgentPermission[] } | null>;
  contextFor: (identity: UserIdentity) => ApiContext;
}): ApiContext["actOnAgent"] {
  return async (target, permission, call) => {
    const asCaller = { ok: true as const, ctx: deps.self() };
    const binding = deps.user.agentIds;
    if (binding !== "*") {
      const { agentIds } = await deps.agentOfTarget(target);
      const outside = agentIds.find((id) => !binding.includes(id));
      if (outside !== undefined)
        return {
          ok: false,
          error: "Forbidden",
          lacks: "reach",
          agentId: outside,
        };
      if (agentIds.length === 0 || agentIds.length === binding.length)
        return asCaller;
      return {
        ok: true,
        ctx: deps.contextFor({ ...deps.user, agentIds }),
      };
    }
    const editorEmail = editorEmailOf(deps.user);
    if (permission === null || editorEmail === null) return asCaller;
    const resolved = (await deps.agentOfTarget(target)).one;
    if (resolved === null) return asCaller;
    const { agentId } = resolved;
    const standing = await deps.editorStanding(agentId, {
      sub: deps.user.sub,
      editorEmail,
    });
    if (!standing) return asCaller;
    const required = [...new Set([permission, ...resolved.needs])];
    const allowed = required.every((p) => standing.permissions.includes(p));
    if (call.mutation || !allowed)
      securityLog(allowed ? "info" : "warn", "agent.editor_act", {
        category: "authz",
        actor: deps.user.sub,
        actorKind: "user",
        agentId,
        result: allowed ? "success" : "failure",
        decision: allowed ? "allow" : "deny",
        detail: {
          ownerSub: standing.ownerSub,
          permission: required.join(","),
          procedure: call.path,
        },
      });
    if (!allowed) return { ok: false, error: "Forbidden", lacks: "permission" };
    return {
      ok: true,
      ctx: deps.contextFor({
        sub: standing.ownerSub,
        preferredUsername: standing.ownerSub,
        scopes: deps.user.scopes,
        agentIds: [agentId],
        actingEditor: deps.user.sub,
        actingEditorEmail: editorEmail,
      }),
    };
  };
}
