import { t } from "../../trpc.js";
import {
  acrossAgents,
  actsOnAgent,
  agentTarget,
  onAccount,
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
  daily: actsOnAgent({
    needs: "spend:read",
    input: spendDailyInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.daily(input);
  }),

  breakdown: actsOnAgent({
    needs: "spend:read",
    input: spendBreakdownInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.breakdown(input);
  }),

  sessions: actsOnAgent({
    needs: "spend:read",
    input: spendSessionsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.sessions(input);
  }),

  subAgents: actsOnAgent({
    needs: "spend:read",
    input: spendSubAgentsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.subAgents(input);
  }),

  turns: actsOnAgent({
    needs: "spend:read",
    input: spendTurnsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.turns(input);
  }),

  calls: actsOnAgent({
    needs: "spend:read",
    input: spendCallsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.calls(input);
  }),

  metering: acrossAgents({ needs: "spend:read" }).query(({ ctx }) =>
    ctx.spend.metering(),
  ),

  status: actsOnAgent({
    needs: "spend:read",
    input: spendStatusInputSchema,
    target: (input) => agentTarget(input?.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.status(input);
  }),

  stopped: acrossAgents({ needs: "spend:read" }).query(({ ctx }) =>
    ctx.spend.stopped(),
  ),

  setLimit: actsOnAgent({
    needs: "spendLimits:manage",
    input: spendSetLimitInputSchema,
    target: (input) => limitTarget(input.scope),
  }).mutation(({ ctx, input }) => ctx.spend.setLimit(input)),

  ceilings: t.router({
    list: onAccount({ needs: "install:manage" }).query(({ ctx }) =>
      ctx.spendCeilings.list(),
    ),

    set: onAccount({ needs: "install:manage" })
      .input(spendCeilingSetInputSchema)
      .mutation(({ ctx, input }) => ctx.spendCeilings.set(input)),
  }),
});
