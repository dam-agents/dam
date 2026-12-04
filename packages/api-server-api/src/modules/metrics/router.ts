import { t } from "../../trpc.js";
import {
  agentTarget,
  onAgent,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import {
  metricsOverviewInputSchema,
  metricsSpendBreakdownInputSchema,
} from "./schemas.js";

export const metricsRouter = t.router({
  overview: onAgent(
    readBoundAgentProcedure,
    null,
    metricsOverviewInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    return ctx.metrics.overview(input);
  }),
  spendBreakdown: onAgent(
    readBoundAgentProcedure,
    null,
    metricsSpendBreakdownInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    return ctx.metrics.spendBreakdown(input);
  }),
});
