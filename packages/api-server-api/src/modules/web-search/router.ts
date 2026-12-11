import { t } from "../../trpc.js";
import { onAgent, agentRef } from "../../access-procedures.js";
import {
  webSearchSetRuleInputSchema,
  webSearchStateInputSchema,
} from "./schemas.js";

export const webSearchRouter = t.router({
  state: onAgent({
    permission: "egressRules:read",
    input: webSearchStateInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.webSearch.state(input.agentId);
  }),

  setRule: onAgent({
    permission: "egressRules:manage",
    input: webSearchSetRuleInputSchema,
    agent: (input) => agentRef(input.agentId),
    opens: {
      permission: "egressAllowances:manage",
      when: (input) => input.verdict === "allow",
    },
  }).mutation(({ ctx, input }) => {
    return ctx.webSearch.setRule(input.agentId, input.verdict);
  }),
});
