import { operateOwnerProcedure } from "../../auth-procedures.js";
import { t } from "../../trpc.js";

import {
  costReviewDismissInputSchema,
  costReviewStartInputSchema,
} from "./schemas.js";

export const costReviewsRouter = t.router({
  start: operateOwnerProcedure
    .input(costReviewStartInputSchema)
    .mutation(({ ctx, input }) => ctx.costReviews.start(input.agentId)),

  dismiss: operateOwnerProcedure
    .input(costReviewDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.costReviews.dismiss(input.agentIds)),
});
