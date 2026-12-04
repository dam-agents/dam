import { TRPCError } from "@trpc/server";
import { isPlatformSubagentSetting } from "agent-runtime-api";
import type {
  Schedule,
  SchedulesService,
  ScheduleCreator,
  ScheduleCreateCronInput,
  ScheduleCreateOnceInput,
  ScheduleOnceOrigin,
  ScheduleCreateRRuleInput,
  ScheduleSpec,
  ScheduleUpdateOnceInput,
  ScheduleUpdateCronInput,
  ScheduleUpdateRRuleInput,
} from "api-server-api";
import { OnceResult, SPEC_VERSION } from "api-server-api";
import type {
  ScheduleScope,
  SchedulesRepository,
} from "../infrastructure/schedules-repository.js";
import type { RunNowResult, SchedulerRunner } from "./scheduler-runner.js";
import {
  nextFire,
  validateCron,
  validateRRule,
  validateTimezone,
} from "../domain/recurrences.js";
import { resolveOnceMoment } from "../domain/once.js";
import { securityLog } from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";
import type { ProfileResolver } from "../../profiles/index.js";
import { composedSubagent } from "../../harness-config/domain/session-pair.js";

const RUN_NOW_REFUSAL: Record<Exclude<RunNowResult, "started">, string> = {
  "onboarding-pending": "the agent has not finished onboarding yet",
  "agent-disabled": "the agent is disabled. Enable it to run its schedules",
  "spend-limit":
    "the agent reached its spend limit for today. Continue the limit, or wait until midnight UTC",
  "spend-ceiling":
    "the agent's owner reached the spend ceiling for today. The platform operator can raise it; otherwise wait until midnight UTC",
  "no-default-model":
    "the agent has no model provider it can run on: connect one on its Providers page",
  "default-pending":
    "the agent is still setting up its model. Try again in a minute",
};

export interface AgentOnceLimits {
  maxOpen: number;
  maxPerHour: number;
}

const HOUR_MS = 60 * 60 * 1000;

function badRequest(message: string): TRPCError {
  return new TRPCError({ code: "BAD_REQUEST", message });
}

function resolveMoment(
  at: string | undefined,
  timezone: string,
  now: Date,
): Date {
  try {
    return resolveOnceMoment(at, timezone, now);
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : "invalid time");
  }
}

function withStopReason(schedule: Schedule): Schedule {
  if (
    schedule.spec.type === "once" ||
    !schedule.spec.enabled ||
    schedule.status?.nextRun
  )
    return schedule;
  const next = nextFire(schedule.spec, new Date());
  if (next.kind !== "stopped") return schedule;
  return {
    ...schedule,
    status: { ...schedule.status, stopReason: next.reason },
  };
}

function asBadRequest(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: e instanceof Error ? e.message : "invalid schedule",
    });
  }
}

