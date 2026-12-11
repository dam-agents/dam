import { TRPCError } from "@trpc/server";
import type { z } from "zod";

import type { Permission } from "./modules/access/permissions.js";
import type { AgentRef, Target, TargetKind } from "./modules/access/targets.js";
import { t } from "./trpc.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: How a procedure declares its access: the one
 * permission it needs and the resource that permission applies to. These six
 * are the only way a procedure reaches the services: each hands the request
 * to the one enforcement point (`ctx.enforce`), which finds the resource,
 * decides, records the decision, and gives the procedure the services of what
 * was allowed, or refuses. Before that, a request's services cannot be used
 * at all, so a procedure that declares nothing cannot touch anything.
 */
export interface ProcedureAccess {
  permission: Permission;
  on: TargetKind;
}

function enforced<TInput>(
  permission: Permission,
  targetOf: (input: TInput) => Target,
) {
  return t.middleware(async ({ ctx, input, path, type, next }) =>
    next({
      ctx: await ctx.enforce(permission, targetOf(input as TInput), {
        path,
        type,
      }),
    }),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure on one Agent, which its input names directly or through records that belong to it. An input that names no Agent (null) runs across the Agents the caller reaches with the permission, as `onAgents` does. */
export function onAgent<TSchema extends z.ZodType>(rule: {
  permission: Permission;
  input: TSchema;
  agent: (input: z.output<TSchema>) => AgentRef | null;
}) {
  return t.procedure
    .meta({ permission: rule.permission, on: "agent" })
    .input(rule.input)
    .use(
      enforced<z.output<TSchema>>(rule.permission, (input) => {
        const agent = rule.agent(input);
        return agent === null ? { on: "agents" } : { on: "agent", agent };
      }),
    );
}

export const AGENT_ITSELF_ONLY =
  "Only an agent calls this, on itself, with its own key.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A procedure an Agent calls on itself alone, with
 * its own key: a report of work the platform gave it, such as its onboarding.
 * The Agent is the one authentication proved, never an input, so no call
 * names another Agent: a parent never reaches its sub-agent here, and a
 * person, the owner included, is refused before anything is decided. The
 * decision is then the permission on that Agent, as `onAgent` makes it, so
 * the switches on the Agent's key still apply. The procedure is given the
 * Agent's id as `agentItself`.
 */
export function onAgentItself(rule: { permission: Permission }) {
  return t.procedure.meta({ permission: rule.permission, on: "agent" }).use(
    t.middleware(async ({ ctx, path, type, next }) => {
      const { principal, credential } = ctx.caller;
      if (principal.kind !== "agent" || credential.kind !== "agentKey")
        throw new TRPCError({ code: "FORBIDDEN", message: AGENT_ITSELF_ONLY });
      const allowed = await ctx.enforce(
        rule.permission,
        { on: "agent", agent: { kind: "agent", agentId: principal.id } },
        { path, type },
      );
      return next({ ctx: { ...allowed, agentItself: principal.id } });
    }),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure that renames or deletes one Agent. It is decided on what holds that Agent, its parent for a sub-agent, else its account, and never on the Agent, so no Agent renames or deletes itself. */
export function onHolderOf<TSchema extends z.ZodType>(rule: {
  permission: Permission;
  input: TSchema;
  agent: (input: z.output<TSchema>) => string;
}) {
  return t.procedure
    .meta({ permission: rule.permission, on: "holder" })
    .input(rule.input)
    .use(
      enforced<z.output<TSchema>>(rule.permission, (input) => ({
        on: "holder",
        agentId: rule.agent(input),
      })),
    );
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure across the Agents the caller reaches with the permission: for a user, every Agent of their account; for an Agent, itself and its sub-agents, as far as its roles and its key's lists allow. */
export function onAgents(rule: { permission: Permission }) {
  return t.procedure
    .meta({ permission: rule.permission, on: "agents" })
    .use(enforced(rule.permission, () => ({ on: "agents" })));
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure on the caller's own account, such as its Connections, profiles or API keys. An Agent holds no role on an account, so it is never allowed one. */
export function onAccount(rule: { permission: Permission }) {
  return t.procedure
    .meta({ permission: rule.permission, on: "account" })
    .use(enforced(rule.permission, () => ({ on: "account" })));
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure on the install, which only a platform operator, signed in, is allowed. */
export function onInstall(rule: { permission: Permission }) {
  return t.procedure
    .meta({ permission: rule.permission, on: "install" })
    .use(enforced(rule.permission, () => ({ on: "install" })));
}

export { agentRef } from "./modules/access/targets.js";
