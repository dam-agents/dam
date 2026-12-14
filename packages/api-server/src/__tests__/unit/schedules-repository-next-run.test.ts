// TEST_OVERVIEW: a fire writes its successor only while the schedule still runs at the occurrence it ran, so an owner's edit made during the wake keeps its own next run. A fire that lost its next run still records the run it completed, unless an occurrence later than its own already did.
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import type { Db } from "db";

import { createSchedulesRepository } from "../../modules/schedules/infrastructure/schedules-repository.js";

const FIRE_AT = new Date("2026-06-12T10:00:00.000Z");
const NEXT = new Date("2026-06-12T11:00:00.000Z");

function capturingDb() {
  const sent: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(async (sql, params) => {
    sent.push({ sql, params });
    return { rows: [] };
  }) as unknown as Db;
  return { db, sent };
}

describe("a fire's successor write", () => {
  /** TEST_SCENARIO: the write lands only while the schedule is enabled and
   * still runs at the occurrence the fire ran, so the condition carries that
   * occurrence rather than the next one the fire derived. */
  it("names the occurrence it expects in its condition", async () => {
    const { db, sent } = capturingDb();
    await createSchedulesRepository(db, async () => null).replaceNextRun(
      "sched-1",
      FIRE_AT,
      { lastFiredAt: FIRE_AT, lastFiredResult: "success", nextRun: NEXT },
    );

    expect(sent).toHaveLength(1);
    const [{ sql, params }] = sent as [(typeof sent)[number]];
    expect(sql).toMatch(/"next_run" = \$\d+/);
    expect(sql).toMatch(/"enabled" = \$\d+/);
    expect(params).toContain(FIRE_AT.toISOString());
  });

  /** TEST_SCENARIO: the record of a fire that lost its next run goes in only
   * while no occurrence later than its own has run, so a slow fire adds
   * nothing beside a run that already came after it. */
  it("records an overtaken run only while no later occurrence has run", async () => {
    const { db, sent } = capturingDb();
    const won = await createSchedulesRepository(
      db,
      async () => null,
    ).replaceNextRun(
      "sched-1",
      FIRE_AT,
      { nextRun: NEXT },
      { lastFiredAt: FIRE_AT, lastFiredResult: "success" },
    );

    expect(won).toBe(false);
    expect(sent).toHaveLength(2);
    const second = sent[1] as (typeof sent)[number];
    expect(second.sql).toMatch(
      /"last_fired_at" is null or .*"last_fired_at" < \$\d+::timestamptz/,
    );
    expect(second.params).toContain(FIRE_AT.toISOString());
  });
});
