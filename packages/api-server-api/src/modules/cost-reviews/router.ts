import { onAccount } from "../../auth-procedures.js";
import { t } from "../../trpc.js";

import {
  costReviewDismissInputSchema,
  costReviewStartInputSchema,
} from "./schemas.js";

export const costReviewsRouter = t.router({
  start: onAccount({ needs: "costReviews:manage" })
    .input(costReviewStartInputSchema)
    .mutation(({ ctx, input }) => ctx.costReviews.start(input.agentId)),

  dismiss: onAccount({ needs: "costReviews:manage" })
    .input(costReviewDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.costReviews.dismiss(input.agentIds)),
});
