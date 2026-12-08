import { TRPCError } from "@trpc/server";
import type {
  FeatureMode,
  Schedule,
  SchedulesService,
  SecurityCheckReport,
  SecurityChecksService,
} from "api-server-api";
import { match } from "ts-pattern";

import { securityLog } from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";
import {
  composeSecurityCheckTask,
  SECURITY_CHECK_DEFAULT_LEVEL,
  SECURITY_CHECK_FORMER_NAMES,
  SECURITY_CHECK_KIND,
  SECURITY_CHECK_NAME,
  SECURITY_CHECK_SESSION_TITLE,
  SECURITY_CHECK_SUBJECT,
  SECURITY_CHECK_TIMEZONE,
  securityCheckRunLevel,
  weeklyRuleFor,
} from "../domain/security-check.js";
import type {
  AssistantScheduleRow,
  AssistantSchedulesRepository,
} from "../infrastructure/assistant-schedules-repository.js";

export interface SecurityChecksDeps {
  owner: string;
  repo: AssistantSchedulesRepository;
  assistantName: string;
  mode: FeatureMode;
  enabled: () => Promise<boolean>;
  assistantAgentId: () => Promise<string | null>;
  ownsAgent: (agentId: string) => Promise<boolean>;
  schedules: Pick<
    SchedulesService,
    "get" | "createRRule" | "updateRRule" | "delete"
  >;
  lock: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  now?: () => Date;
}

export interface SecurityChecks extends SecurityChecksService {
  ensure(): Promise<void>;
  refresh(): Promise<void>;
  current(): Promise<SecurityCheckReport | null>;
}

