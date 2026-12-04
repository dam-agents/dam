import { t } from "../../trpc.js";
import { acrossAgents } from "../../auth-procedures.js";
import { caseStudyIdInputSchema } from "./schemas.js";

export const caseStudiesRouter = t.router({
  list: acrossAgents({ needs: "caseStudies:read" }).query(({ ctx }) =>
    ctx.caseStudies.list(),
  ),
  get: acrossAgents({ needs: "caseStudies:read" })
    .input(caseStudyIdInputSchema)
    .query(({ ctx, input }) => ctx.caseStudies.get(input.id)),
  release: acrossAgents({ needs: "caseStudies:manage" })
    .input(caseStudyIdInputSchema)
    .mutation(({ ctx, input }) => ctx.caseStudies.release(input.id)),
});
