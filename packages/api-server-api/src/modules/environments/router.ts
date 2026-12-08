import { t } from "../../trpc.js";
import { onAgent, agentRef, onAccount } from "../../access-procedures.js";
import {
  environmentAgentLookupInputSchema,
  environmentAgentMembersInputSchema,
  environmentExtendInputSchema,
  environmentIdInputSchema,
  environmentListInputSchema,
  environmentMembersInputSchema,
  environmentSetAwakeInputSchema,
} from "./schemas.js";
import type { AgentRef } from "../access/targets.js";

function environmentTarget(environmentId: string): AgentRef {
  return { kind: "environment", environmentId };
}

export const environmentsRouter = t.router({
  list: onAgent({
    permission: "environments:read",
    input: environmentListInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).query(({ ctx, input }) => {
    return ctx.environments.list(input.owningAgentId);
  }),

  listAll: onAccount({ permission: "environments:read" }).query(({ ctx }) =>
    ctx.environments.listAll(),
  ),

  agentMembers: onAgent({
    permission: "environments:read",
    input: environmentListInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).query(({ ctx, input }) => {
    return ctx.environments.agentMembers(input.owningAgentId);
  }),

  setAgentMembers: onAgent({
    permission: "environmentMembers:manage",
    input: environmentAgentMembersInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).mutation(({ ctx, input }) => {
    return ctx.environments.setAgentMembers(input.owningAgentId, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    });
  }),

  setMembers: onAgent({
    permission: "environmentMembers:manage",
    input: environmentMembersInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.setMembers(input.id, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    }),
  ),

  // UNIT_BOUNDARY_DESCRIPTION: names the Agent an id a person typed into a list stands for, before they save it. An id is unguessable, so its holder already knew it; the answer says no more than the Public Agent Page does for the same id.
  lookupAgent: onAccount({ permission: "environments:read" })
    .input(environmentAgentLookupInputSchema)
    .query(({ ctx, input }) => ctx.environments.lookupAgent(input.agentId)),

  extend: onAgent({
    permission: "environments:manage",
    input: environmentExtendInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.extend(
      input.id,
      input.expiresAt === "never" ? "never" : new Date(input.expiresAt),
    ),
  ),

  setAwake: onAgent({
    permission: "environments:manage",
    input: environmentSetAwakeInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.setAwake(input.id, input.awake),
  ),

  delete: onAgent({
    permission: "environments:manage",
    input: environmentIdInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) => ctx.environments.delete(input.id)),
});
