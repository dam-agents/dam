import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { onAgents, onAgent, agentRef } from "../../access-procedures.js";
import {
  scheduleCreateCronInputSchema,
  scheduleCreateOnceInputSchema,
  scheduleCreateRRuleInputSchema,
  scheduleDeleteInputSchema,
  scheduleGetInputSchema,
  scheduleListForOwnerInputSchema,
  scheduleListInputSchema,
  scheduleClearSessionChoicesInputSchema,
  scheduleResetSessionInputSchema,
  scheduleRunNowInputSchema,
  scheduleToggleInputSchema,
  scheduleUpdateCronInputSchema,
  scheduleUpdateOnceInputSchema,
  scheduleUpdateRRuleInputSchema,
} from "./schemas.js";
import {
  actingAgentOf,
  type AgentRef,
  type RequestAccess,
} from "../access/targets.js";
import type {
  OnceSessionChoice,
  Schedule,
  ScheduleCreator,
  ScheduleSpecOnce,
} from "./types.js";

function onceSessionChoice(spec: ScheduleSpecOnce): OnceSessionChoice {
  return spec.origin?.mode ?? "fresh";
}

function toView(sched: Schedule) {
  const base = {
    id: sched.id,
    name: sched.name,
    agentId: sched.agentId,
    type: sched.spec.type,
    task: sched.spec.task ?? null,
    precheck: sched.spec.precheck ?? null,
    harness: sched.spec.harness ?? null,
    model: sched.spec.model ?? null,
    profile: sched.spec.profile ?? null,
    platformSubagentProfile: sched.spec.platformSubagentProfile ?? null,
    platformSubagentSettings: sched.spec.platformSubagentSettings ?? null,
    settings: sched.spec.settings ?? null,
    migrationNote: sched.spec.migrationNote ?? null,
    sessionTitle: sched.spec.sessionTitle ?? null,
    enabled: sched.spec.enabled,
    sessionMode: sched.spec.sessionMode,
    createdBy: sched.spec.createdBy,
    status: sched.status ?? null,
  };
  const spec = sched.spec;
  switch (spec.type) {
    case "cron":
      return {
        ...base,
        cron: spec.cron,
        rrule: null,
        inSession: null,
        at: null,
        timezone: null,
        quietHours: [],
      };
    case "rrule":
      return {
        ...base,
        cron: null,
        rrule: spec.rrule,
        inSession: null,
        at: null,
        timezone: spec.timezone,
        quietHours: spec.quietHours ?? [],
      };
    case "once":
      return {
        ...base,
        cron: null,
        rrule: null,
        inSession: onceSessionChoice(spec),
        at: spec.at,
        timezone: spec.timezone,
        quietHours: [],
      };
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: who a new schedule is made by. An Agent's key makes an agent's schedule, which the service holds to the Agent's limits; anyone else makes a user's. */
function creatorOf(access: RequestAccess): ScheduleCreator {
  return actingAgentOf(access) === undefined ? "user" : "agent";
}

function scheduleTarget(scheduleIds: readonly string[]): AgentRef {
  return { kind: "schedules", scheduleIds };
}

export const schedulesRouter = t.router({
  list: onAgent({
    permission: "schedules:read",
    input: scheduleListInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(async ({ ctx, input }) => {
    const schedules = await ctx.schedules.list(input.agentId);
    return schedules.map(toView);
  }),

  listForOwner: onAgents({ permission: "schedules:read" })
    .input(scheduleListForOwnerInputSchema)
    .query(async ({ ctx, input }) => {
      const schedules = await ctx.schedules.listForOwner(input?.limit);
      return schedules.map(toView);
    }),

  get: onAgent({
    permission: "schedules:read",
    input: scheduleGetInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).query(async ({ ctx, input }) => {
    const sched = await ctx.schedules.get(input.id);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  createCron: onAgent({
    permission: "schedules:manage",
    input: scheduleCreateCronInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.createCron(input, creatorOf(ctx.access));
    return toView(sched);
  }),

  updateCron: onAgent({
    permission: "schedules:manage",
    input: scheduleUpdateCronInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.updateCron(input);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  createRRule: onAgent({
    permission: "schedules:manage",
    input: scheduleCreateRRuleInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.createRRule(input, creatorOf(ctx.access));
    return toView(sched);
  }),

  updateRRule: onAgent({
    permission: "schedules:manage",
    input: scheduleUpdateRRuleInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.updateRRule(input);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  createOnce: onAgent({
    permission: "schedules:manage",
    input: scheduleCreateOnceInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    const { origin, ...once } = input;
    const sched = await ctx.schedules.createOnce(
      once,
      creatorOf(ctx.access),
      ...(origin ? [origin] : []),
    );
    return toView(sched);
  }),

  updateOnce: onAgent({
    permission: "schedules:manage",
    input: scheduleUpdateOnceInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.updateOnce(input);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  delete: onAgent({
    permission: "schedules:manage",
    input: scheduleDeleteInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.schedules.delete(input.id)),

  toggle: onAgent({
    permission: "schedules:manage",
    input: scheduleToggleInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.toggle(input.id, input.enabled);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  clearSessionChoices: onAgent({
    permission: "schedules:manage",
    input: scheduleClearSessionChoicesInputSchema,
    agent: (input) => scheduleTarget(input.ids),
  }).mutation(async ({ ctx, input }) => {
    const failed: { id: string; reason: string }[] = [];
    for (const id of input.ids) {
      try {
        if (!(await ctx.schedules.clearSessionChoices(id)))
          failed.push({ id, reason: "schedule not found" });
      } catch (err) {
        failed.push({
          id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { failed };
  }),

  resetSession: onAgent({
    permission: "schedules:manage",
    input: scheduleResetSessionInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.schedules.resetSession(input.id)),

  runNow: onAgent({
    permission: "schedules:manage",
    input: scheduleRunNowInputSchema,
    agent: (input) => scheduleTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.schedules.runNow(input.id)),
});