const reportOf = (
  row: AssistantScheduleRow,
  reportedAt: Date,
): SecurityCheckReport => ({
  agentId: row.agentId,
  scheduleId: row.scheduleId,
  problems: row.items,
  reportedAt: reportedAt.toISOString(),
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the weekly security check Schedule the platform
 * gives one owner's assistant, and the report its runs raise. The platform only
 * makes an ordinary Schedule and keeps the last report; the assistant does the
 * work and says what it found. A run spends the owner's model budget, so
 * nothing is made where the install turned the feature off, and the report of a
 * person it is off for is not kept or shown. The Schedule is the owner's from
 * then on: they change its time or delete it, and only `enable` or choosing a
 * level makes one again. Its task stays the platform's: `refresh` puts the
 * current text over whatever the Schedule holds, so a later release's procedure
 * reaches a Schedule made before it. The owner chooses a level, which the
 * record keeps: it decides the task of a run, and a record from before the
 * choice runs at the default. An owner who wants no run keeps the record with
 * no Schedule, so nothing gives one back unasked. Giving, refreshing and taking
 * away run one at a time per owner, so two requests never make two Schedules.
 */
export function createSecurityChecks(deps: SecurityChecksDeps): SecurityChecks {
  const { owner } = deps;
  const now = deps.now ?? (() => new Date());
  const serialized = <T>(work: () => Promise<T>): Promise<T> =>
    deps.lock(`assistant-schedule:${SECURITY_CHECK_KIND}:${owner}`, work);

  const levelOf = (row: AssistantScheduleRow | null): string =>
    row?.level ?? SECURITY_CHECK_DEFAULT_LEVEL;

  const former = (name: string | undefined): boolean =>
    name !== undefined && SECURITY_CHECK_FORMER_NAMES.includes(name);

  /* UNIT_BOUNDARY_DESCRIPTION: the name and the Session title a rewrite sends back. Each stays as the Schedule holds it, since the owner may have changed it, unless it is still a name an earlier release gave, which becomes the current one. An omitted Session title is kept by the update. */
  const namesOf = (
    schedule: Schedule,
  ): { name: string; sessionTitle?: string } => ({
    name: former(schedule.name) ? SECURITY_CHECK_NAME : schedule.name,
    ...(former(schedule.spec.sessionTitle)
      ? { sessionTitle: SECURITY_CHECK_SESSION_TITLE }
      : {}),
  });

  async function standing(row: AssistantScheduleRow): Promise<Schedule | null> {
    if (row.scheduleId === null) return null;
    const schedule = await deps.schedules.get(row.scheduleId);
    return schedule !== null && schedule.agentId === row.agentId
      ? schedule
      : null;
  }

  async function give(agentId: string, level: string): Promise<void> {
    const schedule = await deps.schedules.createRRule({
      name: SECURITY_CHECK_NAME,
      agentId,
      rrule: weeklyRuleFor(owner),
      timezone: SECURITY_CHECK_TIMEZONE,
      task: composeSecurityCheckTask(level),
      sessionMode: "fresh",
      sessionTitle: SECURITY_CHECK_SESSION_TITLE,
    });
    try {
      await deps.repo.save(owner, {
        agentId,
        scheduleId: schedule.id,
        level,
      });
    } catch (err) {
      await deps.schedules.delete(schedule.id).catch(() => undefined);
      throw err;
    }
    securityLog("info", "assistant_schedule.enabled", {
      category: "resource",
      actor: owner,
      actorKind: "user",
      agentId,
      result: "success",
      detail: { kind: SECURITY_CHECK_KIND, level },
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the Schedule `ensure` still owes this person: their assistant has none on record, or the record names another Agent. Null is the common answer, and it is read without the lock, since `ensure` runs on a request path; the lock is taken only to make a Schedule, and this is read again inside it. */
  async function owed(): Promise<{
    row: AssistantScheduleRow | null;
    agentId: string;
  } | null> {
    const [row, agentId] = await Promise.all([
      deps.repo.find(owner),
      deps.assistantAgentId(),
    ]);
    return agentId === null || row?.agentId === agentId
      ? null
      : { row, agentId };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the Schedule on record when its task is not the current text or it still carries a name an earlier release gave, read without the lock as `owed` is. The platform gives a recurrence rule and no edit turns one into another kind, so a Schedule of another kind is not the one it gave and is left alone. */
  async function stale(): Promise<{
    schedule: Schedule;
    level: string;
  } | null> {
    const row = await deps.repo.find(owner);
    if (row === null) return null;
    const schedule = await standing(row);
    if (schedule === null) return null;
    if (schedule.spec.type !== "rrule") return null;
    const current =
      schedule.spec.task === composeSecurityCheckTask(levelOf(row)) &&
      !former(schedule.name) &&
      !former(schedule.spec.sessionTitle);
    return current ? null : { schedule, level: levelOf(row) };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the task is replaced, and a name an earlier release gave. The recurrence, the timezone, the session mode and a name of the owner's go back as the Schedule holds them, since the owner may have changed them, and every choice the update leaves out is kept. */
  async function rewriteTask(schedule: Schedule, level: string): Promise<void> {
    const { spec } = schedule;
    if (spec.type !== "rrule") return;
    const updated = await deps.schedules.updateRRule({
      id: schedule.id,
      ...namesOf(schedule),
      rrule: spec.rrule,
      timezone: spec.timezone,
      task: composeSecurityCheckTask(level),
      sessionMode: spec.sessionMode,
    });
    if (updated === null) return;
    securityLog("info", "assistant_schedule.task_refreshed", {
      category: "resource",
      actor: "system:assistant-schedules",
      actorKind: "system",
      agentId: schedule.agentId,
      target: schedule.id,
      result: "success",
      detail: { kind: SECURITY_CHECK_KIND },
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the owner's new level on the Schedule that stands: that level's task, and nothing else. The model, the effort and every other choice of the Schedule stay the owner's. */
  async function applyLevel(schedule: Schedule, level: string): Promise<void> {
    const { spec } = schedule;
    if (spec.type !== "rrule") return;
    await deps.schedules.updateRRule({
      id: schedule.id,
      ...namesOf(schedule),
      rrule: spec.rrule,
      timezone: spec.timezone,
      task: composeSecurityCheckTask(level),
      sessionMode: spec.sessionMode,
    });
    await deps.repo.setLevel(owner, level);
    securityLog("info", "assistant_schedule.level_set", {
      category: "resource",
      actor: owner,
      actorKind: "user",
      agentId: schedule.agentId,
      target: schedule.id,
      result: "success",
      detail: { kind: SECURITY_CHECK_KIND, level },
    });
  }

  const changed = (agentId: string): void =>
    emit({ type: EventType.AttentionChanged, agentId, ownerSub: owner });

  async function enableAt(level?: string): Promise<void> {
    if (deps.mode === "off") return;
    await serialized(async () => {
      const agentId = await deps.assistantAgentId();
      if (agentId === null)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `The ${SECURITY_CHECK_SUBJECT} runs on ${deps.assistantName}, and you have none. Turn ${deps.assistantName} on first.`,
        });
      const row = await deps.repo.find(owner);
      const schedule = row?.agentId === agentId ? await standing(row) : null;
      if (schedule === null) {
        if (row?.scheduleId) await deps.schedules.delete(row.scheduleId);
        await give(agentId, level ?? levelOf(row));
        return;
      }
      if (level !== undefined && level !== row?.level)
        await applyLevel(schedule, level);
    });
  }

  async function stop(): Promise<void> {
    if (deps.mode === "off") return;
    await serialized(async () => {
      const row = await deps.repo.find(owner);
      const agentId = row?.agentId ?? (await deps.assistantAgentId());
      if (agentId === null) return;
      if (row?.scheduleId) await deps.schedules.delete(row.scheduleId);
      await deps.repo.save(owner, {
        agentId,
        scheduleId: null,
        level: null,
      });
      changed(agentId);
    });
  }

  return {
    enable: () => enableAt(),

    async ensure() {
      if ((await owed()) === null) return;
      await serialized(async () => {
        const due = await owed();
        if (due === null) return;
        if (due.row?.scheduleId)
          await deps.schedules.delete(due.row.scheduleId);
        await give(due.agentId, levelOf(due.row));
      });
    },

    async refresh() {
      if (deps.mode === "off") return;
      if ((await stale()) === null) return;
      await serialized(async () => {
        const found = await stale();
        if (found !== null) await rewriteTask(found.schedule, found.level);
      });
    },

    async disable() {
      if (deps.mode === "on") return;
      await serialized(async () => {
        const row = await deps.repo.find(owner);
        if (row === null) return;
        if (row.scheduleId) await deps.schedules.delete(row.scheduleId);
        await deps.repo.delete(owner);
        changed(row.agentId);
      });
    },

    async level() {
      if (!(await deps.enabled())) return "off";
      const row = await deps.repo.find(owner);
      if (row === null || (await standing(row)) === null) return "off";
      return securityCheckRunLevel(levelOf(row));
    },

    async setLevel(level) {
      if (!(await deps.enabled())) return;
      await match(level)
        .with("off", () => stop())
        .with("standard", () => enableAt("standard"))
        .with("deep", () => enableAt("deep"))
        .exhaustive();
    },

    async report(input) {
      if (!(await deps.enabled())) return null;
      const row = await deps.repo.report(owner, input.problems, {
        at: now(),
        keepTime: input.update === true,
      });
      if (row === null || row.reportedAt === null) return null;
      changed(row.agentId);
      return reportOf(row, row.reportedAt);
    },

    async current() {
      const row = await deps.repo.find(owner);
      if (row === null || row.reportedAt === null || row.items.length === 0)
        return null;
      const [enabled, owned, schedule] = await Promise.all([
        deps.enabled(),
        deps.ownsAgent(row.agentId),
        standing(row),
      ]);
      return enabled && owned && schedule !== null
        ? reportOf(row, row.reportedAt)
        : null;
    },
  };
}
