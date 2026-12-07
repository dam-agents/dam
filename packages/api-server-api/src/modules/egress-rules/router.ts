import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  acrossAgents,
  actsOnAgent,
  agentTarget,
} from "../../auth-procedures.js";
import {
  egressRuleApplyPresetInputSchema,
  egressRuleCreateInputSchema,
  egressRuleCurrentPresetInputSchema,
  egressRuleGetInputSchema,
  egressRuleListForAgentInputSchema,
  egressPlatformRuleInputSchema,
  egressRuleRevokeInputSchema,
  egressRuleUpdateInputSchema,
  egressChildEgressInputSchema,
  egressSetChildEgressInputSchema,
} from "./schemas.js";
import type { AgentTarget } from "../agents/agent-target.js";

function ruleTarget(ruleId: string): AgentTarget {
  return { kind: "egressRule", ruleId };
}

export const egressRulesRouter = t.router({
  listForAgent: actsOnAgent({
    needs: "egressRules:read",
    input: egressRuleListForAgentInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.egressRules.listForAgent(input.agentId);
  }),

  get: actsOnAgent({
    needs: "egressRules:read",
    input: egressRuleGetInputSchema,
    target: (input) => ruleTarget(input.id),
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

  currentPreset: actsOnAgent({
    needs: "egressRules:read",
    input: egressRuleCurrentPresetInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.egressRules.currentPreset(input.agentId);
  }),

  create: actsOnAgent({
    needs: "egressRules:manage",
    input: egressRuleCreateInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => ctx.egressRules.create(input)),

  update: actsOnAgent({
    needs: "egressRules:manage",
    input: egressRuleUpdateInputSchema,
    target: (input) => ruleTarget(input.id),
  }).mutation(({ ctx, input }) => ctx.egressRules.update(input)),

  revoke: actsOnAgent({
    needs: "egressRules:manage",
    input: egressRuleRevokeInputSchema,
    target: (input) => ruleTarget(input.id),
  }).mutation(({ ctx, input }) => ctx.egressRules.revoke(input.id)),

  applyPreset: actsOnAgent({
    needs: "egressRules:manage",
    input: egressRuleApplyPresetInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.egressRules.applyPreset(input.agentId, input.preset),
  ),

  platformRule: actsOnAgent({
    needs: "egressRules:read",
    input: egressPlatformRuleInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.egressRules.platformRule(input.agentId);
  }),

  restorePlatformRule: actsOnAgent({
    needs: "egressRules:manage",
    input: egressPlatformRuleInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => {
    return ctx.egressRules.restorePlatformRule(input.agentId);
  }),

  childEgress: actsOnAgent({
    needs: "egressRules:read",
    input: egressChildEgressInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.egressRules.childEgress(input.agentId);
  }),

  setChildEgress: actsOnAgent({
    needs: "egressRules:manage",
    input: egressSetChildEgressInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => {
    return ctx.egressRules.setChildEgress(input.agentId, input.on);
  }),

  trustedHosts: acrossAgents({ needs: "platform:read" }).query(({ ctx }) =>
    ctx.egressRules.trustedHosts(),
  ),
});
