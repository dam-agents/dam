import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import { procedureAnAgentKeyMayCall, t } from "./trpc.js";
import type { ApiContext } from "./context.js";
import {
  ACTIONS_ON_AGENT,
  holdsAction,
  type ActionOnAgent,
} from "./modules/agents/actions-on-agent.js";
import type { AgentTarget } from "./modules/agents/permissions.js";
import { AGENT_SCOPES, CREDENTIAL_SCOPES } from "./modules/api-keys/schemas.js";
import type { Scope } from "./modules/api-keys/types.js";

const EVERY_AGENT_ONLY =
  "this operation spans all of the owner's agents and requires an unrestricted (wildcard) principal; agent-bound API keys are refused.";
const SIGNED_IN_ONLY = "This needs a person signed in, not an API key.";

type Caller = ApiContext["user"];

function lacksScope(user: Caller, scopes: readonly Scope[]): string | null {
  return scopes.some((s) => user.scopes.includes(s))
    ? null
    : `Requires one of: ${scopes.join(", ")}`;
}

function lacksEveryAgent(user: Caller): string | null {
  return user.agentIds === "*" ? null : EVERY_AGENT_ONLY;
}

function refuse(lacks: string | null): void {
  if (lacks !== null)
    throw new TRPCError({ code: "FORBIDDEN", message: lacks });
}

function requireScope(...scopes: readonly Scope[]) {
  return t.middleware(({ ctx, next }) => {
    refuse(lacksScope(ctx.user, scopes));
    return next();
  });
}

export const requireWildcardBinding = t.middleware(({ ctx, next }) => {
  refuse(lacksEveryAgent(ctx.user));
  return next();
});

/* UNIT_BOUNDARY_DESCRIPTION: a read that a key bound to some Agents may make, because it reads only those Agents, or data of the install that is about no Agent. The procedure itself limits what it reads to the key's binding; nothing here does. A read that cannot say that is a readOwnerProcedure. */
export const readBoundAgentProcedure = t.procedure.use(
  requireScope(...AGENT_SCOPES),
);

/* UNIT_BOUNDARY_DESCRIPTION: a read across the owner's Agents or of the owner's own data, so a key bound to some Agents is refused. A new read starts here unless it limits itself to the key's binding: a bound key, such as an Agent's own, then reads nothing it was not given. */
export const readOwnerProcedure = t.procedure
  .use(requireScope(...AGENT_SCOPES))
  .use(requireWildcardBinding);

export const operateAgentsProcedure = t.procedure.use(
  requireScope("agents:operate"),
);

export const operateOwnerProcedure = t.procedure
  .use(requireScope("agents:operate"))
  .use(requireWildcardBinding);

export const manageAgentsProcedure = t.procedure
  .use(requireScope("agents:manage"))
  .use(requireWildcardBinding);

/* UNIT_BOUNDARY_DESCRIPTION: the owner's Connections are owner-wide: listing, reading, creating, deleting or rotating one is not scoped to an Agent, and the Connection that drives the install is the owner's alone. A key bound to some Agents therefore holds none of it. */
export const readCredentialsProcedure = t.procedure
  .use(requireScope(...CREDENTIAL_SCOPES))
  .use(requireWildcardBinding);

export const manageCredentialsProcedure = t.procedure
  .use(requireScope("credentials:manage"))
  .use(requireWildcardBinding);

export const serveSatellitesProcedure = t.procedure
  .use(requireScope("satellites:serve"))
  .use(requireWildcardBinding);

export const operatorProcedure = t.procedure.use(({ ctx, next }) => {
  if (ctx.user.isOperator !== true) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This needs the platform operator role.",
    });
  }
  return next();
});

export const browserOnlyProcedure = t.procedure.use(({ ctx, next }) => {
  if (ctx.user.keyId !== undefined) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "API keys cannot manage API keys. Use the web UI or an interactive CLI login session.",
    });
  }
  return next();
});

export const signedInProcedure = t.procedure.use(({ ctx, next }) => {
  refuse(ctx.user.keyId !== undefined ? SIGNED_IN_ONLY : null);
  return next();
});

export function agentTarget(agentId: string | undefined): AgentTarget | null {
  return agentId === undefined ? null : { kind: "agent", agentId };
}

