import { t } from "../../trpc.js";
import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  operatorProcedure,
  readBoundAgentProcedure,
  readOwnerProcedure,
} from "../../auth-procedures.js";
import {
  spendBreakdownInputSchema,
  spendCallsInputSchema,
  spendCeilingSetInputSchema,
  spendDailyInputSchema,
  spendSessionsInputSchema,
  spendSetLimitInputSchema,
  spendStatusInputSchema,
  spendSubAgentsInputSchema,
  spendTurnsInputSchema,
} from "./schemas.js";
import type { SpendLimitScope } from "./types.js";

function limitTarget(scope: SpendLimitScope) {
  return agentTarget("agentId" in scope ? scope.agentId : undefined);
}

export const spendRouter = t.router({
  daily: onAgent(
    readBoundAgentProcedure,
    "view",
    spendDailyInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    if (input.agentId) checkAgentBinding(ctx, input.agentId);
    return ctx.spend.daily(input);
  }),

  breakdown: onAgent(
    readBoundAgentProcedure,
    "view",
    spendBreakdownInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    if (input.agentId) checkAgentBinding(ctx, input.agentId);
    return ctx.spend.breakdown(input);
  }),

  sessions: onAgent(
    readBoundAgentProcedure,
    "view",
    spendSessionsInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.spend.sessions(input);
  }),

  subAgents: onAgent(
    readBoundAgentProcedure,
    "view",
    spendSubAgentsInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.spend.subAgents(input);
  }),

  turns: onAgent(
    readBoundAgentProcedure,
    "view",
    spendTurnsInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.spend.turns(input);
  }),

  calls: onAgent(
    readBoundAgentProcedure,
    "view",
    spendCallsInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.spend.calls(input);
  }),

  metering: readBoundAgentProcedure.query(({ ctx }) => ctx.spend.metering()),

  status: onAgent(readOwnerProcedure, "view", spendStatusInputSchema, (input) =>
    agentTarget(input?.agentId),
  ).query(({ ctx, input }) => {
    if (input?.agentId) checkAgentBinding(ctx, input.agentId);
    return ctx.spend.status(input);
  }),

  stopped: readBoundAgentProcedure.query(({ ctx }) => ctx.spend.stopped()),

  setLimit: onAgent(
    manageAgentsProcedure,
    "spendLimits",
    spendSetLimitInputSchema,
    (input) => limitTarget(input.scope),
  ).mutation(({ ctx, input }) => ctx.spend.setLimit(input)),

  ceilings: t.router({
    list: operatorProcedure.query(({ ctx }) => ctx.spendCeilings.list()),

    set: operatorProcedure
      .input(spendCeilingSetInputSchema)
      .mutation(({ ctx, input }) => ctx.spendCeilings.set(input)),
  }),
});
