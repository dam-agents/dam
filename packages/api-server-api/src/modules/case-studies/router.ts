import { t } from "../../trpc.js";
import { onAgents } from "../../access-procedures.js";
import { caseStudyIdInputSchema } from "./schemas.js";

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
});
