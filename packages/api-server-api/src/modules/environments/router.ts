import { t } from "../../trpc.js";
import { onAgent, agentRef, onAccount } from "../../access-procedures.js";
import {
  environmentAgentLookupInputSchema,
  environmentAgentMembersInputSchema,
  environmentCreateInputSchema,
  environmentIdInputSchema,
  environmentListInputSchema,
  environmentMembersInputSchema,
  environmentPanelTargetInputSchema,
  environmentSetAwakeInputSchema,
  environmentSharedWithInputSchema,
  environmentUpdateInputSchema,
} from "./schemas.js";
import type { AgentRef } from "../access/targets.js";

function environmentTarget(environmentId: string): AgentRef {
  return { kind: "environment", environmentId };
}

function expiryOf(expiresAt: string | undefined): Date | "never" | undefined {
  if (expiresAt === undefined || expiresAt === "never") return expiresAt;
  return new Date(expiresAt);
}

export const environmentsRouter = t.router({
  // UNIT_BOUNDARY_DESCRIPTION: makes an App of the owning Agent, while its owner has the Apps feature on. It holds no Connection and no network rule; its parent passes those on afterwards, each only as the parent holds it.
  create: onAgent({
    permission: "apps:manage",
    input: environmentCreateInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).mutation(({ ctx, input }) => {
    const { owningAgentId, expiresAt, ...rest } = input;
    const expires = expiryOf(expiresAt);
    return ctx.environments.create(
      owningAgentId,
      { ...rest, ...(expires === undefined ? {} : { expiresAt: expires }) },
      ctx.caller.principal,
    );
  }),

  // UNIT_BOUNDARY_DESCRIPTION: an Agent's own Apps as the Agent reads them: how many may open each, never who, since only people decide that.
  ofAgent: onAgent({
    permission: "apps:read",
    input: environmentListInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).query(({ ctx, input }) => ctx.environments.ofAgent(input.owningAgentId)),

  sharedWith: onAgent({
    permission: "apps:read",
    input: environmentSharedWithInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => ctx.environments.sharedWith(input.agentId)),

  list: onAgent({
    permission: "apps:read",
    input: environmentListInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).query(({ ctx, input }) => {
    return ctx.environments.list(input.owningAgentId);
  }),

  listAll: onAccount({ permission: "apps:read" }).query(({ ctx }) =>
    ctx.environments.listAll(),
  ),

  /* UNIT_BOUNDARY_DESCRIPTION: checks a link to a Restricted Agent's App before the web app opens the Agent's browser panel on it. The caller is whoever may use that Agent's sessions, which is who may open its panel: its owner and its editors. The address comes from outside the web app, so the platform decides whether it names a page of one of that Agent's own Apps, and answers the address in its own writing. */
  panelTarget: onAgent({
    permission: "sessions:manage",
    input: environmentPanelTargetInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).query(({ ctx, input }) =>
    ctx.environments.panelTarget(input.owningAgentId, input.address),
  ),

  agentMembers: onAgent({
    permission: "apps:read",
    input: environmentListInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).query(({ ctx, input }) => {
    return ctx.environments.agentMembers(input.owningAgentId);
  }),

  setAgentMembers: onAgent({
    permission: "appMembers:manage",
    input: environmentAgentMembersInputSchema,
    agent: (input) => agentRef(input.owningAgentId),
  }).mutation(({ ctx, input }) => {
    return ctx.environments.setAgentMembers(input.owningAgentId, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    });
  }),

  setMembers: onAgent({
    permission: "appMembers:manage",
    input: environmentMembersInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.setMembers(input.id, {
      emails: input.emails,
      ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    }),
  ),

  // UNIT_BOUNDARY_DESCRIPTION: names the Agent an id a person typed into a list stands for, before they save it. An id is unguessable, so its holder already knew it; the answer says no more than the Public Agent Page does for the same id.
  lookupAgent: onAccount({ permission: "apps:read" })
    .input(environmentAgentLookupInputSchema)
    .query(({ ctx, input }) => ctx.environments.lookupAgent(input.agentId)),

  update: onAgent({
    permission: "apps:manage",
    input: environmentUpdateInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) => {
    const { id, expiresAt, ...rest } = input;
    const expires = expiryOf(expiresAt);
    return ctx.environments.update(id, {
      ...rest,
      ...(expires === undefined ? {} : { expiresAt: expires }),
    });
  }),

  wake: onAgent({
    permission: "apps:manage",
    input: environmentIdInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) => ctx.environments.wake(input.id)),

  setAwake: onAgent({
    permission: "apps:manage",
    input: environmentSetAwakeInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.setAwake(input.id, input.awake),
  ),

  delete: onAgent({
    permission: "apps:manage",
    input: environmentIdInputSchema,
    agent: (input) => environmentTarget(input.id),
  }).mutation(({ ctx, input }) =>
    ctx.environments.delete(input.id, ctx.caller.principal),
  ),
});
