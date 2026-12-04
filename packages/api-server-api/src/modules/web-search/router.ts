import { t } from "../../trpc.js";
import {
  onAgent,
  agentTarget,
  manageAgentsProcedure,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import {
  webSearchSetRuleInputSchema,
  webSearchStateInputSchema,
} from "./schemas.js";

export const webSearchRouter = t.router({
  state: onAgent(
    readBoundAgentProcedure,
    "view",
    webSearchStateInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    return ctx.webSearch.state(input.agentId);
  }),

  setRule: onAgent(
    manageAgentsProcedure,
    "egressRules",
    webSearchSetRuleInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) => {
    return ctx.webSearch.setRule(input.agentId, input.verdict);
  }),
});
