import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { onAgentItself, onAgents, onAccount } from "../../access-procedures.js";
import { toAgentView } from "../agents/view.js";
import {
  kitUpdateAgentInputSchema,
  kitUpdateReportInputSchema,
  onboardingChecklistInputSchema,
  onboardingStepInputSchema,
  starterKitApplyInputSchema,
  starterKitApplyToAgentInputSchema,
  starterKitGetInputSchema,
  starterKitInspectInputSchema,
} from "./schemas.js";

export const starterKitsRouter = t.router({
  list: onAgents({ permission: "platform:read" }).query(({ ctx }) =>
    ctx.starterKits.list(),
  ),

  featured: onAgents({ permission: "platform:read" }).query(({ ctx }) =>
    ctx.starterKits.featured(),
  ),

  get: onAgents({ permission: "platform:read" })
    .input(starterKitGetInputSchema)
    .query(async ({ ctx, input }) => {
      const kit = await ctx.starterKits.get(input.catalog, input.id);
      if (!kit) throw new TRPCError({ code: "NOT_FOUND" });
      return kit;
    }),

  inspect: onAccount({ permission: "kits:read" })
    .input(starterKitInspectInputSchema)
    .query(({ ctx, input }) => ctx.starterKits.inspect(input.url)),

  create: onAccount({ permission: "kits:manage" })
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

  applyToAgent: onAccount({ permission: "kits:manage" })
    .input(starterKitApplyToAgentInputSchema)
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.starterKits.applyToAgent(input);
      return { ...result, agent: toAgentView(result.agent) };
    }),

  updates: onAccount({ permission: "kits:read" }).query(({ ctx }) =>
    ctx.starterKits.updates(),
  ),

  updateChanges: onAccount({ permission: "kits:read" })
    .input(kitUpdateAgentInputSchema)
    .query(({ ctx, input }) => ctx.starterKits.updateChanges(input.agentId)),

  startUpdate: onAccount({ permission: "kits:manage" })
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.starterKits.startUpdate(input.agentId)),

  skipUpdate: onAccount({ permission: "kits:manage" })
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.starterKits.skipUpdate(input.agentId)),

  /* UNIT_BOUNDARY_DESCRIPTION: an Agent's onboarding holds its schedules until it is complete, so what it reports of its onboarding, and of a Kit Update, which brings the kit's schedules too, is decided on `schedules:manage` on itself, from its own key alone. */
  setOnboardingChecklist: onAgentItself({ permission: "schedules:manage" })
    .input(onboardingChecklistInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.kitReports.setOnboardingChecklist(ctx.agentItself, input.steps),
    ),

  completeOnboardingStep: onAgentItself({ permission: "schedules:manage" })
    .input(onboardingStepInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.kitReports.completeOnboardingStep(ctx.agentItself, input.id),
    ),

  completeOnboarding: onAgentItself({
    permission: "schedules:manage",
  }).mutation(({ ctx }) => ctx.kitReports.completeOnboarding(ctx.agentItself)),

  reportUpdated: onAgentItself({ permission: "schedules:manage" })
    .input(kitUpdateReportInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.kitReports.reportUpdated(ctx.agentItself, input.commit),
    ),

  cancelUpdate: onAgentItself({ permission: "schedules:manage" }).mutation(
    ({ ctx }) => ctx.kitReports.cancelUpdate(ctx.agentItself),
  ),
});
