import { t } from "../../trpc.js";
import { TRPCError } from "@trpc/server";
import { actsOnAgent, agentTarget, onAccount } from "../../auth-procedures.js";
import type { ApiContext } from "../../context.js";
import {
  newAgentDefaultSchema,
  profileCreateInputSchema,
  profileIdInputSchema,
  profileListInputSchema,
  profileUpdateInputSchema,
  profileUsageSchema,
  profileViewSchema,
  setNewAgentDefaultInputSchema,
} from "./schemas.js";

export const profilesRouter = t.router({
  list: actsOnAgent({
    needs: "profiles:read",
    input: profileListInputSchema,
    target: (input) => agentTarget(input?.agentId),
  })
    .output(profileViewSchema.array())
    .query(({ ctx, input }) => {
      return ctx.profiles.list(input);
    }),

  usage: actsOnAgent({
    needs: "profiles:read",
    input: profileIdInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(profileUsageSchema)
    .query(({ ctx, input }) => {
      return ctx.profiles.usage(input.id);
    }),

  create: onAccount({ needs: "profiles:manage" })
    .input(profileCreateInputSchema)
    .output(profileViewSchema)
    .mutation(async ({ ctx, input }) => {
      await refuseEditorWrite(ctx, input.agentId);
      return ctx.profiles.create(input);
    }),

  update: onAccount({ needs: "profiles:manage" })
    .input(profileUpdateInputSchema)
    .output(profileViewSchema)
    .mutation(async ({ ctx, input }) => {
      await refuseEditorWrite(ctx, input.agentId);
      return ctx.profiles.update(input);
    }),

  newAgentDefault: onAccount({ needs: "profiles:read" })
    .output(newAgentDefaultSchema)
    .query(({ ctx }) => ctx.profiles.newAgentDefault()),

  setNewAgentDefault: onAccount({ needs: "profiles:manage" })
    .input(setNewAgentDefaultInputSchema)
    .mutation(({ ctx, input }) => ctx.profiles.setNewAgentDefault(input)),

  delete: onAccount({ needs: "profiles:manage" })
    .input(profileIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      await refuseEditorWrite(ctx, input.agentId);
      return ctx.profiles.delete(input.id);
    }),
});

/** UNIT_BOUNDARY_DESCRIPTION: a write made from an agent runs in the agent's owner's context only for the owner. Anyone else is an Agent Editor, and an editor may reference a profile on the agent but never change the owner's set — its other agents point at it too. */
async function refuseEditorWrite(
  ctx: ApiContext,
  agentId: string | undefined,
): Promise<void> {
  if (agentId === undefined) return;
  const acting = await ctx.actOnAgent(
    agentTarget(agentId)!,
    "settings:manage",
    {
      path: "profiles",
      mutation: true,
    },
  );
  if (!acting.ok || acting.ctx !== ctx)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the agent's owner can save or change a profile; you can use this agent's owner's profiles as they are.",
    });
}
