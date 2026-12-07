import { t } from "../../trpc.js";
import { actsOnAgent, agentTarget, onAccount } from "../../auth-procedures.js";
import {
  environmentAgentLookupInputSchema,
  environmentAgentMembersInputSchema,
  environmentExtendInputSchema,
  environmentIdInputSchema,
  environmentListInputSchema,
  environmentMembersInputSchema,
  environmentSetAwakeInputSchema,
} from "./schemas.js";
import type { AgentTarget } from "../agents/agent-target.js";

function environmentTarget(environmentId: string): AgentTarget {
  return { kind: "environment", environmentId };
}

export const environmentsRouter = t.router({
  list: actsOnAgent({
    needs: "environments:read",
    input: environmentListInputSchema,
    target: (input) => agentTarget(input.owningAgentId),
  }).query(({ ctx, input }) => {
    return ctx.environments.list(input.owningAgentId);
  }),

  listAll: onAccount({ needs: "environments:read" }).query(({ ctx }) =>
    ctx.environments.listAll(),
  ),

  agentMembers: actsOnAgent({
    needs: "environments:read",
    input: environmentListInputSchema,
    target: (input) => agentTarget(input.owningAgentId),
  }).query(({ ctx, input }) => {
    return ctx.environments.agentMembers(input.owningAgentId);
  }),

  setAgentMembers: actsOnAgent({
    needs: "environmentMembers:manage",
    input: environmentAgentMembersInputSchema,
    target: (input) => agentTarget(input.owningAgentId),
  }).mutation(({ ctx, input }) => {
    return ctx.environments.setAgentMembers(input.owningAgentId, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    });
  }),

  setMembers: actsOnAgent({
    needs: "environmentMembers:manage",
    input: environmentMembersInputSchema,
    target: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.setMembers(input.id, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    }),
  ),

  // UNIT_BOUNDARY_DESCRIPTION: names the Agent an id a person typed into a list stands for, before they save it. An id is unguessable, so its holder already knew it; the answer says no more than the Public Agent Page does for the same id.
  lookupAgent: onAccount({ needs: "environments:read" })
    .input(environmentAgentLookupInputSchema)
    .query(({ ctx, input }) => ctx.environments.lookupAgent(input.agentId)),

  extend: actsOnAgent({
    needs: "environments:manage",
    input: environmentExtendInputSchema,
    target: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.extend(
      input.id,
      input.expiresAt === "never" ? "never" : new Date(input.expiresAt),
    ),
  ),

  setAwake: actsOnAgent({
    needs: "environments:manage",
    input: environmentSetAwakeInputSchema,
    target: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.setAwake(input.id, input.awake),
  ),

  delete: actsOnAgent({
    needs: "environments:manage",
    input: environmentIdInputSchema,
    target: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) => ctx.environments.delete(input.id)),
});
