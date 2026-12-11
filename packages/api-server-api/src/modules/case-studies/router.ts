import { t } from "../../trpc.js";
import { agentRef, onAgent, onAgents } from "../../access-procedures.js";
import {
  caseStudyAgentInputSchema,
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

  /* UNIT_BOUNDARY_DESCRIPTION: an Agent's edition, a document for its owner that only the owner sees and releases, submitted as an artifact is made: on `artifacts:manage` on the Agent the input names. */
  submit: onAgent({
    permission: "artifacts:manage",
    input: caseStudySubmitInputSchema.extend(caseStudyAgentInputSchema.shape),
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input: { agentId, ...edition } }) =>
    ctx.caseStudyAgent.submit(agentId, edition),
  ),
  baseline: onAgent({
    permission: "caseStudies:read",
    input: caseStudyAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(async ({ ctx, input }) => ({
    edition: await ctx.caseStudyAgent.baseline(input.agentId),
  })),
  /* UNIT_BOUNDARY_DESCRIPTION: the editions released across the install, through an Agent whose owner carries the platform's inspector role; its service refuses every other Agent. */
  released: onAgent({
    permission: "caseStudies:read",
    input: caseStudyInspectionFilterSchema.extend(
      caseStudyAgentInputSchema.shape,
    ),
    agent: (input) => agentRef(input.agentId),
  }).query(async ({ ctx, input: { agentId, ...filter } }) => ({
    editions: await ctx.caseStudyAgent.released(
      agentId,
      toCaseStudyInspectionFilter(filter),
    ),
  })),
  releasedEdition: onAgent({
    permission: "caseStudies:read",
    input: caseStudyIdInputSchema.extend(caseStudyAgentInputSchema.shape),
    agent: (input) => agentRef(input.agentId),
  }).query(async ({ ctx, input }) => ({
    edition: await ctx.caseStudyAgent.releasedEdition(input.agentId, input.id),
  })),
});
