import { and, assistantSchedules, eq, sql, type Db } from "db";

import { SECURITY_CHECK_KIND } from "../domain/security-check.js";

export interface AssistantScheduleRow {
  agentId: string;
  scheduleId: string | null;
  level: string | null;
  items: string[];
  reportedAt: Date | null;
}

export interface AssistantSchedulesRepository {
  find(owner: string): Promise<AssistantScheduleRow | null>;
  save(
    owner: string,
    schedule: {
      agentId: string;
      scheduleId: string | null;
      level: string | null;
    },
  ): Promise<void>;
  setLevel(owner: string, level: string): Promise<void>;
  report(
    owner: string,
    items: readonly string[],
    when: { at: Date; keepTime: boolean },
  ): Promise<AssistantScheduleRow | null>;
  delete(owner: string): Promise<void>;
}

const toRow = (row: AssistantScheduleRow): AssistantScheduleRow => ({
  agentId: row.agentId,
  scheduleId: row.scheduleId,
  level: row.level,
  items: row.items,
  reportedAt: row.reportedAt,
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the security-check Schedule the platform gave a
 * person's assistant, one row per owner under the literal "security-check"
 * kind: the Agent, the Schedule, and the last alert a run of it raised. Saving
 * a Schedule starts its row over, so an alert about an earlier Schedule or
 * Agent never shows beside a new one. An alert only lands on a row that exists,
 * which is what keeps a person the platform gave no such Schedule from getting
 * one. An alert that updates the one before it keeps that one's time, which is
 * what names it. A row with no Schedule is a person who chose to have none.
 */
export function createAssistantSchedulesRepository(
  db: Db,
): AssistantSchedulesRepository {
  const rowOf = (owner: string) =>
    and(
      eq(assistantSchedules.owner, owner),
      eq(assistantSchedules.kind, SECURITY_CHECK_KIND),
    );

  return {
    async find(owner) {
      const [row] = await db
        .select()
        .from(assistantSchedules)
        .where(rowOf(owner));
      return row ? toRow(row) : null;
    },

    async save(owner, schedule) {
      await db
        .insert(assistantSchedules)
        .values({ owner, kind: SECURITY_CHECK_KIND, ...schedule })
        .onConflictDoUpdate({
          target: [assistantSchedules.owner, assistantSchedules.kind],
          set: { ...schedule, items: [], reportedAt: null },
        });
    },

    async setLevel(owner, level) {
      await db.update(assistantSchedules).set({ level }).where(rowOf(owner));
    },

    async report(owner, items, when) {
      const [row] = await db
        .update(assistantSchedules)
        .set({
          items: [...items],
          reportedAt: when.keepTime
            ? sql`coalesce(${assistantSchedules.reportedAt}, ${when.at.toISOString()}::timestamptz)`
            : when.at,
        })
        .where(rowOf(owner))
        .returning();
      return row ? toRow(row) : null;
    },

    async delete(owner) {
      await db.delete(assistantSchedules).where(rowOf(owner));
    },
  };
}
