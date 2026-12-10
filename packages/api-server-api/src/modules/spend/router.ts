import { t } from "../../trpc.js";
import {
  onAccount,
  onAgents,
  onAgent,
  agentRef,
  onInstall,
} from "../../access-procedures.js";
import {
  spendBreakdownInputSchema,
  spendCallsInputSchema,
  spendCeilingSetInputSchema,
  spendDailyInputSchema,
  spendSessionsInputSchema,
  spendSetAccountLimitInputSchema,
  spendSetLimitInputSchema,
  spendStatusInputSchema,
  spendSubAgentsInputSchema,
  spendTurnsInputSchema,
} from "./schemas.js";

export const spendRouter = t.router({
  daily: onAgent({
    permission: "spend:read",
    input: spendDailyInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.daily(input);
  }),

  breakdown: onAgent({
    permission: "spend:read",
    input: spendBreakdownInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.breakdown(input);
  }),

  sessions: onAgent({
    permission: "spend:read",
    input: spendSessionsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.sessions(input);
  }),

  subAgents: onAgent({
    permission: "spend:read",
    input: spendSubAgentsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.subAgents(input);
  }),

  turns: onAgent({
    permission: "spend:read",
    input: spendTurnsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.turns(input);
  }),

  calls: onAgent({
    permission: "spend:read",
    input: spendCallsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.calls(input);
  }),

  metering: onAgents({ permission: "spend:read" }).query(({ ctx }) =>
    ctx.spend.metering(),
  ),

  status: onAgent({
    permission: "spend:read",
    input: spendStatusInputSchema,
    agent: (input) => agentRef(input?.agentId),
  }).query(({ ctx, input }) => {
    return ctx.spend.status(input);
  }),

  stopped: onAgents({ permission: "spend:read" }).query(({ ctx }) =>
    ctx.spend.stopped(),
  ),

  setLimit: onAgent({
    permission: "spendLimits:manage",
    input: spendSetLimitInputSchema,
    agent: (input) => agentRef(input.scope.agentId),
  }).mutation(({ ctx, input }) => ctx.spend.setLimit(input)),

  setAccountLimit: onAccount({ permission: "spendLimits:manage" })
    .input(spendSetAccountLimitInputSchema)
    .mutation(({ ctx, input }) => ctx.spend.setAccountLimit(input)),

  ceilings: t.router({
    list: onInstall({ permission: "install:manage" }).query(({ ctx }) =>
      ctx.spendCeilings.list(),
    ),

    set: onInstall({ permission: "install:manage" })
      .input(spendCeilingSetInputSchema)
      .mutation(({ ctx, input }) => ctx.spendCeilings.set(input)),
  }),
});
