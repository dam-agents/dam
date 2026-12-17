import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { refuseWithheld } from "../access/denial-error.js";
import {
  agentRef,
  onAccount,
  onAgent,
  onAgents,
} from "../../access-procedures.js";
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
      refuseWithheld(ctx.access, "kits:manage", input.agentId);
      const result = await ctx.starterKits.applyToAgent(input);
      return { ...result, agent: toAgentView(result.agent) };
    }),

  updates: onAccount({ permission: "kits:read" }).query(({ ctx }) =>
    ctx.starterKits.updates(),
  ),

  updateChanges: onAccount({ permission: "kits:read" })
    .input(kitUpdateAgentInputSchema)
    .query(({ ctx, input }) => {
      refuseWithheld(ctx.access, "kits:read", input.agentId);
      return ctx.starterKits.updateChanges(input.agentId);
    }),

  startUpdate: onAccount({ permission: "kits:manage" })
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => {
      refuseWithheld(ctx.access, "kits:manage", input.agentId);
      return ctx.starterKits.startUpdate(input.agentId);
    }),

  skipUpdate: onAccount({ permission: "kits:manage" })
    .input(kitUpdateAgentInputSchema)
    .mutation(({ ctx, input }) => {
      refuseWithheld(ctx.access, "kits:manage", input.agentId);
      return ctx.starterKits.skipUpdate(input.agentId);
    }),

  /* UNIT_BOUNDARY_DESCRIPTION: an Agent's onboarding holds its schedules until it is complete, so what is reported of its onboarding, and of a Kit Update, which brings the kit's schedules too, is decided on `schedules:manage` on the Agent the input names: whoever may manage its schedules may report it. */
  setOnboardingChecklist: onAgent({
    permission: "schedules:manage",
    input: onboardingChecklistInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.kitReports.setOnboardingChecklist(input.agentId, input.steps),
  ),

  completeOnboardingStep: onAgent({
    permission: "schedules:manage",
    input: onboardingStepInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.kitReports.completeOnboardingStep(input.agentId, input.id),
  ),

  completeOnboarding: onAgent({
    permission: "schedules:manage",
    input: kitUpdateAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.kitReports.completeOnboarding(input.agentId),
  ),

  reportUpdated: onAgent({
    permission: "schedules:manage",
    input: kitUpdateReportInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.kitReports.reportUpdated(input.agentId, input.commit),
  ),

  cancelUpdate: onAgent({
    permission: "schedules:manage",
    input: kitUpdateAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) => ctx.kitReports.cancelUpdate(input.agentId)),
});
