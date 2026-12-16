import { agentRef, onAgent, onInstall } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import {
  companyPolicySaveInputSchema,
  companyRulesForAgentInputSchema,
} from "./schemas.js";

export const companyPolicyRouter = t.router({
  get: onInstall({ permission: "install:manage" }).query(({ ctx }) =>
    ctx.companyPolicy.get(),
  ),

  save: onInstall({ permission: "install:manage" })
    .input(companyPolicySaveInputSchema)
    .mutation(({ ctx, input }) => ctx.companyPolicy.save(input)),

  /* UNIT_BOUNDARY_DESCRIPTION: the company rules that decide one Agent's calls on one of its Connections, for its tool access, read-only. Whoever may view the Agent may read them; nothing here changes a rule. */
  forAgent: onAgent({
    permission: "agents:read",
    input: companyRulesForAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => ctx.companyRules.forAgent(input)),
});
