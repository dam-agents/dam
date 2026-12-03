import { randomBytes } from "node:crypto";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  sql,
  type Db,
  type DbTx,
  schedules as schedulesTable,
} from "db";
import {
  composedSubagent,
  type LentSubagent,
} from "../../harness-config/domain/session-pair.js";
import type { ProfileResolver } from "../../profiles/index.js";
import type { Schedule, ScheduleSpec } from "api-server-api";
import { scheduleSpecSchema } from "api-server-api";
import type {
  CounterWrite,
  ScheduleStatusPatch,
} from "../domain/status-transitions.js";

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

function counter(
  column:
    | typeof schedulesTable.declinedCount
    | typeof schedulesTable.precheckFailedCount,
  write: CounterWrite,
) {
  return write.kind === "increment" ? sql`${column} + 1` : write.value;
}

/* UNIT_BOUNDARY_DESCRIPTION: whose schedules a caller reads and changes: one owner's, of every Agent of theirs or of the named Agents alone. Every query made for a caller carries it, so a caller bound to some Agents finds, changes and deletes no schedule of another Agent, whatever id it names. */
export interface ScheduleScope {
  owner: string;
  agents: readonly string[] | "*";
}

function within(scope: ScheduleScope) {
  const owned = eq(schedulesTable.owner, scope.owner);
  if (scope.agents === "*") return owned;
  if (scope.agents.length === 0) return sql`false`;
  return and(owned, inArray(schedulesTable.agentId, [...scope.agents]));
}

export interface SchedulesRepository {
  list(agentId: string, scope: ScheduleScope): Promise<Schedule[]>;
  listForOwner(
    scope: ScheduleScope,
    opts?: { limit?: number },
  ): Promise<Schedule[]>;
  get(id: string, scope: ScheduleScope): Promise<Schedule | null>;
  getById(id: string): Promise<Schedule | null>;
  getOwnerById(id: string): Promise<string | null>;
  listAllEnabled(): Promise<Schedule[]>;
  create(input: {
    agentId: string;
    owner: string;
    name: string;
    spec: ScheduleSpec;
  }): Promise<Schedule>;
  updateSpec(
    id: string,
    scope: ScheduleScope,
    spec: ScheduleSpec,
  ): Promise<Schedule | null>;
  updateName(
    id: string,
    scope: ScheduleScope,
    name: string,
  ): Promise<Schedule | null>;
  delete(id: string, scope: ScheduleScope): Promise<void>;
  listIdsByAgent(agentId: string): Promise<string[]>;
  deleteByAgent(agentId: string): Promise<void>;
  listAgentIds(): Promise<string[]>;
  findOwnerByAgent(agentId: string): Promise<string | null>;
  writeStatus(
    id: string,
    patch: ScheduleStatusWrite,
    tx?: Db | DbTx,
  ): Promise<void>;
  replaceNextRun(
    id: string,
    expected: Date,
    patch: ScheduleStatusWrite,
    overtaken?: ScheduleStatusWrite,
  ): Promise<boolean>;
  transaction<T>(fn: (tx: DbTx) => Promise<T>): Promise<T>;
  applyStatusPatch(id: string, patch: ScheduleStatusPatch): Promise<void>;
  clearPrecheckStatus(id: string): Promise<void>;
  claimWaitingOnce(owner: string, now: Date): Promise<string[]>;
  replaceResult(id: string, expected: string, next: string): Promise<boolean>;
  countAgentOnce(
    agentId: string,
    openResult: string,
    createdSince: Date,
  ): Promise<{ open: number; recent: number }>;
  deleteFinishedOnceOlderThan(
    days: number,
    keepResult: string,
  ): Promise<{ id: string; agentId: string; owner: string }[]>;
}

// UNIT_BOUNDARY_DESCRIPTION: one write of a schedule's fire state, setting exactly the columns named: the fire time with its result, the result alone after a failed commit, or the next run on its own.
export interface ScheduleStatusWrite {
  lastFiredAt?: Date;
  lastFiredResult?: string | null;
  nextRun?: Date | null;
}

interface InternalRow {
  id: string;
  agentId: string;
  owner: string;
  name: string;
  spec: unknown;
  enabled: boolean;
  nextRun: Date | null;
  lastFiredAt: Date | null;
  lastFiredResult: string | null;
  lastDeclinedAt: Date | null;
  declinedCount: number;
  lastPrecheckError: string | null;
  precheckFailedCount: number;
}

