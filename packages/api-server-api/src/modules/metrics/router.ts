import { t } from "../../trpc.js";
import {
  checkAgentBinding,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import { metricsOverviewInputSchema } from "./schemas.js";

export const metricsRouter = t.router({
  overview: readBoundAgentProcedure
    .input(metricsOverviewInputSchema)
    .query(({ ctx, input }) => {
      if (input.agentId) checkAgentBinding(ctx, input.agentId);
      return ctx.metrics.overview(input);
    }),
});
