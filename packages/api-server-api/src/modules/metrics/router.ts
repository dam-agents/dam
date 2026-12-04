import { t } from "../../trpc.js";
import { agentTarget, actsOnAgent } from "../../auth-procedures.js";
import { metricsOverviewInputSchema } from "./schemas.js";

export const metricsRouter = t.router({
  overview: actsOnAgent({
    needs: "metrics:read",
    input: metricsOverviewInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.metrics.overview(input);
  }),
});
