import { t } from "../../trpc.js";
import { onAgentItself, onAgents } from "../../access-procedures.js";
import {
  caseStudyIdInputSchema,
  caseStudyInspectionFilterSchema,
  caseStudySubmitInputSchema,
  toCaseStudyInspectionFilter,
} from "./schemas.js";

export const caseStudiesRouter = t.router({
  list: onAgents({ permission: "caseStudies:read" }).query(({ ctx }) =>
    ctx.caseStudies.list(),
  ),
  get: onAgents({ permission: "caseStudies:read" })
    .input(caseStudyIdInputSchema)
    .query(({ ctx, input }) => ctx.caseStudies.get(input.id)),
  release: onAgents({ permission: "caseStudies:manage" })
    .input(caseStudyIdInputSchema)
    .mutation(({ ctx, input }) => ctx.caseStudies.release(input.id)),

  /* UNIT_BOUNDARY_DESCRIPTION: an Agent submits its own edition, a document for its owner that only the owner sees and releases, as it makes an artifact: on `artifacts:manage` on itself, from its own key alone. */
  submit: onAgentItself({ permission: "artifacts:manage" })
    .input(caseStudySubmitInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.caseStudyAgent.submit(ctx.agentItself, input),
    ),
  baseline: onAgentItself({ permission: "caseStudies:read" }).query(
    async ({ ctx }) => ({
      edition: await ctx.caseStudyAgent.baseline(ctx.agentItself),
    }),
  ),
  /* UNIT_BOUNDARY_DESCRIPTION: the editions released across the install, for an Agent whose owner carries the platform's inspector role; its service refuses every other Agent. */
  released: onAgentItself({ permission: "caseStudies:read" })
    .input(caseStudyInspectionFilterSchema)
    .query(async ({ ctx, input }) => ({
      editions: await ctx.caseStudyAgent.released(
        ctx.agentItself,
        toCaseStudyInspectionFilter(input),
      ),
    })),
  releasedEdition: onAgentItself({ permission: "caseStudies:read" })
    .input(caseStudyIdInputSchema)
    .query(async ({ ctx, input }) => ({
      edition: await ctx.caseStudyAgent.releasedEdition(
        ctx.agentItself,
        input.id,
      ),
    })),
});
