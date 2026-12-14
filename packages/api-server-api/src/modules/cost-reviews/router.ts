import { onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";

import {
  costReviewDismissInputSchema,
  costReviewStartInputSchema,
} from "./schemas.js";

export const costReviewsRouter = t.router({
  start: onAccount({ permission: "costReviews:manage" })
    .input(costReviewStartInputSchema)
    .mutation(({ ctx, input }) => ctx.costReviews.start(input.agentId)),

  dismiss: onAccount({ permission: "costReviews:manage" })
    .input(costReviewDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.costReviews.dismiss(input.agentIds)),
});
