import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  acrossAgents,
  actsOnAgent,
  agentTarget,
} from "../../auth-procedures.js";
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
import type { AgentTarget } from "../agents/agent-target.js";
import type { OnceSessionChoice, Schedule, ScheduleSpecOnce } from "./types.js";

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

function scheduleTarget(scheduleIds: readonly string[]): AgentTarget {
  return { kind: "schedules", scheduleIds };
}

export const schedulesRouter = t.router({
  list: actsOnAgent({
    needs: "schedules:read",
    input: scheduleListInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(async ({ ctx, input }) => {
    const schedules = await ctx.schedules.list(input.agentId);
    return schedules.map(toView);
  }),

  listForOwner: acrossAgents({ needs: "schedules:read" })
    .input(scheduleListForOwnerInputSchema)
    .query(async ({ ctx, input }) => {
      const schedules = await ctx.schedules.listForOwner(input?.limit);
      return schedules.map(toView);
    }),

  get: actsOnAgent({
    needs: "schedules:read",
    input: scheduleGetInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).query(async ({ ctx, input }) => {
    const sched = await ctx.schedules.get(input.id);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  createCron: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleCreateCronInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.createCron(input);
    return toView(sched);
  }),

  updateCron: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleUpdateCronInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.updateCron(input);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  createRRule: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleCreateRRuleInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.createRRule(input);
    return toView(sched);
  }),

  updateRRule: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleUpdateRRuleInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.updateRRule(input);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  createOnce: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleCreateOnceInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.createOnce(input);
    return toView(sched);
  }),

  updateOnce: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleUpdateOnceInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.updateOnce(input);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  delete: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleDeleteInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.schedules.delete(input.id)),

  toggle: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleToggleInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).mutation(async ({ ctx, input }) => {
    const sched = await ctx.schedules.toggle(input.id, input.enabled);
    if (!sched) throw new TRPCError({ code: "NOT_FOUND" });
    return toView(sched);
  }),

  clearSessionChoices: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleClearSessionChoicesInputSchema,
    target: (input) => scheduleTarget(input.ids),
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

  resetSession: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleResetSessionInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.schedules.resetSession(input.id)),

  runNow: actsOnAgent({
    needs: "schedules:manage",
    input: scheduleRunNowInputSchema,
    target: (input) => scheduleTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.schedules.runNow(input.id)),
});
