// TEST_OVERVIEW: a one-time fire's result is written after its event's dispatch receipt, so a fire whose second write was lost is settled from the event itself. These specs read that event through the real repository against a fake PostgreSQL: only a trigger the runtime took answers dispatched, and one the Agent still holds, or none at all, does not.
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
  // TEST_SCENARIO: the runtime took the event, so the fire ran even though nothing recorded it: the answer is dispatched, and the statement names the Schedule's trigger by the key its id starts with.
  it("answers dispatched for the event the runtime took", async () => {
    const { repo, sent } = repoAnswering([[new Date("2026-06-12T10:30:01Z")]]);

    await expect(repo.triggerDispatched("agent-1", "sched-1")).resolves.toBe(
      true,
    );
    expect(sent).toHaveLength(1);
    const [{ sql, params }] = sent as [(typeof sent)[number]];
    expect(sql).not.toContain("payload");
    expect(sql).toContain('"id" like');
    expect(params).toEqual(
      expect.arrayContaining(["agent-1", "trigger", "sched-1:%"]),
    );
  });

  // TEST_SCENARIO: an Agent asleep through its fire still holds the event, which is no evidence the task ran, so the answer is not dispatched.
  it("answers not dispatched for an event the Agent still holds", async () => {
    const { repo } = repoAnswering([[null]]);

    await expect(repo.triggerDispatched("agent-1", "sched-1")).resolves.toBe(
      false,
    );
  });

  // TEST_SCENARIO: an event that was swept leaves no row, and a fire with no event to read is not reported as run.
  it("answers not dispatched when no event is there", async () => {
    const { repo } = repoAnswering([]);

    await expect(repo.triggerDispatched("agent-1", "sched-1")).resolves.toBe(
      false,
    );
  });
});
