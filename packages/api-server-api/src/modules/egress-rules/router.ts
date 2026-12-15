import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { onAgents, onAgent, agentRef } from "../../access-procedures.js";
import {
  egressRuleApplyPresetInputSchema,
  egressRuleCreateInputSchema,
  egressRuleCurrentPresetInputSchema,
  egressRuleGetInputSchema,
  egressRuleListForAgentInputSchema,
  egressPlatformRuleInputSchema,
  egressRuleRevokeInputSchema,
  egressRuleUpdateInputSchema,
  egressCopyInputSchema,
} from "./schemas.js";
import {
  egressProposalStatusInputSchema,
  egressProposeInputSchema,
} from "../approvals/schemas.js";
import type { AgentRef } from "../access/targets.js";

function ruleTarget(ruleId: string): AgentRef {
  return { kind: "egressRule", ruleId };
}

export const egressRulesRouter = t.router({
  listForAgent: onAgent({
    permission: "egressRules:read",
    input: egressRuleListForAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.egressRules.listForAgent(input.agentId);
  }),

  get: onAgent({
    permission: "egressRules:read",
    input: egressRuleGetInputSchema,
    agent: (input) => ruleTarget(input.id),
  }).query(async ({ ctx, input }) => {
    const rule = await ctx.egressRules.get(input.id);
    try {
    } catch {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "egress rule not found",
      });
    }
    return rule;
  }),

  currentPreset: onAgent({
    permission: "egressRules:read",
    input: egressRuleCurrentPresetInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.egressRules.currentPreset(input.agentId);
  }),

  create: onAgent({
    permission: "egressRules:manage",
    input: egressRuleCreateInputSchema,
    agent: (input) => agentRef(input.agentId),
    opens: {
      permission: "egressAllowances:manage",
      when: (input) => input.verdict === "allow",
    },
  }).mutation(({ ctx, input }) => ctx.egressRules.create(input)),

  update: onAgent({
    permission: "egressRules:manage",
    input: egressRuleUpdateInputSchema,
    agent: (input) => ruleTarget(input.id),
    opens: {
      permission: "egressAllowances:manage",
      when: (input) => input.verdict !== "deny",
    },
  }).mutation(({ ctx, input }) => ctx.egressRules.update(input)),

  revoke: onAgent({
    permission: "egressRules:manage",
    input: egressRuleRevokeInputSchema,
    agent: (input) => ruleTarget(input.id),
  }).mutation(({ ctx, input }) => ctx.egressRules.revoke(input.id)),

  applyPreset: onAgent({
    permission: "egressRules:manage",
    input: egressRuleApplyPresetInputSchema,
    agent: (input) => agentRef(input.agentId),
    opens: {
      permission: "egressAllowances:manage",
      when: (input) => input.preset !== "none",
    },
  }).mutation(({ ctx, input }) =>
    ctx.egressRules.applyPreset(input.agentId, input.preset),
  ),

  platformRule: onAgent({
    permission: "egressRules:read",
    input: egressPlatformRuleInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.egressRules.platformRule(input.agentId);
  }),

  restorePlatformRule: onAgent({
    permission: "egressRules:manage",
    input: egressPlatformRuleInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) => {
    return ctx.egressRules.restorePlatformRule(input.agentId);
  }),

  copy: onAgent({
    permission: "egressRules:manage",
    input: egressCopyInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.egressRules.copy(input.agentId, input.host),
  ),

  /* UNIT_BOUNDARY_DESCRIPTION: a network rule proposed for an Agent to its owner, as the Agent proposed one through its tool before: proposing takes `ownerRequests:manage` and writes no rule, only an approval the owner answers; its state is read on `egressRules:read`. */
  propose: onAgent({
    permission: "ownerRequests:manage",
    input: egressProposeInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input: { agentId, ...rule } }) =>
    ctx.egressProposals.propose(agentId, rule),
  ),

  proposalStatus: onAgent({
    permission: "egressRules:read",
    input: egressProposalStatusInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) =>
    ctx.egressProposals.status(input.agentId, input.id),
  ),

  trustedHosts: onAgents({ permission: "platform:read" }).query(({ ctx }) =>
    ctx.egressRules.trustedHosts(),
  ),

  insideHosts: onAgents({ permission: "platform:read" }).query(({ ctx }) =>
    ctx.egressRules.insideHosts(),
  ),
});
