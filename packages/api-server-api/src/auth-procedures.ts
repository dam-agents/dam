import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import { AGENT_KEY_NOT_HERE, procedureAnAgentKeyMayCall, t } from "./trpc.js";
import type { ApiContext } from "./context.js";
import type { AgentTarget } from "./modules/agents/permissions.js";
import { agentKeyHolds, holds, SCOPES, type Scope } from "./scopes.js";

const SIGNED_IN_ONLY = "This needs a person signed in, not an API key.";
const OPERATOR_ONLY = "This needs the platform operator role.";

type Caller = ApiContext["user"];

/* UNIT_BOUNDARY_DESCRIPTION: where a procedure applies: on the one Agent its input names, across the caller's Agents, or on the owner's account. */
export type ScopeOn = "agent" | "across" | "account";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a caller lacks for a scope, before any
 * input is read; null when nothing is lacking. This is the one place every
 * procedure's caller is answered. A scope kept for the signed-in owner is
 * never a key's, and one kept for an operator is a signed-in operator's
 * alone. A person holds every other scope. An owner key holds its scopes.
 *
 * An Agent key is asked here whether it could ever make the call: never on
 * the account, and on an Agent only when one of its two lists answers through
 * `agentKeyHolds`, where the table's word for that list comes first. Which
 * Agent the call names, and so which one list answers, is asked once the
 * input is read (`createActOnAgent`, `createAcrossAgents`), through the same
 * function. Asking here first refuses a caller before its input is read.
 */
function lacks(
  user: Caller,
  needs: Scope,
  on: ScopeOn,
  call: "query" | "mutation" | "subscription",
): string | null {
  const { heldBy } = SCOPES[needs];
  const holder = user.holder;
  if (holder.kind === "person")
    return heldBy === "operator" && user.isOperator !== true
      ? OPERATOR_ONLY
      : null;
  if (heldBy === "person") return SIGNED_IN_ONLY;
  if (heldBy === "operator") return OPERATOR_ONLY;
  if (holder.kind === "ownerKey")
    return holds(holder.scopes, needs)
      ? null
      : `This key does not hold ${needs}.`;
  if (on === "account") return AGENT_KEY_NOT_HERE;
  if (
    agentKeyHolds(holder.itself, "itself", needs, call) ||
    agentKeyHolds(holder.subAgents, "subAgents", needs, call)
  )
    return null;
  return SCOPES[needs].agentKey === "never"
    ? `An agent's key never holds ${needs}.`
    : `This agent's key does not hold ${needs}.`;
}

function mayAsk(needs: Scope, on: ScopeOn) {
  return t.middleware(({ ctx, type, next }) => {
    const lacking = lacks(ctx.user, needs, on, type);
    if (lacking !== null)
      throw new TRPCError({ code: "FORBIDDEN", message: lacking });
    return next();
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure on the owner's account, which names the one scope it needs. A person and an owner key are answered by that scope. An Agent key never makes such a call, so the procedure starts from `t.procedure`, which refuses it. */
export function onAccount(rule: { needs: Scope }) {
  return t.procedure
    .use(mayAsk(rule.needs, "account"))
    .meta({ needs: rule.needs, on: "account" });
}

export function agentTarget(agentId: string | undefined): AgentTarget | null {
  return agentId === undefined ? null : { kind: "agent", agentId };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A procedure that acts on one Agent, declared in
 * one place: the scope it needs, its input, and which Agent the input names.
 * The checks are built here from those three and from nothing else. Before
 * the input is read, a caller who may never make the call is refused. Then
 * the request's own check answers for the Agent the input names. An Agent key
 * is refused an Agent that is neither its own nor a sub-agent of it, and a
 * scope its list for that Agent does not hold, and runs bound to the Agents
 * the input names. An Agent Editor who holds the scope's Agent Permission
 * runs in the owner's context, bound to that one Agent, because the Agent
 * runs on its owner's budget, connections and skill library; an editor
 * without it is refused, and where the scope names no permission an editor is
 * answered as any other caller. A person and an owner key run as themselves,
 * so the services' own owner checks answer them. A target of null means the
 * input names no Agent: the procedure then runs across the caller's Agents.
 * An Agent key is refused there, whatever it holds: a call that names no
 * Agent reads or changes something of the owner's account, such as the
 * owner's profiles or the owner's own spend limit.
 */
export function actsOnAgent<TSchema extends z.ZodType>(rule: {
  needs: Scope;
  input: TSchema;
  target: (input: z.output<TSchema>) => AgentTarget | null;
}) {
  return procedureAnAgentKeyMayCall
    .use(mayAsk(rule.needs, "agent"))
    .meta({ needs: rule.needs, on: "agent" })
    .input(rule.input)
    .use(async ({ ctx, input, path, type, next }) => {
      const target = rule.target(input as z.output<TSchema>);
      if (target === null) {
        if (ctx.user.holder.kind === "agentKey")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: AGENT_KEY_NOT_HERE,
          });
        const narrowed = await ctx.acrossAgents(rule.needs, type);
        return narrowed === ctx ? next() : next({ ctx: narrowed });
      }
      const acting = await ctx.actOnAgent(target, rule.needs, {
        path,
        mutation: type === "mutation",
      });
      if (!acting.ok)
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            acting.lacks === "agent"
              ? `This agent's key acts on its own agent and its sub-agents, not on agent ${acting.agentId}.`
              : acting.lacks === "scope"
                ? `This agent's key does not hold ${rule.needs} there.`
                : "Only the agent's owner can do this.",
        });
      return acting.ctx === ctx ? next() : next({ ctx: acting.ctx });
    });
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure that reads or acts across the caller's Agents and names the scope it needs on each. A person and an owner key are answered by that scope and run across all of the owner's Agents. An Agent key runs bound to the Agents it holds the scope on: its own, its sub-agents, or both. */
export function acrossAgents(rule: { needs: Scope }) {
  return procedureAnAgentKeyMayCall
    .use(mayAsk(rule.needs, "across"))
    .meta({ needs: rule.needs, on: "across" })
    .use(async ({ ctx, type, next }) => {
      const narrowed = await ctx.acrossAgents(rule.needs, type);
      return narrowed === ctx ? next() : next({ ctx: narrowed });
    });
}
