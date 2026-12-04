import { t } from "../../trpc.js";
import { actsOnAgent, agentTarget } from "../../auth-procedures.js";
import {
  metricsOverviewInputSchema,
  metricsSpendBreakdownInputSchema,
} from "./schemas.js";

export const metricsRouter = t.router({
  overview: actsOnAgent({
    needs: "metrics:read",
    input: metricsOverviewInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.metrics.overview(input);
  }),
  spendBreakdown: actsOnAgent({
    needs: "metrics:read",
    input: metricsSpendBreakdownInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.metrics.spendBreakdown(input);
  }),
});