function choicesOf(input: {
  harness?: string | null;
  model?: string | null;
  settings?: Record<string, string> | null;
  profile?: string | null;
}): {
  harness?: string;
  model?: string;
  settings?: Record<string, string>;
  profile?: string;
} {
  if (input.profile) return { profile: input.profile };
  return {
    ...(input.harness ? { harness: input.harness } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.settings ? { settings: input.settings } : {}),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a schedule names a profile or holds its own values, never both (the repository stores no values beside a profile). A value given while it names one, or a null profile, detaches it, keeping the values it ran on for the choices not given. */
function applyProfile(
  spec: { profile?: string },
  input: {
    profile?: string | null;
    harness?: string | null;
    model?: string | null;
    settings?: Record<string, string> | null;
  },
): void {
  if (input.profile) spec.profile = input.profile;
  else if (
    input.profile === null ||
    [input.harness, input.model, input.settings].some((v) => v != null)
  )
    delete spec.profile;
}

/* UNIT_BOUNDARY_DESCRIPTION: the subagent slot as a chat default keeps it (D124): a named profile, or the platform sub-agent values a pick's settings carry, kept apart from the primary's settings; neither is the agent picking. An omitted reference whose settings carry no such values leaves the slot as it is. */
function applySubagent(
  spec: {
    profile?: string;
    settings?: Record<string, string>;
    platformSubagentProfile?: string;
    platformSubagentSettings?: Record<string, string>;
  },
  input: {
    platformSubagentProfile?: string | null;
    settings?: Record<string, string> | null;
  },
): void {
  const subagent = (settings: Record<string, string>, own: boolean) =>
    Object.fromEntries(
      Object.entries(settings).filter(
        ([id]) => isPlatformSubagentSetting(id) === own,
      ),
    );
  if (spec.settings) {
    const primary = subagent(spec.settings, false);
    const inline = subagent(spec.settings, true);
    if (Object.keys(primary).length > 0) spec.settings = primary;
    else delete spec.settings;
    /* UNIT_BOUNDARY_DESCRIPTION: a row written before the split keeps its subagent values inline; they move to the slot rather than going with an unrelated edit. */
    if (
      Object.keys(inline).length > 0 &&
      !spec.platformSubagentProfile &&
      !spec.platformSubagentSettings
    )
      spec.platformSubagentSettings = inline;
  }
  const own = input.settings ? subagent(input.settings, true) : {};
  const held = Object.keys(own).length > 0;
  const reference =
    input.platformSubagentProfile !== undefined
      ? input.platformSubagentProfile
      : held
        ? null
        : undefined;
  if (reference === undefined) return;
  delete spec.platformSubagentProfile;
  delete spec.platformSubagentSettings;
  if (reference) spec.platformSubagentProfile = reference;
  else if (held) spec.platformSubagentSettings = own;
}

type SpecChoices = {
  profile?: string;
  harness?: string;
  model?: string;
  settings?: Record<string, string>;
  platformSubagentProfile?: string;
  platformSubagentSettings?: Record<string, string>;
};

/* UNIT_BOUNDARY_DESCRIPTION: a schedule's choices as its fire composes them: the primary's profile or its own values, with the subagent's own values merged into the settings, as a run merges them. */
function composedChoices(spec: SpecChoices) {
  const settings =
    spec.settings || spec.platformSubagentSettings
      ? { ...spec.settings, ...spec.platformSubagentSettings }
      : undefined;
  return choicesOf({ ...spec, settings });
}

function choicesChanged(spec: SpecChoices, current: SpecChoices): boolean {
  return (
    JSON.stringify([composedChoices(spec), spec.platformSubagentSettings]) !==
    JSON.stringify([composedChoices(current), current.platformSubagentSettings])
  );
}

export function createSchedulesService(deps: {
  repo: SchedulesRepository;
  runner: SchedulerRunner;
  owner: string;
  agentBinding: readonly string[] | "*";
  /* UNIT_BOUNDARY_DESCRIPTION: who makes a schedule when the caller names no one: an Agent when the caller is one, as a call with an Agent's own key is, so its one-time tasks count against the limits on what an Agent schedules for itself. The security log names the same kind of actor for every change the caller makes to a schedule. */
  creator?: ScheduleCreator;
  agentExists?: (agentId: string) => Promise<boolean>;
  agentOnceLimits?: AgentOnceLimits;
  validateSessionChoices?: (
    agentId: string,
    choices: {
      harness?: string;
      model?: string;
      settings?: Record<string, string>;
    },
  ) => Promise<string | undefined>;
  resolveProfile?: ProfileResolver;
  now?: () => Date;
}): SchedulesService {
  const now = deps.now ?? (() => new Date());
  const scope: ScheduleScope = {
    owner: deps.owner,
    agents: deps.agentBinding,
  };
  /* UNIT_BOUNDARY_DESCRIPTION: a new schedule is of an Agent the caller is bound to; the repository holds every later read and change of it to the same Agents. */
  function ensureReached(agentId: string): void {
    if (scope.agents !== "*" && !scope.agents.includes(agentId))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `the caller does not reach agent ${agentId}`,
      });
  }
  async function ensureAgent(agentId: string): Promise<void> {
    if (!deps.agentExists) return;
    const ok = await deps.agentExists(agentId);
    if (!ok)
      throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a schedule names only its owner's profiles, and one that cannot run on its agent is refused at save rather than failing every fire (QA D4). */
  async function ensureProfileRuns(
    profileId: string | null | undefined,
    agentId: string,
  ) {
    if (!profileId) return;
    const resolved = await deps.resolveProfile?.({
      profileId,
      agentId,
      owner: deps.owner,
    });
    if (!resolved) throw badRequest("unknown profile");
    if (resolved.unavailable)
      throw badRequest(`that profile cannot run: ${resolved.unavailable}`);
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: checked at save with the one validator the
   * fire re-runs, so a schedule is refused naming the reason rather than
   * saved to fail later. A task that continues its session keeps that
   * session's choices.
   */
  async function ensureSessionChoices(
    agentId: string,
    choices: {
      harness?: string;
      model?: string;
      settings?: Record<string, string>;
    },
    origin: ScheduleOnceOrigin | undefined,
  ): Promise<void> {
    const named = Object.values(choices).some((v) => v !== undefined);
    if (!named) return;
    if (origin?.mode === "continue")
      throw badRequest(
        "a task that continues its session keeps that session's harness, model and settings; drop them or run it fresh",
      );
    const refusal = await deps.validateSessionChoices?.(agentId, choices);
    if (refusal) throw badRequest(refusal);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the composed choices checked as the fire checks them, from the same composition: a profile primary is ensureProfileRuns's, and the sub-agent slot is composed as a run composes it, so a lent sub-agent that cannot run is refused here rather than failing every fire, while a schedule whose own sub-agent replaces it is accepted (D193B). */
  async function ensureSpecChoices(
    agentId: string,
    spec: SpecChoices,
    origin: ScheduleOnceOrigin | undefined,
  ): Promise<void> {
    if (!spec.profile)
      return ensureSessionChoices(agentId, composedChoices(spec), origin);
    const resolveProfile = deps.resolveProfile;
    if (!resolveProfile) return;
    const resolved = await resolveProfile({
      profileId: spec.profile,
      agentId,
      owner: deps.owner,
    });
    if (!resolved) return;
    const subagent = await composedSubagent(
      {
        platformSubagentProfileId: spec.platformSubagentProfile ?? null,
        platformSubagentSettings: spec.platformSubagentSettings ?? null,
      },
      {
        settings: resolved.subagent,
        unavailable: resolved.subagentUnavailable,
      },
      resolveProfile,
      agentId,
      deps.owner,
    );
    if (subagent.refused)
      throw badRequest(`that profile cannot run: ${subagent.refused}`);
    const settings = subagent.settings
      ? { ...resolved.pair.settings, ...subagent.settings }
      : resolved.pair.settings;
    await ensureSessionChoices(
      agentId,
      {
        harness: resolved.pair.harness,
        ...(resolved.pair.model ? { model: resolved.pair.model } : {}),
        ...(settings && Object.keys(settings).length > 0 ? { settings } : {}),
      },
      origin,
    );
  }

  async function ensureAgentWithinLimits(agentId: string): Promise<void> {
    const limits = deps.agentOnceLimits;
    if (!limits) return;
    const { open, recent } = await deps.repo.countAgentOnce(
      agentId,
      OnceResult.Delivering,
      new Date(now().getTime() - HOUR_MS),
    );
    if (open >= limits.maxOpen)
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: `this agent already has ${open} one-time schedules waiting to run (limit ${limits.maxOpen}); delete one or let them fire first — a user can still create one-time tasks in the UI`,
      });
    if (recent >= limits.maxPerHour)
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: `this agent created ${recent} one-time schedules in the last hour (limit ${limits.maxPerHour}); try again later — a user can still create one-time tasks in the UI`,
      });
  }

  return {
    list: async (agentId) =>
      (await deps.repo.list(agentId, scope)).map(withStopReason),
    listForOwner: async (limit) =>
      (
        await deps.repo.listForOwner(
          scope,
          limit === undefined ? {} : { limit },
        )
      ).map(withStopReason),
    get: async (id) => {
      const schedule = await deps.repo.get(id, scope);
      return schedule && withStopReason(schedule);
    },

    async createCron(
      input: ScheduleCreateCronInput,
      createdBy: ScheduleCreator = deps.creator ?? "user",
    ) {
      ensureReached(input.agentId);
      asBadRequest(() => validateCron(input.cron));
      await ensureAgent(input.agentId);
      await ensureProfileRuns(input.profile, input.agentId);
      await ensureProfileRuns(input.platformSubagentProfile, input.agentId);
      const spec: ScheduleSpec = {
        version: SPEC_VERSION,
        type: "cron",
        cron: input.cron,
        task: input.task,
        enabled: true,
        createdBy,
        ...(input.sessionMode ? { sessionMode: input.sessionMode } : {}),
        ...(input.precheck ? { precheck: input.precheck } : {}),
        ...choicesOf(input),
        ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
      };
      applySubagent(spec, input);
      await ensureSpecChoices(input.agentId, spec, undefined);
      const schedule = await deps.repo.create({
        agentId: input.agentId,
        owner: deps.owner,
        name: input.name,
        spec,
      });
      await deps.runner.sync(schedule.id);
      emit({
        type: EventType.ScheduleCreated,
        scheduleId: schedule.id,
        agentId: input.agentId,
        ownerSub: deps.owner,
      });
      securityLog("info", "schedule.create", {
        category: "privileged",
        actor: deps.owner,
        actorKind: createdBy === "agent" ? "agent" : "user",
        agentId: input.agentId,
        target: schedule.id,
        result: "success",
        detail: {
          createdBy,
          type: "cron",
          precheck: Boolean(input.precheck),
          ...(input.model ? { model: input.model } : {}),
          cron: input.cron,
          ...(input.sessionMode ? { sessionMode: input.sessionMode } : {}),
        },
      });
      return schedule;
    },

    async createRRule(
      input: ScheduleCreateRRuleInput,
      createdBy: ScheduleCreator = deps.creator ?? "user",
    ) {
      ensureReached(input.agentId);
      asBadRequest(() => validateTimezone(input.timezone));
      asBadRequest(() =>
        validateRRule(input.rrule, input.timezone, input.quietHours ?? []),
      );
      await ensureAgent(input.agentId);
      await ensureProfileRuns(input.profile, input.agentId);
      await ensureProfileRuns(input.platformSubagentProfile, input.agentId);
      const spec: ScheduleSpec = {
        version: SPEC_VERSION,
        type: "rrule",
        rrule: input.rrule,
        timezone: input.timezone,
        task: input.task,
        enabled: true,
        createdBy,
        ...(input.quietHours && input.quietHours.length > 0
          ? { quietHours: input.quietHours }
          : {}),
        ...(input.sessionMode ? { sessionMode: input.sessionMode } : {}),
        ...(input.precheck ? { precheck: input.precheck } : {}),
        ...choicesOf(input),
        ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
      };
      applySubagent(spec, input);
      await ensureSpecChoices(input.agentId, spec, undefined);
      const schedule = await deps.repo.create({
        agentId: input.agentId,
        owner: deps.owner,
        name: input.name,
        spec,
      });
      await deps.runner.sync(schedule.id);
      emit({
        type: EventType.ScheduleCreated,
        scheduleId: schedule.id,
        agentId: input.agentId,
        ownerSub: deps.owner,
      });
      securityLog("info", "schedule.create", {
        category: "privileged",
        actor: deps.owner,
        actorKind: createdBy === "agent" ? "agent" : "user",
        agentId: input.agentId,
        target: schedule.id,
        result: "success",
        detail: {
          createdBy,
          type: "rrule",
          precheck: Boolean(input.precheck),
          ...(input.model ? { model: input.model } : {}),
          ...(input.sessionMode ? { sessionMode: input.sessionMode } : {}),
        },
      });
      return schedule;
    },

    async createOnce(
      input: ScheduleCreateOnceInput,
      createdBy: ScheduleCreator = deps.creator ?? "user",
      origin?: ScheduleOnceOrigin,
    ) {
      ensureReached(input.agentId);
      asBadRequest(() => validateTimezone(input.timezone));
      const at = resolveMoment(input.at, input.timezone, now());
      await ensureAgent(input.agentId);
      await ensureProfileRuns(input.profile, input.agentId);
      await ensureProfileRuns(input.platformSubagentProfile, input.agentId);
      if (input.sessionTitle && origin?.mode === "continue")
        throw badRequest(
          "a task that continues its session keeps that session's title; drop the session title or run it fresh",
        );
      if (createdBy === "agent") await ensureAgentWithinLimits(input.agentId);
      const spec: ScheduleSpec = {
        version: SPEC_VERSION,
        type: "once",
        at: at.toISOString(),
        timezone: input.timezone,
        task: input.task,
        enabled: true,
        createdBy,
        ...(origin ? { origin } : {}),
        ...choicesOf(input),
        ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
      };
      applySubagent(spec, input);
      await ensureSpecChoices(input.agentId, spec, origin);
      const schedule = await deps.repo.create({
        agentId: input.agentId,
        owner: deps.owner,
        name: input.name,
        spec,
      });
      await deps.runner.sync(schedule.id);
      emit({
        type: EventType.ScheduleCreated,
        scheduleId: schedule.id,
        agentId: input.agentId,
        ownerSub: deps.owner,
      });
      securityLog("info", "schedule.create", {
        category: "privileged",
        actor: deps.owner,
        actorKind: createdBy === "agent" ? "agent" : "user",
        agentId: input.agentId,
        target: schedule.id,
        result: "success",
        detail: {
          createdBy,
          type: "once",
          at: spec.at,
          inSession: origin?.mode ?? "fresh",
        },
      });
      return (await deps.repo.get(schedule.id, scope)) ?? schedule;
    },

    async updateOnce(input: ScheduleUpdateOnceInput) {
      asBadRequest(() => validateTimezone(input.timezone));
      const current = await deps.repo.get(input.id, scope);
      if (!current) return null;
      if (current.spec.type !== "once")
        throw badRequest("not a one-time schedule");
      if (current.status?.lastRun)
        throw badRequest("a one-time schedule cannot be edited once it fired");
      await ensureProfileRuns(input.profile, current.agentId);
      await ensureProfileRuns(input.platformSubagentProfile, current.agentId);
      const at = resolveMoment(input.at, input.timezone, now());
      if (input.sessionTitle && current.spec.origin?.mode === "continue")
        throw badRequest(
          "a task that continues its session keeps that session's title; drop the session title",
        );
      const {
        harness: _previousHarness,
        model: _previous,
        settings: _previousSettings,
        migrationNote: _previousNote,
        sessionTitle: _previousTitle,
        ...unchanged
      } = current.spec;
      const spec: ScheduleSpec = {
        ...unchanged,
        at: at.toISOString(),
        timezone: input.timezone,
        task: input.task,
        ...choicesOf(input),
        ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
      };
      applyProfile(spec, input);
      applySubagent(spec, input);
      if (choicesChanged(spec, current.spec))
        await ensureSpecChoices(current.agentId, spec, current.spec.origin);
      await deps.repo.updateName(input.id, scope, input.name);
      const updated = await deps.repo.updateSpec(input.id, scope, spec);
      if (!updated) return null;
      await deps.runner.sync(updated.id);
      emit({
        type: EventType.ScheduleUpdated,
        scheduleId: updated.id,
        agentId: updated.agentId,
        ownerSub: deps.owner,
      });
      return deps.repo.get(updated.id, scope);
    },

    async updateCron(input: ScheduleUpdateCronInput) {
      asBadRequest(() => validateCron(input.cron));
      const current = await deps.repo.get(input.id, scope);
      if (!current) return null;
      if (current.spec.type !== "cron")
        throw badRequest("only a cron schedule is edited with updateCron");
      await ensureProfileRuns(input.profile, current.agentId);
      await ensureProfileRuns(input.platformSubagentProfile, current.agentId);
      const spec: ScheduleSpec = {
        ...current.spec,
        cron: input.cron,
        task: input.task,
      };
      if (input.sessionMode) spec.sessionMode = input.sessionMode;
      else delete spec.sessionMode;
      if (input.precheck) spec.precheck = input.precheck;
      else if (input.precheck !== undefined) delete spec.precheck;
      if (input.model) spec.model = input.model;
      else if (input.model !== undefined) delete spec.model;
      if (input.harness) spec.harness = input.harness;
      else if (input.harness !== undefined) delete spec.harness;
      if (input.settings) spec.settings = input.settings;
      else if (input.settings !== undefined) delete spec.settings;
      if (input.model !== undefined || input.harness !== undefined)
        delete spec.migrationNote;
      applyProfile(spec, input);
      applySubagent(spec, input);
      if (choicesChanged(spec, current.spec))
        await ensureSpecChoices(current.agentId, spec, undefined);
      if (input.sessionTitle) spec.sessionTitle = input.sessionTitle;
      else if (input.sessionTitle !== undefined) delete spec.sessionTitle;
      await deps.repo.updateName(input.id, scope, input.name);
      const updated = await deps.repo.updateSpec(input.id, scope, spec);
      if (updated && spec.precheck !== current.spec.precheck)
        await deps.repo.clearPrecheckStatus(input.id);
      if (updated) {
        await deps.runner.sync(updated.id);
        emit({
          type: EventType.ScheduleUpdated,
          scheduleId: updated.id,
          agentId: updated.agentId,
          ownerSub: deps.owner,
        });
      }
      return updated;
    },

    async updateRRule(input: ScheduleUpdateRRuleInput) {
      asBadRequest(() => validateTimezone(input.timezone));
      asBadRequest(() =>
        validateRRule(input.rrule, input.timezone, input.quietHours ?? []),
      );
      const current = await deps.repo.get(input.id, scope);
      if (!current) return null;
      if (current.spec.type === "once")
        throw badRequest("a one-time schedule is edited with updateOnce");
      await ensureProfileRuns(input.profile, current.agentId);
      await ensureProfileRuns(input.platformSubagentProfile, current.agentId);
      const { cron: _cron, ...unchanged } =
        current.spec.type === "cron"
          ? current.spec
          : { ...current.spec, cron: undefined };
      const spec: ScheduleSpec = {
        ...unchanged,
        type: "rrule",
        rrule: input.rrule,
        timezone: input.timezone,
        task: input.task,
      };
      if (input.quietHours === null || input.quietHours?.length === 0)
        delete spec.quietHours;
      else if (input.quietHours !== undefined)
        spec.quietHours = input.quietHours;
      if (input.sessionMode) spec.sessionMode = input.sessionMode;
      else delete spec.sessionMode;
      if (input.precheck) spec.precheck = input.precheck;
      else if (input.precheck !== undefined) delete spec.precheck;
      if (input.model) spec.model = input.model;
      else if (input.model !== undefined) delete spec.model;
      if (input.harness) spec.harness = input.harness;
      else if (input.harness !== undefined) delete spec.harness;
      if (input.settings) spec.settings = input.settings;
      else if (input.settings !== undefined) delete spec.settings;
      if (input.model !== undefined || input.harness !== undefined)
        delete spec.migrationNote;
      applyProfile(spec, input);
      applySubagent(spec, input);
      if (choicesChanged(spec, current.spec))
        await ensureSpecChoices(current.agentId, spec, undefined);
      if (input.sessionTitle) spec.sessionTitle = input.sessionTitle;
      else if (input.sessionTitle !== undefined) delete spec.sessionTitle;
      await deps.repo.updateName(input.id, scope, input.name);
      const updated = await deps.repo.updateSpec(input.id, scope, spec);
      if (updated && spec.precheck !== current.spec.precheck)
        await deps.repo.clearPrecheckStatus(input.id);
      if (updated) {
        await deps.runner.sync(updated.id);
        emit({
          type: EventType.ScheduleUpdated,
          scheduleId: updated.id,
          agentId: updated.agentId,
          ownerSub: deps.owner,
        });
      }
      return updated;
    },

    async delete(id) {
      const current = await deps.repo.get(id, scope);
      /* UNIT_BOUNDARY_DESCRIPTION: a schedule the caller does not reach is left as it is, its queued fire too: the runner cancels by id alone, so the lookup within the caller's scope is what holds the cancel to the caller's own schedules. */
      if (!current) return;
      await deps.runner.cancel(id);
      await deps.repo.delete(id, scope);
      emit({
        type: EventType.ScheduleDeleted,
        scheduleId: id,
        agentId: current.agentId,
        ownerSub: deps.owner,
      });
      securityLog("info", "schedule.delete", {
        category: "privileged",
        actor: deps.owner,
        actorKind: deps.creator === "agent" ? "agent" : "user",
        agentId: current.agentId,
        target: id,
        result: "success",
      });
    },

    async toggle(id, enabled) {
      const current = await deps.repo.get(id, scope);
      if (!current) return null;
      if (current.spec.type === "once")
        throw badRequest("a one-time schedule cannot be paused; delete it");
      const next = await deps.repo.updateSpec(id, scope, {
        ...current.spec,
        enabled: enabled ?? !current.spec.enabled,
      });
      if (!next) return null;
      if (next.spec.enabled) {
        await deps.runner.sync(id);
      } else {
        await deps.runner.cancel(id);
      }
      emit({
        type: EventType.ScheduleUpdated,
        scheduleId: id,
        agentId: next.agentId,
        ownerSub: deps.owner,
      });
      securityLog("info", "schedule.toggle", {
        category: "privileged",
        actor: deps.owner,
        actorKind: deps.creator === "agent" ? "agent" : "user",
        agentId: next.agentId,
        target: id,
        result: "success",
        detail: { enabled: next.spec.enabled },
      });
      return next;
    },

    async clearSessionChoices(id) {
      const current = await deps.repo.get(id, scope);
      if (!current) return null;
      if (
        current.spec.type === "once" &&
        current.spec.origin?.mode === "continue"
      )
        throw badRequest(
          "a task that continues its session keeps that session's choices",
        );
      const {
        harness: _harness,
        model: _model,
        settings: _settings,
        profile: _profile,
        migrationNote: _note,
        ...spec
      } = current.spec;
      const next = await deps.repo.updateSpec(id, scope, spec);
      if (!next) return null;
      emit({
        type: EventType.ScheduleUpdated,
        scheduleId: id,
        agentId: next.agentId,
        ownerSub: deps.owner,
      });
      securityLog("info", "schedule.clear_session_choices", {
        category: "privileged",
        actor: deps.owner,
        actorKind: deps.creator === "agent" ? "agent" : "user",
        agentId: next.agentId,
        target: id,
        result: "success",
      });
      return next;
    },

    async resetSession(id) {
      const sched = await deps.repo.get(id, scope);
      if (!sched) return;
      await deps.runner.resetSession(id);
    },

    async runNow(id) {
      const sched = await deps.repo.get(id, scope);
      if (!sched)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "schedule not found",
        });
      if (sched.spec.type === "once")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "a one-time task runs only at its own moment",
        });
      const outcome = await deps.runner.runNow(id);
      if (outcome !== "started")
        throw new TRPCError({
          code: "CONFLICT",
          message: RUN_NOW_REFUSAL[outcome],
        });
      securityLog("info", "schedule.run-now", {
        category: "privileged",
        actor: deps.owner,
        actorKind: deps.creator === "agent" ? "agent" : "user",
        agentId: sched.agentId,
        target: id,
        result: "success",
        detail: {
          precheck: Boolean(sched.spec.precheck),
          enabled: sched.spec.enabled,
        },
      });
    },
  };
}
