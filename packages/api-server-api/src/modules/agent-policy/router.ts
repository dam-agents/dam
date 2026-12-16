import { agentRef, onAgent } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import {
  agentPolicyForConnectionInputSchema,
  agentPolicyGetInputSchema,
  agentPolicySaveInputSchema,
} from "./schemas.js";

export const agentPolicyRouter = t.router({
  /* UNIT_BOUNDARY_DESCRIPTION: an Agent's policy and the rules Sentry split from it, read-only. Whoever may view the Agent may read it. */
  get: onAgent({
    permission: "agents:read",
    input: agentPolicyGetInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => ctx.agentPolicy.get(input)),

  /* UNIT_BOUNDARY_DESCRIPTION: the rules of an Agent's policy that decide its calls on one of its Connections, for its tool access, read-only. Whoever may view the Agent may read them; nothing here changes a rule. */
  forConnection: onAgent({
    permission: "agents:read",
    input: agentPolicyForConnectionInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => ctx.agentPolicy.forConnection(input)),

  /* UNIT_BOUNDARY_DESCRIPTION: saves the text of an Agent's policy as a new version. Only who may turn the Agent's Sentry switch may: the owner, never an editor or an Agent. The rules split from it are never written here. */
  save: onAgent({
    permission: "credentials:manage",
    input: agentPolicySaveInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) => ctx.agentPolicy.save(input)),
});
