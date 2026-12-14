// TEST_OVERVIEW: a one-time fire's result is written after its event's dispatch receipt, so a fire whose second write was lost is settled from the event itself. These specs read that event through the real repository against a fake PostgreSQL: the fire's trigger is found by the key its id makes, and only a trigger the runtime took answers dispatched.
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import type { Db } from "db";
import { createOutboxRepo } from "../../modules/runtime-delivery/infrastructure/outbox-repo.js";

function repoAnswering(rows: (Date | null)[][]) {
  const sent: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(async (sql, params) => {
    sent.push({ sql, params });
    return { rows };
  }) as unknown as Db;
  return { repo: createOutboxRepo(db), sent };
}

describe("whether a one-time fire's trigger was dispatched", () => {
  // TEST_SCENARIO: the runtime took the event, so the fire ran even though nothing recorded it: the answer is dispatched, read by the event's own key.
  it("answers dispatched for the event the runtime took", async () => {
    const { repo, sent } = repoAnswering([[new Date("2026-06-12T10:30:01Z")]]);

    await expect(repo.triggerDispatched("sched-1:1758090000000")).resolves.toBe(
      true,
    );
    expect(sent).toHaveLength(1);
    const [{ sql, params }] = sent as [(typeof sent)[number]];
    expect(sql).toContain('"id" = ');
    expect(sql).not.toContain("like");
    expect(params[0]).toBe("sched-1:1758090000000");
  });

  // TEST_SCENARIO: an Agent asleep through its fire still holds the event, which is no evidence the task ran, so the answer is not dispatched.
  it("answers not dispatched for an event the Agent still holds", async () => {
    const { repo } = repoAnswering([[null]]);

    await expect(repo.triggerDispatched("sched-1:1758090000000")).resolves.toBe(
      false,
    );
  });

  // TEST_SCENARIO: an event that was swept leaves no row, and a fire with no event to read is not reported as run.
  it("answers not dispatched when no event is there", async () => {
    const { repo } = repoAnswering([]);

    await expect(repo.triggerDispatched("sched-1:1758090000000")).resolves.toBe(
      false,
    );
  });
});
