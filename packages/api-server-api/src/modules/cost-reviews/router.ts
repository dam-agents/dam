import { onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { refuseWithheld } from "../access/denial-error.js";

import {
  costReviewDismissInputSchema,
  costReviewStartInputSchema,
} from "./schemas.js";

export const costReviewsRouter = t.router({
  start: onAccount({ permission: "costReviews:manage" })
    .input(costReviewStartInputSchema)
    .mutation(({ ctx, input }) => {
      refuseWithheld(ctx.access, "costReviews:manage", input.agentId);
      return ctx.costReviews.start(input.agentId);
    }),

  dismiss: onAccount({ permission: "costReviews:manage" })
    .input(costReviewDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.costReviews.dismiss(input.agentIds)),
});
