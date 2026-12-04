// TEST_OVERVIEW: a one-time fire's result is written after its event's dispatch receipt, so a fire whose second write was lost is settled from the event itself. These specs read that event through the real repository against a fake PostgreSQL, so the three answers a reconcile pass acts on — settled, still waiting, expired — come from the statement and the row, not from the code that calls it.
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import type { Db } from "db";
import { createOutboxRepo } from "../../modules/runtime-delivery/infrastructure/outbox-repo.js";

function repoAnswering(rows: [boolean, boolean][]) {
  const sent: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(async (sql, params) => {
    sent.push({ sql, params });
    return { rows };
  }) as unknown as Db;
  return { repo: createOutboxRepo(db), sent };
}

describe("a one-time fire's trigger event, as delivery reads it", () => {
  // TEST_SCENARIO: the runtime took the event, so the fire settled even though nothing recorded it: the row reads settled, and the statement asks for the Schedule's trigger alone.
  it("reports the event the runtime already took as settled", async () => {
    const { repo, sent } = repoAnswering([[true, false]]);

    await expect(repo.triggerEventState("agent-1", "sched-1")).resolves.toBe(
      "settled",
    );
    expect(sent).toHaveLength(1);
    const [{ sql, params }] = sent as [(typeof sent)[number]];
    expect(sql).toContain(`"payload"->>'scheduleId'`);
    expect(params).toEqual(
      expect.arrayContaining(["agent-1", "trigger", "sched-1"]),
    );
  });

  // TEST_SCENARIO: an Agent asleep through its fire holds the event until it wakes, so the fire is still waiting and must not be settled either way.
  it("reports an event still to go as pending", async () => {
    const { repo } = repoAnswering([[false, true]]);

    await expect(repo.triggerEventState("agent-1", "sched-1")).resolves.toBe(
      "pending",
    );
  });

  // TEST_SCENARIO: the event expired, whether the sweep already deleted it or it is not yet swept, and the fire is then missed.
  it("reports an event past its window as expired", async () => {
    const swept = repoAnswering([]);
    const unswept = repoAnswering([[false, false]]);

    await expect(
      swept.repo.triggerEventState("agent-1", "sched-1"),
    ).resolves.toBe("expired");
    await expect(
      unswept.repo.triggerEventState("agent-1", "sched-1"),
    ).resolves.toBe("expired");
  });
});
