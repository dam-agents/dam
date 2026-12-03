import { TRPCError, type TRPCMiddlewareFunction } from "@trpc/server";
import type { z } from "zod";
import { t } from "./trpc.js";
import type { ApiContext } from "./context.js";
import type {
  AgentPermission,
  AgentTarget,
} from "./modules/agents/permissions.js";
import {
  accessOf,
  bindingOf,
  namesPermissions,
  reachOf,
  reachOfBinding,
  sameReach,
  scopesThatAllow,
  type AccessAction,
  type AccessArea,
} from "./modules/api-keys/access.js";

function requireAccess(area: AccessArea, action: AccessAction) {
  const need = { area, action };
  return t.middleware(({ ctx, next }) => {
    const reach = reachOf(accessOf(ctx.user), need);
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

const WILDCARD_ONLY =
  "this operation spans all of the owner's agents and requires an unrestricted (wildcard) principal; agent-bound API keys are refused.";

export const requireWildcardBinding = t.middleware(({ ctx, next }) => {
  if (ctx.user.agentIds !== "*") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: WILDCARD_ONLY,
    });
  }
  return next();
});

/* UNIT_BOUNDARY_DESCRIPTION: a read that a key bound to some Agents may make, because it reads only those Agents, or data of the install that is about no Agent. The procedure itself limits what it reads to the key's binding; nothing here does. A read that cannot say that is a readOwnerProcedure. */
export const readBoundAgentProcedure = t.procedure.use(
  requireAccess("agents", "read"),
);

/* UNIT_BOUNDARY_DESCRIPTION: a read across the owner's Agents or of the owner's own data, so a key bound to some Agents is refused. A new read starts here unless it limits itself to the key's binding: a bound key, such as an Agent's own, then reads nothing it was not given. */
export const readOwnerProcedure = t.procedure
  .use(requireAccess("agents", "read"))
  .use(requireWildcardBinding);

export const operateAgentsProcedure = t.procedure.use(
  requireAccess("agents", "operate"),
);

export const manageAgentsProcedure = t.procedure
  .use(requireAccess("agents", "manage"))
  .use(requireWildcardBinding);

/* UNIT_BOUNDARY_DESCRIPTION: managing the Agents a principal reaches, which for an Agent's own key are the sub-agents it created. The procedure itself limits what it changes to the binding, or, for a create, makes the new Agent a sub-agent of the key's Agent when the binding is not every Agent. A procedure that cannot say that is a manageAgentsProcedure. */
export const manageReachedAgentsProcedure = t.procedure.use(
  requireAccess("agents", "manage"),
);

export const readCredentialsProcedure = t.procedure.use(
  requireAccess("credentials", "read"),
);

export const manageCredentialsProcedure = t.procedure.use(
  requireAccess("credentials", "manage"),
);

export const serveSatellitesProcedure = t.procedure
  .use(requireAccess("satellites", "serve"))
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

export function checkAgentBinding(ctx: ApiContext, agentId: string): void {
  if (ctx.user.agentIds === "*") return;
  if (!ctx.user.agentIds.includes(agentId)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `API key is not bound to agent ${agentId}`,
    });
  }
}

export function agentTarget(agentId: string | undefined): AgentTarget | null {
  return agentId === undefined ? null : { kind: "agent", agentId };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The check an agent-scoped procedure declares:
 * which Agent Permission it needs on the Agent its input names. Only an Agent
 * Editor is affected. An editor who holds the permission runs the procedure
 * in the owner's context, bound to that one Agent, because the Agent runs on
 * its owner's budget, connections and skill library. An editor without it
 * gets FORBIDDEN. Everyone else runs as themselves, so the services' own
 * owner checks answer them as before.
 */
export function agentPermission<TInput>(
  permission: AgentPermission,
  targetOf: (input: TInput) => AgentTarget | null,
): TRPCMiddlewareFunction<ApiContext, object, object, object, TInput> {
  return async ({ ctx, input, path, type, next }) => {
    const target = targetOf(input);
    if (target === null) return next();
    const acting = await ctx.actOnAgent(target, permission, {
      path,
      mutation: type === "mutation",
    });
    if (!acting.ok)
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only the agent's owner can do this.",
      });
    return acting.ctx === ctx ? next() : next({ ctx: acting.ctx });
  };
}

const MANAGE_AGENTS = { area: "agents", action: "manage" } as const;

function managesEveryAgent(ctx: ApiContext): boolean {
  return reachOf(accessOf(ctx.user), MANAGE_AGENTS) === "all";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a change to one Agent's own resource, such as a
 * schedule of it, stated whole: the Agent Permission it needs, its input, and
 * the Agent that input acts on. A principal that manages every Agent runs it
 * as it runs any managing procedure, an Agent Editor included. Any other
 * principal runs it only when one of its access entries names the permission
 * for the Agent the input acts on, and then bound to that one Agent; it gets
 * FORBIDDEN when no entry does or the input names no one Agent. A principal
 * that neither manages every Agent nor names any permission is refused before
 * the input is read.
 */
export function agentResourceProcedure<TSchema extends z.ZodType>(
  permission: AgentPermission,
  input: TSchema,
  targetOf: (input: z.output<TSchema>) => AgentTarget | null,
) {
  const targetOfParsed = (parsed: unknown) =>
    targetOf(parsed as z.output<TSchema>);
  const asManager = agentPermission(permission, targetOfParsed);
  const check: TRPCMiddlewareFunction<
    ApiContext,
    object,
    object,
    object,
    unknown
  > = async (opts) => {
    if (managesEveryAgent(opts.ctx)) return asManager(opts);
    const target = targetOfParsed(opts.input);
    const acting =
      target &&
      (await opts.ctx.actOnAgent(target, permission, {
        path: opts.path,
        mutation: opts.type === "mutation",
        byPermission: true,
      }));
    if (!acting?.ok)
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This key does not hold the ${permission} permission on that agent.`,
      });
    return opts.next({ ctx: acting.ctx });
  };
  return t.procedure
    .use(({ ctx, next }) => {
      const access = accessOf(ctx.user);
      const reach = reachOf(access, MANAGE_AGENTS);
      if (reach === "all")
        return ctx.user.agentIds === "*"
          ? next()
          : next({ ctx: ctx.withReach("*") });
      if (namesPermissions(access)) return next();
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          reach === null
            ? `Requires one of: ${scopesThatAllow(MANAGE_AGENTS).join(", ")}`
            : WILDCARD_ONLY,
      });
    })
    .input(input)
    .use(check);
}
