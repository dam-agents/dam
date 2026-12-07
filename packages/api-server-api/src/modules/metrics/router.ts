import { t } from "../../trpc.js";
import { agentRef, onAgent } from "../../access-procedures.js";
import { metricsOverviewInputSchema } from "./schemas.js";

export const metricsRouter = t.router({
  overview: onAgent({
    permission: "metrics:read",
    input: metricsOverviewInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.metrics.overview(input);
  }),
});
