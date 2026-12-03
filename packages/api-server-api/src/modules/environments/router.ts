import { t } from "../../trpc.js";
import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  readBoundAgentProcedure,
  readOwnerProcedure,
} from "../../auth-procedures.js";
import {
  environmentAgentLookupInputSchema,
  environmentAgentMembersInputSchema,
  environmentExtendInputSchema,
  environmentIdInputSchema,
  environmentListInputSchema,
  environmentMembersInputSchema,
  environmentSetAwakeInputSchema,
} from "./schemas.js";
import type { AgentTarget } from "../agents/permissions.js";

function environmentTarget(environmentId: string): AgentTarget {
  return { kind: "environment", environmentId };
}

export const environmentsRouter = t.router({
  list: onAgent(
    readBoundAgentProcedure,
    "view",
    environmentListInputSchema,
    (input) => agentTarget(input.owningAgentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.owningAgentId);
    return ctx.environments.list(input.owningAgentId);
  }),

  listAll: readOwnerProcedure.query(({ ctx }) => ctx.environments.listAll()),

  agentMembers: onAgent(
    readOwnerProcedure,
    "view",
    environmentListInputSchema,
    (input) => agentTarget(input.owningAgentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.owningAgentId);
    return ctx.environments.agentMembers(input.owningAgentId);
  }),

  setAgentMembers: onAgent(
    manageAgentsProcedure,
    "environments",
    environmentAgentMembersInputSchema,
    (input) => agentTarget(input.owningAgentId),
  ).mutation(({ ctx, input }) => {
    checkAgentBinding(ctx, input.owningAgentId);
    return ctx.environments.setAgentMembers(input.owningAgentId, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    });
  }),

  setMembers: onAgent(
    manageAgentsProcedure,
    "environments",
    environmentMembersInputSchema,
    (input) => environmentTarget(input.id),
  ).mutation(({ ctx, input }) =>
    ctx.environments.setMembers(input.id, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    }),
  ),

  // UNIT_BOUNDARY_DESCRIPTION: names the Agent an id a person typed into a list stands for, before they save it. An id is unguessable, so its holder already knew it; the answer says no more than the Public Agent Page does for the same id.
  lookupAgent: readOwnerProcedure
    .input(environmentAgentLookupInputSchema)
    .query(({ ctx, input }) => ctx.environments.lookupAgent(input.agentId)),

  extend: onAgent(
    manageAgentsProcedure,
    "environments",
    environmentExtendInputSchema,
    (input) => environmentTarget(input.id),
  ).mutation(({ ctx, input }) =>
    ctx.environments.extend(
      input.id,
      input.expiresAt === "never" ? "never" : new Date(input.expiresAt),
    ),
  ),

  setAwake: onAgent(
    manageAgentsProcedure,
    "environments",
    environmentSetAwakeInputSchema,
    (input) => environmentTarget(input.id),
  ).mutation(({ ctx, input }) =>
    ctx.environments.setAwake(input.id, input.awake),
  ),

  delete: onAgent(
    manageAgentsProcedure,
    "environments",
    environmentIdInputSchema,
    (input) => environmentTarget(input.id),
  ).mutation(({ ctx, input }) => ctx.environments.delete(input.id)),
});
