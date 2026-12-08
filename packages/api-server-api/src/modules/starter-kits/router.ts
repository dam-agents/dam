import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  manageAgentsProcedure,
  readBoundAgentProcedure,
  readOwnerProcedure,
} from "../../auth-procedures.js";
import { toAgentView } from "../agents/view.js";
import {
  kitUpdateAgentInputSchema,
  starterKitApplyInputSchema,
  starterKitApplyToAgentInputSchema,
  starterKitGetInputSchema,
  starterKitInspectInputSchema,
} from "./schemas.js";

export const starterKitsRouter = t.router({
  list: readBoundAgentProcedure.query(({ ctx }) => ctx.starterKits.list()),

  get: readBoundAgentProcedure
    .input(starterKitGetInputSchema)
    .query(async ({ ctx, input }) => {
      const kit = await ctx.starterKits.get(input.catalog, input.id);
      if (!kit) throw new TRPCError({ code: "NOT_FOUND" });
      return kit;
    }),

  inspect: readOwnerProcedure
    .input(starterKitInspectInputSchema)
    .query(({ ctx, input }) => ctx.starterKits.inspect(input.url)),

  create: manageAgentsProcedure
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

  applyToAgent: manageAgentsProcedure
    .input(starterKitApplyToAgentInputSchema)
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.starterKits.applyToAgent(input);
      return { ...result, agent: toAgentView(result.agent) };
    }),

  updates: readOwnerProcedure.query(({ ctx }) => ctx.starterKits.updates()),

  updateChanges: readOwnerProcedure
    .input(kitUpdateAgentInputSchema)
    .query(({ ctx, input }) => ctx.starterKits.updateChanges(input.agentId)),

  startUpdate: manageAgentsProcedure
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.starterKits.startUpdate(input.agentId)),

  skipUpdate: manageAgentsProcedure
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.starterKits.skipUpdate(input.agentId)),
});
