import {
  agentKeyHolds,
  editorEmailOf,
  holds,
  type AgentTarget,
  type ApiContext,
  type Scope,
  type UserIdentity,
} from "api-server-api";
import { securityLog } from "../../../core/security-log.js";
import type { TargetAgents } from "./agent-target.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The request's answer to an act on one Agent,
 * for the scope the procedure needs. An Agent key is answered by its two
 * lists alone: for its own Agent the list `itself`, for a sub-agent that
 * belongs to its Agent the list `subAgents`, and for any other Agent a
 * refusal; it then runs bound to the Agents the input names, and to no Agent
 * at all when the input names a record that does not exist. A person or an
 * owner key who is no Agent Editor of the Agent keeps their own context, so
 * nothing changes for owners or strangers: the owner-scoped services answer
 * them. An editor is answered by the one list every editor holds, with the
 * same `holds` as any caller. Holding the scope the procedure needs, and any
 * scope the target's records need, they get a context made for the Agent's
 * owner, bound to that one Agent and naming the editor as the person acting.
 * Not holding one, they are refused before any service runs. Each change an
 * editor makes, and each refusal, is an audit record naming the editor, the
 * owner and the procedure. Reading the Agent itself is never done as its
 * owner: the agents service shows a Shared Agent to its editors as
 * themselves, with the editor's own view of it.
 */
const SEEN_AS_ONESELF: Scope = "agent:read";

export function createActOnAgent(deps: {
  user: UserIdentity;
  self: () => ApiContext;
  agentOfTarget: (target: AgentTarget) => Promise<TargetAgents>;
  editorStanding: (
    agentId: string,
    caller: { sub: string; editorEmail: string },
  ) => Promise<{ ownerSub: string; scopes: readonly Scope[] } | null>;
  contextFor: (identity: UserIdentity) => ApiContext;
  subAgentParent: (agentId: string) => Promise<string | null>;
}): ApiContext["actOnAgent"] {
  return async (target, needs, call) => {
    const asCaller = { ok: true as const, ctx: deps.self() };
    const holder = deps.user.holder;
    if (holder.kind === "agentKey") {
      const { agentIds } = await deps.agentOfTarget(target);
      for (const agentId of agentIds) {
        const list =
          agentId === holder.agentId
            ? "itself"
            : (await deps.subAgentParent(agentId)) === holder.agentId
              ? "subAgents"
              : undefined;
        if (list === undefined)
          return { ok: false, error: "Forbidden", lacks: "agent", agentId };
        if (
          !agentKeyHolds(
            holder[list],
            list,
            needs,
            call.mutation ? "mutation" : "query",
          )
        )
          return { ok: false, error: "Forbidden", lacks: "scope" };
      }
      return { ok: true, ctx: deps.contextFor({ ...deps.user, agentIds }) };
    }
    const editorEmail = editorEmailOf(deps.user);
    if (editorEmail === null || needs === SEEN_AS_ONESELF) return asCaller;
    const resolved = (await deps.agentOfTarget(target)).one;
    if (resolved === null) return asCaller;
    const { agentId } = resolved;
    const standing = await deps.editorStanding(agentId, {
      sub: deps.user.sub,
      editorEmail,
    });
    if (!standing) return asCaller;
    const required = [...new Set([needs, ...resolved.needs])];
    const allowed = required.every((scope) => holds(standing.scopes, scope));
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
          scope: required.join(","),
          procedure: call.path,
        },
      });
    if (!allowed)
      return { ok: false, error: "Forbidden", lacks: "editorScope" };
    return {
      ok: true,
      ctx: deps.contextFor({
        sub: standing.ownerSub,
        preferredUsername: standing.ownerSub,
        holder: { kind: "person" },
        agentIds: [agentId],
        actingEditor: deps.user.sub,
        actingEditorEmail: editorEmail,
      }),
    };
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: The context a call across Agents runs in. An Agent key runs bound to the Agents it holds the scope on: its own Agent when the list `itself` holds it, and the sub-agents that belong to its Agent when the list `subAgents` does. A person and an owner key keep their own context, across all of the owner's Agents. */
export function createAcrossAgents(deps: {
  user: UserIdentity;
  self: () => ApiContext;
  contextFor: (identity: UserIdentity) => ApiContext;
  subAgentsOf: (agentId: string) => Promise<string[]>;
}): ApiContext["acrossAgents"] {
  return async (needs, call) => {
    const holder = deps.user.holder;
    if (holder.kind !== "agentKey") return deps.self();
    const agentIds = [
      ...(agentKeyHolds(holder.itself, "itself", needs, call)
        ? [holder.agentId]
        : []),
      ...(agentKeyHolds(holder.subAgents, "subAgents", needs, call)
        ? await deps.subAgentsOf(holder.agentId)
        : []),
    ];
    return deps.contextFor({ ...deps.user, agentIds });
  };
}