/* UNIT_BOUNDARY_DESCRIPTION: what a person, or a person's API key, lacks for an action, by the scope the action's table line names. Reading with `everyAgent` is a read across the owner's Agents, which a key bound to some Agents is refused; managing always is. Null when nothing is lacking. */
function personLacks(
  user: Caller,
  needs: ActionOnAgent,
  everyAgent: boolean,
): string | null {
  switch (ACTIONS_ON_AGENT[needs].key) {
    case "agents:read":
      return (
        lacksScope(user, AGENT_SCOPES) ??
        (everyAgent ? lacksEveryAgent(user) : null)
      );
    case "agents:operate":
      return lacksScope(user, ["agents:operate"]);
    case "agents:manage":
      return lacksScope(user, ["agents:manage"]) ?? lacksEveryAgent(user);
    case null:
      return user.keyId !== undefined ? SIGNED_IN_ONLY : null;
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: what a key that belongs to an Agent lacks for an action: the action itself, when neither of its two lists holds it. Its scopes are never asked. A read across the owner's Agents is never its to make. */
function agentKeyLacks(
  user: Caller,
  needs: ActionOnAgent,
  everyAgent: boolean,
): string | null {
  const held = user.agentActions;
  const holds =
    !everyAgent &&
    held !== undefined &&
    (holdsAction(held.itself, needs) || holdsAction(held.subAgents, needs));
  return holds ? null : `This agent's key does not hold ${needs}.`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the first check of a procedure that names an action, made before the input is read: a caller who may never make the call is refused here. Which Agent the call is for is decided after it. */
function mayAsk(needs: ActionOnAgent, everyAgent: boolean) {
  return t.middleware(({ ctx, next }) => {
    refuse(
      ctx.user.actingAgent !== undefined
        ? agentKeyLacks(ctx.user, needs, everyAgent)
        : personLacks(ctx.user, needs, everyAgent),
    );
    return next();
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A procedure that acts on one Agent, declared in
 * one place: the action it needs, its input, and which Agent the input names.
 * The checks are built here from those three and from nothing else. Before
 * the input is read, a caller who may never make the call is refused. Then
 * the request's own check answers for the Agent the input names. A person's
 * API key bound to some Agents is refused an Agent outside its binding. A key
 * that belongs to an Agent is refused an Agent that is neither its own nor a
 * sub-agent of it, and an action its list for that Agent does not hold. Both
 * run bound to the Agents the input names. An Agent Editor who holds the
 * action's permission runs in the owner's context, bound to that one Agent,
 * because the Agent runs on its owner's budget, connections and skill
 * library; an editor without it is refused, and where the action names no
 * permission an editor is answered as any other caller. Everyone else runs
 * as themselves, so the services' own owner checks answer them. A target of
 * null means the input names no Agent: the procedure then runs across the
 * caller's binding, and for a key that belongs to an Agent across the Agents
 * its lists hold the action on.
 */
export function actsOnAgent<TSchema extends z.ZodType>(rule: {
  needs: ActionOnAgent;
  everyAgent?: true;
  input: TSchema;
  target: (input: z.output<TSchema>) => AgentTarget | null;
}) {
  const everyAgent = rule.everyAgent === true;
  return procedureAnAgentKeyMayCall
    .use(mayAsk(rule.needs, everyAgent))
    .meta({ needs: rule.needs, ...(everyAgent ? { everyAgent } : {}) })
    .input(rule.input)
    .use(async ({ ctx, input, path, type, next }) => {
      const target = rule.target(input as z.output<TSchema>);
      if (target === null) {
        const narrowed = await ctx.acrossAgents(rule.needs);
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
              ? ctx.user.actingAgent === undefined
                ? `API key is not bound to agent ${acting.agentId}`
                : `This agent's key acts on its own agent and its sub-agents, not on agent ${acting.agentId}.`
              : acting.lacks === "action"
                ? `This agent's key does not hold ${rule.needs} there.`
                : "Only the agent's owner can do this.",
        });
      return acting.ctx === ctx ? next() : next({ ctx: acting.ctx });
    });
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure that reads across Agents and names the action it needs on each. A person and a person's key are answered by the action's scope, and the procedure runs across their binding as it always did. A key that belongs to an Agent must hold the action, and runs bound to the Agents it holds it on. */
export function acrossAgents(rule: { needs: ActionOnAgent }) {
  return procedureAnAgentKeyMayCall
    .use(mayAsk(rule.needs, false))
    .meta({ needs: rule.needs, across: true })
    .use(async ({ ctx, next }) => {
      const narrowed = await ctx.acrossAgents(rule.needs);
      return narrowed === ctx ? next() : next({ ctx: narrowed });
    });
}
