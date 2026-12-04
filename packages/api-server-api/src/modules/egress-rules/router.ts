import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  readBoundAgentProcedure,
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
import type { AgentTarget } from "../agents/permissions.js";

function ruleTarget(ruleId: string): AgentTarget {
  return { kind: "egressRule", ruleId };
}

export const egressRulesRouter = t.router({
  listForAgent: onAgent(
    readBoundAgentProcedure,
    "view",
    egressRuleListForAgentInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.egressRules.listForAgent(input.agentId);
  }),

  get: onAgent(
    readBoundAgentProcedure,
    "view",
    egressRuleGetInputSchema,
    (input) => ruleTarget(input.id),
  ).query(async ({ ctx, input }) => {
    const rule = await ctx.egressRules.get(input.id);
    try {
      checkAgentBinding(ctx, rule.agentId);
    } catch {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "egress rule not found",
      });
    }
    return rule;
  }),

  currentPreset: onAgent(
    readBoundAgentProcedure,
    "view",
    egressRuleCurrentPresetInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.egressRules.currentPreset(input.agentId);
  }),

  create: onAgent(
    manageAgentsProcedure,
    "egressRules",
    egressRuleCreateInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) => ctx.egressRules.create(input)),

  update: onAgent(
    manageAgentsProcedure,
    "egressRules",
    egressRuleUpdateInputSchema,
    (input) => ruleTarget(input.id),
  ).mutation(({ ctx, input }) => ctx.egressRules.update(input)),

  revoke: onAgent(
    manageAgentsProcedure,
    "egressRules",
    egressRuleRevokeInputSchema,
    (input) => ruleTarget(input.id),
  ).mutation(({ ctx, input }) => ctx.egressRules.revoke(input.id)),

  applyPreset: onAgent(
    manageAgentsProcedure,
    "egressRules",
    egressRuleApplyPresetInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) =>
    ctx.egressRules.applyPreset(input.agentId, input.preset),
  ),

  platformRule: onAgent(
    readBoundAgentProcedure,
    "view",
    egressPlatformRuleInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.egressRules.platformRule(input.agentId);
  }),

  restorePlatformRule: onAgent(
    manageAgentsProcedure,
    "egressRules",
    egressPlatformRuleInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.egressRules.restorePlatformRule(input.agentId);
  }),

  childEgress: onAgent(
    readBoundAgentProcedure,
    "view",
    egressChildEgressInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.egressRules.childEgress(input.agentId);
  }),

  setChildEgress: onAgent(
    manageAgentsProcedure,
    "egressRules",
    egressSetChildEgressInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.egressRules.setChildEgress(input.agentId, input.on);
  }),

  trustedHosts: readBoundAgentProcedure.query(({ ctx }) =>
    ctx.egressRules.trustedHosts(),
  ),
});
