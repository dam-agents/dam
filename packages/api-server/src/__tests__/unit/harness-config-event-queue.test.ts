// TEST_OVERVIEW: the writer that queues a harness-config event on the caller's transaction. The event id carries the Agent's dedupe timestamp and the runtime skips an event that is not newer than the last one it ran, so the timestamp is allocated under the outbox row lock and above every harness-config event the Agent already holds. The SQL runs against a real Postgres nowhere in this suite, so these specs pin the statements and their order.
import { describe, it, expect } from "vitest";
import { createDb, type DbTx } from "db";
import type { OutboxRepo } from "../../modules/runtime-delivery/index.js";
import { EVENT_TTL_MS } from "../../modules/harness-config/domain/harness-config-event.js";
import { createHarnessConfigEventWriter } from "../../modules/harness-config/infrastructure/config-event-queue.js";

type Dialect = { sqlToQuery: (q: never) => { sql: string; params: unknown[] } };

function capturingTx(rows: unknown[][], order: string[]) {
  const probe = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  const dialect = (probe.db as unknown as { dialect: Dialect }).dialect;
  void probe.sql.end({ timeout: 0 });
  const captured: { sql: string; params: unknown[] }[] = [];
  const execute = (query: unknown) => {
    order.push("read");
    captured.push(dialect.sqlToQuery(query as never));
    return Promise.resolve(rows.shift() ?? []);
  };
  return { tx: { execute } as unknown as DbTx, captured };
}

function harness(rows: unknown[][], now: number) {
  const order: string[] = [];
  const { tx, captured } = capturingTx(rows, order);
  const events: Record<string, unknown>[] = [];
  const scopes: unknown[] = [];
  const outboxRepo = {
    bumpVersion: async (_agentId: string, scope: unknown) => {
      order.push("bump");
      scopes.push(scope);
      return 7;
    },
    insertEvent: async (event: Record<string, unknown>, scope: unknown) => {
      order.push("insert");
      scopes.push(scope);
      events.push(event);
    },
  } as unknown as OutboxRepo;
  return {
    write: createHarnessConfigEventWriter({ outboxRepo, now: () => now }),
    captured,
    events,
    order,
    scopes,
    tx,
  };
}

const CHANGE = { harness: "claude-code", mode: "auto" };

describe("harness-config event writer", () => {
  // TEST_SCENARIO: the runtime runs an event only when its timestamp is newer than the last one it ran, so the allocation bumps the outbox row first, reads the newest harness-config event under that lock, then inserts: a clock behind an existing event must not lose the change.
  it("stamps the change newer than the Agent's newest harness-config event", async () => {
    const { write, captured, events, order, scopes, tx } = harness(
      [[{ at: "9000" }]],
      1000,
    );

    await write(tx, "a1", CHANGE);

    expect(order).toEqual(["bump", "read", "insert"]);
    expect(scopes).toEqual([tx, tx]);
    expect(captured[0]?.sql).toContain("runtime_events");
    expect(captured[0]?.params).toEqual(["a1"]);
    const event = events[0] as {
      id: string;
      kind: string;
      payload: unknown;
      version: number;
      agentId: string;
      expiresAt: Date;
    };
    expect(event).toMatchObject({
      id: "harness-config:a1:9001",
      kind: "harness-config",
      payload: CHANGE,
      version: 7,
      agentId: "a1",
    });
    expect(event.expiresAt.getTime()).toBe(9001 + EVENT_TTL_MS);
  });

  // TEST_SCENARIO: with no harness-config event on the Agent the wall clock stamps the change, and one shared TTL bounds it, so a correction cannot outlive an owner's later choice by more than any other queued change.
  it("stamps the change from the clock when the Agent has no event", async () => {
    const { write, events, tx } = harness([[]], 1000);

    await write(tx, "a1", CHANGE);

    expect(events[0]).toMatchObject({ id: "harness-config:a1:1000" });
  });
});
