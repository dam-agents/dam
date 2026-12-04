import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import { t } from "./trpc.js";
import {
  ACTIONS_ON_AGENT,
  type ActionOnAgent,
} from "./modules/agents/actions-on-agent.js";
import type { AgentTarget } from "./modules/agents/permissions.js";
import { AGENT_SCOPES, CREDENTIAL_SCOPES } from "./modules/api-keys/schemas.js";
import type { Scope } from "./modules/api-keys/types.js";

function requireScope(...scopes: readonly Scope[]) {
  return t.middleware(({ ctx, next }) => {
    const granted = new Set(ctx.user.scopes);
    if (!scopes.some((s) => granted.has(s))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `Requires one of: ${scopes.join(", ")}`,
      });
    }
    return next();
  });
}

export const requireWildcardBinding = t.middleware(({ ctx, next }) => {
  if (ctx.user.agentIds !== "*") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "this operation spans all of the owner's agents and requires an unrestricted (wildcard) principal; agent-bound API keys are refused.",
    });
  }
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
  if (ctx.user.keyId !== undefined) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This needs a person signed in, not an API key.",
    });
  }
  return next();
});

export function agentTarget(agentId: string | undefined): AgentTarget | null {
  return agentId === undefined ? null : { kind: "agent", agentId };
}

/* UNIT_BOUNDARY_DESCRIPTION: the gate an action asks of the caller before the input is read, by the scope its table line names for a person's key. Reading with `everyAgent` is a read across the owner's Agents, which a key bound to some Agents is refused. */
function gateOf(needs: ActionOnAgent, everyAgent: boolean) {
  switch (ACTIONS_ON_AGENT[needs].key) {
    case "agents:read":
      return everyAgent ? readOwnerProcedure : readBoundAgentProcedure;
    case "agents:operate":
      return operateAgentsProcedure;
    case "agents:manage":
      return manageAgentsProcedure;
    case null:
      return signedInProcedure;
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A procedure that acts on one Agent, declared in
 * one place: the action it needs, its input, and which Agent the input names.
 * The checks are built here from those three and from nothing else. Before
 * the input is read, the action's gate answers a caller who may never make
 * the call. Then the request's own check answers for the Agent the input
 * names: a caller bound to some Agents, such as an API key, is refused an
 * Agent outside its binding, and runs bound to the Agents the input names.
 * An Agent Editor who holds the action's permission runs in the owner's
 * context, bound to that one Agent, because the Agent runs on its owner's
 * budget, connections and skill library; an editor without it is refused,
 * and where the action names no permission an editor is answered as any other
 * caller. Everyone else runs as themselves, so the services' own owner
 * checks answer them. A target of null means the input names no Agent: the
 * procedure then runs across the caller's binding, as its gate says.
 */
export function actsOnAgent<TSchema extends z.ZodType>(rule: {
  needs: ActionOnAgent;
  everyAgent?: true;
  input: TSchema;
  target: (input: z.output<TSchema>) => AgentTarget | null;
}) {
  const everyAgent = rule.everyAgent === true;
  const { editor } = ACTIONS_ON_AGENT[rule.needs];
  return gateOf(rule.needs, everyAgent)
    .meta({ needs: rule.needs, ...(everyAgent ? { everyAgent } : {}) })
    .input(rule.input)
    .use(async ({ ctx, input, path, type, next }) => {
      const target = rule.target(input as z.output<TSchema>);
      if (target === null) return next();
      const acting = await ctx.actOnAgent(target, editor, {
        path,
        mutation: type === "mutation",
      });
      if (!acting.ok)
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            acting.lacks === "agent"
              ? `API key is not bound to agent ${acting.agentId}`
              : "Only the agent's owner can do this.",
        });
      return acting.ctx === ctx ? next() : next({ ctx: acting.ctx });
    });
}
