import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import { t } from "./trpc.js";
import type {
  AgentPermission,
  AgentTarget,
} from "./modules/agents/permissions.js";
import {
  accessOf,
  bindingOf,
  reachOf,
  reachOfBinding,
  sameReach,
  scopesThatAllow,
  type AccessAction,
  type AccessArea,
} from "./modules/api-keys/access.js";
import type { ProcedureGate } from "./procedure-rule.js";

function requireAccess(area: AccessArea, action: AccessAction) {
  const need = { area, action };
  return t.middleware(({ ctx, meta, next }) => {
    const reach = reachOf(accessOf(ctx.user), need, meta?.rule?.onAgent);
    if (reach === null) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `Requires one of: ${scopesThatAllow(need).join(", ")}`,
      });
    }
    return sameReach(reach, reachOfBinding(ctx.user.agentIds))
      ? next()
      : next({ ctx: ctx.withReach(bindingOf(reach)) });
  });
}

const requireWildcardBinding = t.middleware(({ ctx, next }) => {
  if (ctx.user.agentIds !== "*") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "this operation spans all of the owner's agents and requires an unrestricted (wildcard) principal; agent-bound API keys are refused.",
    });
  }
  return next();
});

function gated(gate: ProcedureGate) {
  return t.procedure.meta({ rule: { gate } });
}

function accessGate(
  area: AccessArea,
  action: AccessAction,
  everyAgent: boolean,
): ProcedureGate {
  return { who: "access", area, action, everyAgent };
}

/* UNIT_BOUNDARY_DESCRIPTION: a read that a key bound to some Agents may make, because it reads only those Agents, or data of the install that is about no Agent. The procedure itself limits what it reads to the key's binding; nothing here does. A read of one Agent is made with onAgent, which does. A read that cannot say either is a readOwnerProcedure. */
export const readBoundAgentProcedure = gated(
  accessGate("agents", "read", false),
).use(requireAccess("agents", "read"));

/* UNIT_BOUNDARY_DESCRIPTION: a read across the owner's Agents or of the owner's own data, so a key bound to some Agents is refused. A new read starts here unless it limits itself to the key's binding: a bound key, such as an Agent's own, then reads nothing it was not given. */
export const readOwnerProcedure = gated(accessGate("agents", "read", true))
  .use(requireAccess("agents", "read"))
  .use(requireWildcardBinding);

export const operateAgentsProcedure = gated(
  accessGate("agents", "operate", false),
).use(requireAccess("agents", "operate"));

/* UNIT_BOUNDARY_DESCRIPTION: an act on the owner's own things that takes the operate action, such as a report an Agent that acts as its owner makes: a key bound to some Agents is refused. */
export const operateOwnerProcedure = gated(
  accessGate("agents", "operate", true),
)
  .use(requireAccess("agents", "operate"))
  .use(requireWildcardBinding);

/* UNIT_BOUNDARY_DESCRIPTION: managing one Agent's own resources, made with onAgent alone: the call runs on the Agents the caller's managing entries reach, and the check before it holds the input to them. A person's key that manages Agents always reaches every Agent, so only an entry the platform writes, which names Agent Permissions, is narrower; it then manages only what the procedure declares. A change that spans the owner's Agents, or that would let a narrower key widen what it reaches, stays a manageAgentsProcedure. */
export const manageAgentProcedure = gated(
  accessGate("agents", "manage", false),
).use(requireAccess("agents", "manage"));

export const manageAgentsProcedure = gated(accessGate("agents", "manage", true))
  .use(requireAccess("agents", "manage"))
  .use(requireWildcardBinding);

export const readCredentialsProcedure = gated(
  accessGate("credentials", "read", false),
).use(requireAccess("credentials", "read"));

export const readOwnerCredentialsProcedure = gated(
  accessGate("credentials", "read", true),
)
  .use(requireAccess("credentials", "read"))
  .use(requireWildcardBinding);

export const manageCredentialsProcedure = gated(
  accessGate("credentials", "manage", false),
).use(requireAccess("credentials", "manage"));

export const serveSatellitesProcedure = gated(
  accessGate("satellites", "serve", true),
)
  .use(requireAccess("satellites", "serve"))
  .use(requireWildcardBinding);

export const operatorProcedure = gated({ who: "operator" }).use(
  ({ ctx, next }) => {
    if (ctx.user.isOperator !== true) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This needs the platform operator role.",
      });
    }
    return next();
  },
);

export const browserOnlyProcedure = gated({ who: "person" }).use(
  ({ ctx, next }) => {
    if (ctx.user.keyId !== undefined) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "API keys cannot manage API keys. Use the web UI or an interactive CLI login session.",
      });
    }
    return next();
  },
);

export const signedInProcedure = gated({ who: "person" }).use(
  ({ ctx, next }) => {
    if (ctx.user.keyId !== undefined) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This needs a person signed in, not an API key.",
      });
    }
    return next();
  },
);

/* UNIT_BOUNDARY_DESCRIPTION: an act the owner makes in their own name, such as accepting the Terms of Use: a person signed in or with a key of their own makes it, and an Agent's own key is refused, because a call made with it is the Agent's call. */
export const ownerActProcedure = gated({ who: "owner" }).use(
  ({ ctx, next }) => {
    if (ctx.user.actingAgent !== undefined) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "An agent's own key cannot do this: only its owner does it, in their own name.",
      });
    }
    return next();
  },
);

/* UNIT_BOUNDARY_DESCRIPTION: a procedure that is not about Agents and asks nothing of the caller but a valid sign-in or key: the Terms, the usage note, the operator status, and the test hooks an install mounts only for its own end-to-end suite. */
export const anyoneProcedure = gated({ who: "anyone" });

export function agentTarget(agentId: string | undefined): AgentTarget | null {
  return agentId === undefined ? null : { kind: "agent", agentId };
}

type GatedProcedure = typeof readBoundAgentProcedure;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one way a procedure acts on one Agent. It
 * takes the gate the procedure passes first, the Agent Permission an Agent
 * Editor needs, the input, and which Agent the input names. It declares that
 * in the procedure's rule and makes one check before the procedure runs. A
 * caller bound to some Agents, such as an API key, runs only when every Agent
 * the input names is in its binding, and runs bound to those. An editor who
 * holds the permission runs in the owner's context, bound to that one Agent,
 * because the Agent runs on its owner's budget, connections and skill
 * library; an editor without it gets FORBIDDEN, and with a permission of null
 * an editor is answered as any other caller. Everyone else runs as
 * themselves, so the services' own owner checks answer them as before. An
 * input that names no Agent has no check: the procedure then runs across the
 * caller's binding, as its gate says.
 */
export function onAgent<TSchema extends z.ZodType>(
  gate: GatedProcedure,
  permission: AgentPermission | null,
  schema: TSchema,
  targetOf: (input: z.output<TSchema>) => AgentTarget | null,
) {
  const rule = gate._def.meta?.rule;
  if (!rule) throw new Error("onAgent needs a procedure that declares a gate");
  return gate
    .meta({ rule: { ...rule, onAgent: { permission } } })
    .input(schema)
    .use(async ({ ctx, input, path, type, next }) => {
      const target = targetOf(input as z.output<TSchema>);
      if (target === null) return next();
      const acting = await ctx.actOnAgent(target, permission, {
        path,
        mutation: type === "mutation",
      });
      if (!acting.ok)
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            acting.lacks === "reach"
              ? `API key is not bound to agent ${acting.agentId}`
              : "Only the agent's owner can do this.",
        });
      return acting.ctx === ctx ? next() : next({ ctx: acting.ctx });
    });
}
