import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { acrossAgents, onAccount } from "../../auth-procedures.js";
import { toAgentView } from "../agents/view.js";
import {
  kitUpdateAgentInputSchema,
  starterKitApplyInputSchema,
  starterKitApplyToAgentInputSchema,
  starterKitGetInputSchema,
  starterKitInspectInputSchema,
} from "./schemas.js";

export const starterKitsRouter = t.router({
  list: acrossAgents({ needs: "platform:read" }).query(({ ctx }) =>
    ctx.starterKits.list(),
  ),

  get: acrossAgents({ needs: "platform:read" })
    .input(starterKitGetInputSchema)
    .query(async ({ ctx, input }) => {
      const kit = await ctx.starterKits.get(input.catalog, input.id);
      if (!kit) throw new TRPCError({ code: "NOT_FOUND" });
      return kit;
    }),

  inspect: onAccount({ needs: "kits:read" })
    .input(starterKitInspectInputSchema)
    .query(({ ctx, input }) => ctx.starterKits.inspect(input.url)),

  create: onAccount({ needs: "kits:manage" })
    .input(starterKitApplyInputSchema)
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.starterKits.apply(input);
      return {
        ...result,
        agent: {
          ...toAgentView(result.agent),
          ...(result.agent.defaultProvider && {
            defaultProvider: result.agent.defaultProvider,
          }),
          ...(result.agent.startsOn && { startsOn: result.agent.startsOn }),
        },
      };
    }),

  applyToAgent: onAccount({ needs: "kits:manage" })
    .input(starterKitApplyToAgentInputSchema)
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.starterKits.applyToAgent(input);
      return { ...result, agent: toAgentView(result.agent) };
    }),

  updates: onAccount({ needs: "kits:read" }).query(({ ctx }) =>
    ctx.starterKits.updates(),
  ),

  updateChanges: onAccount({ needs: "kits:read" })
    .input(kitUpdateAgentInputSchema)
    .query(({ ctx, input }) => ctx.starterKits.updateChanges(input.agentId)),

  startUpdate: onAccount({ needs: "kits:manage" })
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.starterKits.startUpdate(input.agentId)),

  skipUpdate: onAccount({ needs: "kits:manage" })
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.starterKits.skipUpdate(input.agentId)),
});
