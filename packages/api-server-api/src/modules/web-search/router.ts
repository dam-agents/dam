import { t } from "../../trpc.js";
import { actsOnAgent, agentTarget } from "../../auth-procedures.js";
import {
  webSearchSetRuleInputSchema,
  webSearchStateInputSchema,
} from "./schemas.js";

export const webSearchRouter = t.router({
  state: actsOnAgent({
    needs: "egressRules:read",
    input: webSearchStateInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.webSearch.state(input.agentId);
  }),

  setRule: actsOnAgent({
    needs: "egressRules:manage",
    input: webSearchSetRuleInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => {
    return ctx.webSearch.setRule(input.agentId, input.verdict);
  }),
});