function rowToSchedule(row: InternalRow): Schedule {
  const spec = scheduleSpecSchema.parse(row.spec);
  spec.enabled = row.enabled;
  const status: Schedule["status"] = {
    ...(row.lastFiredAt ? { lastRun: row.lastFiredAt.toISOString() } : {}),
    ...(row.nextRun ? { nextRun: row.nextRun.toISOString() } : {}),
    ...(row.lastFiredResult ? { lastResult: row.lastFiredResult } : {}),
    ...(row.lastDeclinedAt
      ? { lastDeclinedAt: row.lastDeclinedAt.toISOString() }
      : {}),
    ...(row.declinedCount > 0 ? { declinedCount: row.declinedCount } : {}),
    ...(row.lastPrecheckError
      ? { lastPrecheckError: row.lastPrecheckError }
      : {}),
    ...(row.precheckFailedCount > 0
      ? { precheckFailedCount: row.precheckFailedCount }
      : {}),
  };
  return {
    id: row.id,
    agentId: row.agentId,
    name: row.name,
    spec,
    ...(Object.keys(status).length > 0 ? { status } : {}),
  };
}

export function createSchedulesRepository(
  db: Db,
  resolveProfile: ProfileResolver,
): SchedulesRepository {
  /* UNIT_BOUNDARY_DESCRIPTION: a schedule that names a profile is read with the values the profile resolves to now, so the fire, the panel and the CLI all see them; one that cannot run carries none, and why. Its subagent slot is composed as a chat start composes it, so a slot of its own never inherits the profile's sub-agent and a lent one that cannot run is the schedule's issue. A write stores the references alone. */
  async function effective(row: InternalRow): Promise<Schedule> {
    const { schedule: primary, lent } = await withProfile(rowToSchedule(row));
    if (primary.profileIssue !== undefined) return primary;
    const subagent = await composedSubagent(
      {
        platformSubagentProfileId: primary.spec.platformSubagentProfile ?? null,
        platformSubagentSettings: primary.spec.platformSubagentSettings ?? null,
      },
      lent,
      resolveProfile,
      primary.agentId,
    );
    if (subagent.refused) return { ...primary, profileIssue: subagent.refused };
    /* UNIT_BOUNDARY_DESCRIPTION: a schedule is read platform-level, its own settings beside the platform slot; the native keys a run takes are derived where the fire builds its payload (D193B). */
    return subagent.settings
      ? { ...primary, subagentSettings: subagent.settings }
      : primary;
  }

  async function withProfile(
    schedule: Schedule,
  ): Promise<{ schedule: Schedule; lent: LentSubagent | null }> {
    const profileId = schedule.spec.profile;
    if (profileId === undefined) return { schedule, lent: null };
    const resolved = await resolveProfile({
      profileId,
      agentId: schedule.agentId,
    });
    const { harness: _h, model: _m, settings: _s, ...spec } = schedule.spec;
    if (resolved && !resolved.unavailable) {
      return {
        schedule: {
          ...schedule,
          spec: {
            ...spec,
            harness: resolved.pair.harness,
            model: resolved.profile.model,
            ...(resolved.pair.settings && { settings: resolved.pair.settings }),
          },
        },
        lent: {
          settings: resolved.subagent,
          unavailable: resolved.subagentUnavailable,
        },
      };
    }
    return {
      schedule: {
        ...schedule,
        spec,
        profileIssue: resolved?.unavailable ?? "its profile is gone",
      },
      lent: null,
    };
  }

  return {
    async listForOwner(scope, opts): Promise<Schedule[]> {
      if (scope.agents.length === 0) return [];
      const rows = (await db
        .select()
        .from(schedulesTable)
        .where(within(scope))
        .orderBy(asc(schedulesTable.nextRun), asc(schedulesTable.createdAt))
        .limit(
          opts?.limit === undefined
            ? DEFAULT_LIMIT
            : Math.min(Math.max(1, Math.trunc(opts.limit)), MAX_LIMIT),
        )) as InternalRow[];
      return Promise.all(rows.map(effective));
    },

    async list(agentId, scope): Promise<Schedule[]> {
      const rows = (await db
        .select()
        .from(schedulesTable)
        .where(and(eq(schedulesTable.agentId, agentId), within(scope)))
        .orderBy(asc(schedulesTable.createdAt))) as InternalRow[];
      return Promise.all(rows.map(effective));
    },

    async get(id, scope): Promise<Schedule | null> {
      const rows = (await db
        .select()
        .from(schedulesTable)
        .where(and(eq(schedulesTable.id, id), within(scope)))) as InternalRow[];
      return rows[0] ? effective(rows[0]) : null;
    },

    async getById(id): Promise<Schedule | null> {
      const rows = (await db
        .select()
        .from(schedulesTable)
        .where(eq(schedulesTable.id, id))) as InternalRow[];
      return rows[0] ? effective(rows[0]) : null;
    },

    async getOwnerById(id): Promise<string | null> {
      const rows = (await db
        .select({ owner: schedulesTable.owner })
        .from(schedulesTable)
        .where(eq(schedulesTable.id, id))) as { owner: string }[];
      return rows[0]?.owner ?? null;
    },

    async listAllEnabled(): Promise<Schedule[]> {
      const rows = (await db
        .select()
        .from(schedulesTable)
        .where(eq(schedulesTable.enabled, true))) as InternalRow[];
      return Promise.all(rows.map(effective));
    },

    async create(input): Promise<Schedule> {
      const id = `sched-${randomBytes(6).toString("hex")}`;
      await db.insert(schedulesTable).values({
        id,
        agentId: input.agentId,
        owner: input.owner,
        name: input.name,
        spec: input.spec,
        enabled: input.spec.enabled,
      });
      const result = await this.getById(id);
      if (!result)
        throw new Error(`create: schedule ${id} not found after insert`);
      return result;
    },

    async updateSpec(id, scope, spec): Promise<Schedule | null> {
      const { harness: _h, model: _m, settings: _s, ...reference } = spec;
      const result = await db
        .update(schedulesTable)
        .set({
          spec: spec.profile ? reference : spec,
          enabled: spec.enabled,
          updatedAt: new Date(),
        })
        .where(and(eq(schedulesTable.id, id), within(scope)))
        .returning();
      if (result.length === 0) return null;
      return this.get(id, scope);
    },

    async updateName(id, scope, name): Promise<Schedule | null> {
      const result = await db
        .update(schedulesTable)
        .set({ name, updatedAt: new Date() })
        .where(and(eq(schedulesTable.id, id), within(scope)))
        .returning();
      if (result.length === 0) return null;
      return this.get(id, scope);
    },

    async delete(id, scope): Promise<void> {
      await db
        .delete(schedulesTable)
        .where(and(eq(schedulesTable.id, id), within(scope)));
    },

    async listIdsByAgent(agentId): Promise<string[]> {
      const rows = await db
        .select({ id: schedulesTable.id })
        .from(schedulesTable)
        .where(eq(schedulesTable.agentId, agentId));
      return rows.map((r) => r.id);
    },

    async deleteByAgent(agentId): Promise<void> {
      await db
        .delete(schedulesTable)
        .where(eq(schedulesTable.agentId, agentId));
    },

    async listAgentIds(): Promise<string[]> {
      const rows = await db
        .selectDistinct({ agentId: schedulesTable.agentId })
        .from(schedulesTable);
      return rows.map((r) => r.agentId);
    },

    async findOwnerByAgent(agentId): Promise<string | null> {
      const rows = await db
        .select({ owner: schedulesTable.owner })
        .from(schedulesTable)
        .where(eq(schedulesTable.agentId, agentId))
        .limit(1);
      return rows[0]?.owner ?? null;
    },

    async writeStatus(id, patch, tx): Promise<void> {
      await (tx ?? db)
        .update(schedulesTable)
        .set({
          ...(patch.lastFiredAt !== undefined && {
            lastFiredAt: patch.lastFiredAt,
          }),
          ...(patch.lastFiredResult !== undefined && {
            lastFiredResult: patch.lastFiredResult,
          }),
          ...(patch.nextRun !== undefined && { nextRun: patch.nextRun }),
          updatedAt: new Date(),
        })
        .where(eq(schedulesTable.id, id));
    },

    async replaceNextRun(id, expected, patch, overtaken): Promise<boolean> {
      const columns = (write: ScheduleStatusWrite) => ({
        ...(write.lastFiredAt !== undefined && {
          lastFiredAt: write.lastFiredAt,
        }),
        ...(write.lastFiredResult !== undefined && {
          lastFiredResult: write.lastFiredResult,
        }),
        ...(write.nextRun !== undefined && { nextRun: write.nextRun }),
        updatedAt: new Date(),
      });
      const rows = await db
        .update(schedulesTable)
        .set(columns(patch))
        .where(
          and(
            eq(schedulesTable.id, id),
            eq(schedulesTable.enabled, true),
            eq(schedulesTable.nextRun, expected),
          ),
        )
        .returning({ id: schedulesTable.id });
      if (rows.length > 0) return true;
      if (overtaken)
        await db
          .update(schedulesTable)
          .set(columns(overtaken))
          .where(
            and(
              eq(schedulesTable.id, id),
              sql`(${schedulesTable.lastFiredAt} is null or ${schedulesTable.lastFiredAt} < ${expected.toISOString()}::timestamptz)`,
            ),
          );
      return false;
    },

    transaction(fn) {
      return db.transaction(fn);
    },

    async applyStatusPatch(id, patch): Promise<void> {
      await db
        .update(schedulesTable)
        .set({
          ...(patch.lastFiredAt ? { lastFiredAt: patch.lastFiredAt } : {}),
          ...(patch.lastFiredResult !== undefined
            ? { lastFiredResult: patch.lastFiredResult }
            : {}),
          lastDeclinedAt: patch.lastDeclinedAt,
          declinedCount: counter(
            schedulesTable.declinedCount,
            patch.declinedCount,
          ),
          lastPrecheckError: patch.lastPrecheckError,
          precheckFailedCount: counter(
            schedulesTable.precheckFailedCount,
            patch.precheckFailedCount,
          ),
          updatedAt: new Date(),
        })
        .where(eq(schedulesTable.id, id));
    },

    async clearPrecheckStatus(id): Promise<void> {
      await db
        .update(schedulesTable)
        .set({
          lastDeclinedAt: null,
          declinedCount: 0,
          lastPrecheckError: null,
          precheckFailedCount: 0,
          updatedAt: new Date(),
        })
        .where(eq(schedulesTable.id, id));
    },

    async deleteFinishedOnceOlderThan(days, keepResult) {
      return db
        .delete(schedulesTable)
        .where(
          and(
            sql`${schedulesTable.spec}->>'type' = 'once'`,
            lt(
              schedulesTable.lastFiredAt,
              sql`now() - make_interval(days => ${days})`,
            ),
            ne(schedulesTable.lastFiredResult, keepResult),
          ),
        )
        .returning({
          id: schedulesTable.id,
          agentId: schedulesTable.agentId,
          owner: schedulesTable.owner,
        });
    },

    async countAgentOnce(agentId, openResult, createdSince) {
      const rows = await db
        .select({
          open: sql<number>`count(*) filter (where ${schedulesTable.lastFiredResult} is null or ${schedulesTable.lastFiredResult} = ${openResult})`,
          recent: sql<number>`count(*) filter (where ${schedulesTable.createdAt} > ${createdSince.toISOString()}::timestamptz)`,
        })
        .from(schedulesTable)
        .where(
          and(
            eq(schedulesTable.agentId, agentId),
            sql`${schedulesTable.spec}->>'type' = 'once'`,
            sql`${schedulesTable.spec}->>'createdBy' = 'agent'`,
          ),
        );
      return {
        open: Number(rows[0]?.open ?? 0),
        recent: Number(rows[0]?.recent ?? 0),
      };
    },

    async replaceResult(id, expected, next): Promise<boolean> {
      const rows = await db
        .update(schedulesTable)
        .set({ lastFiredResult: next, updatedAt: new Date() })
        .where(
          and(
            eq(schedulesTable.id, id),
            eq(schedulesTable.lastFiredResult, expected),
          ),
        )
        .returning({ id: schedulesTable.id });
      return rows.length > 0;
    },

    async claimWaitingOnce(owner, now): Promise<string[]> {
      const at = now.toISOString();
      const rows = await db
        .update(schedulesTable)
        .set({ nextRun: now, updatedAt: now })
        .where(
          and(
            eq(schedulesTable.owner, owner),
            eq(schedulesTable.enabled, true),
            sql`${schedulesTable.spec}->>'type' = 'once'`,
            isNull(schedulesTable.lastFiredAt),
            sql`${schedulesTable.nextRun} > ${at}::timestamptz`,
            sql`(${schedulesTable.spec}->>'at')::timestamptz <= ${at}::timestamptz`,
          ),
        )
        .returning({ id: schedulesTable.id });
      return rows.map((row) => row.id);
    },
  };
}
