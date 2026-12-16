import type { z } from "zod";

import type { Permission } from "./modules/access/permissions.js";
import type { AgentRef, Target, TargetKind } from "./modules/access/targets.js";
import { t } from "./trpc.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: How a procedure declares its access: the one
 * permission it needs and the resource that permission applies to. These five
 * are the only way a procedure reaches the services: each hands the request
 * to the one enforcement point (`ctx.enforce`), which finds the resource,
 * decides, records the decision, and gives the procedure the services of what
 * was allowed, or refuses. Before that, a request's services cannot be used
 * at all, so a procedure that declares nothing cannot touch anything.
 */
export interface ProcedureAccess {
  permission: Permission;
  on: TargetKind;
  opens?: Permission;
}

function enforced<TInput>(
  permissionOf: (input: TInput) => Permission,
  targetOf: (input: TInput) => Target,
) {
  return t.middleware(async ({ ctx, input, path, type, next }) =>
    next({
      ctx: await ctx.enforce(
        permissionOf(input as TInput),
        targetOf(input as TInput),
        { path, type },
      ),
    }),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure on one Agent, which its input names directly or through records that belong to it. An input that names no Agent (null) runs across the Agents the caller reaches with the permission, as `onAgents` does. A procedure whose call opens the Agent's network for some inputs only, such as a rule that allows, names in `opens` the permission those inputs need in place of its own. */
export function onAgent<TSchema extends z.ZodType>(rule: {
  permission: Permission;
  input: TSchema;
  agent: (input: z.output<TSchema>) => AgentRef | null;
  opens?: {
    permission: Permission;
    when: (input: z.output<TSchema>) => boolean;
  };
}) {
  const { opens } = rule;
  return t.procedure
    .meta({
      permission: rule.permission,
      on: "agent",
      ...(opens === undefined ? {} : { opens: opens.permission }),
    })
    .input(rule.input)
    .use(
      enforced<z.output<TSchema>>(
        (input) =>
          opens?.when(input) === true ? opens.permission : rule.permission,
        (input) => {
          const agent = rule.agent(input);
          return agent === null ? { on: "agents" } : { on: "agent", agent };
        },
      ),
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
      enforced<z.output<TSchema>>(
        () => rule.permission,
        (input) => ({
          on: "holder",
          agentId: rule.agent(input),
        }),
      ),
    );
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure across the Agents the caller reaches with the permission: for a user, every Agent of their account; for an Agent, itself and its sub-agents, as far as its roles and its key's lists allow. */
export function onAgents(rule: { permission: Permission }) {
  return t.procedure.meta({ permission: rule.permission, on: "agents" }).use(
    enforced(
      () => rule.permission,
      () => ({ on: "agents" }),
    ),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure on the caller's own account, such as its Connections, profiles or API keys. An Agent holds no role on an account, so it is never allowed one. */
export function onAccount(rule: { permission: Permission }) {
  return t.procedure.meta({ permission: rule.permission, on: "account" }).use(
    enforced(
      () => rule.permission,
      () => ({ on: "account" }),
    ),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: A procedure on the install, which only a platform operator, signed in, is allowed. */
export function onInstall(rule: { permission: Permission }) {
  return t.procedure.meta({ permission: rule.permission, on: "install" }).use(
    enforced(
      () => rule.permission,
      () => ({ on: "install" }),
    ),
  );
}

export { agentRef } from "./modules/access/targets.js";
