/** TEST_OVERVIEW: which workspace failures an Agent's view reports, and in what
 *  order. A workspace-seed and a workspace-command each keep every event they
 *  ever produced, so the newest one of a kind is the only one that says whether
 *  the workspace is broken: the read asks SQL for that row instead of shipping
 *  an Agent's whole history to the app to pick through. The notice below renders
 *  the array as it comes back, so the failures arrive newest first. The SQL runs
 *  against a real Postgres nowhere in this suite, so these specs pin the
 *  statement and drive the shaped rows. */
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, it, expect } from "vitest";
import type { Db } from "db";
import { createOutboxRepo } from "../../modules/runtime-delivery/infrastructure/outbox-repo.js";

function capturingDb(rows: unknown[][] = []) {
  const reads: string[] = [];
  const db = drizzle(async (sql) => {
    reads.push(sql);
    return { rows };
  }) as unknown as Db;
  return { db, reads };
}

function event(over: {
  agentId?: string;
  kind?: string;
  version?: number;
  error?: string | null;
  dispatchedAt?: string | null;
  attempts?: number;
}) {
  return [
    over.agentId ?? "a1",
    over.kind ?? "workspace-seed",
    over.version ?? 1,
    over.error ?? null,
    over.dispatchedAt ?? null,
    over.attempts ?? 0,
  ];
}

describe("workspaceFailures", () => {
  // TEST_SCENARIO: the newest event of each kind decides whether a kind is reported, so one statement picks it per Agent and kind, ordered by the version it picked — the order its filter reads in.
  it("asks for the newest event of each Agent's kind", async () => {
    const { db, reads } = capturingDb();

    await createOutboxRepo(db).workspaceFailures(["a1", "a2"]);

    expect(reads).toHaveLength(1);
    const sql = reads[0]!;
    expect(sql).toMatch(
      /select distinct on \("runtime_events"\."agent_id", "runtime_events"\."kind"\)/i,
    );
    expect(sql).toMatch(
      /order by "runtime_events"\."agent_id", "runtime_events"\."kind", "runtime_events"\."version" desc/i,
    );
    expect(sql).toMatch(/"runtime_events"\."agent_id" in \(\$1, \$2\)/i);
  });

  // TEST_SCENARIO: DISTINCT ON hands the rows back in Agent-then-kind order, and the notice renders them as they come, so the two kinds arrive newest first.
  it("lists an Agent's failures newest first", async () => {
    const { db } = capturingDb([
      event({ kind: "workspace-command", version: 4, error: "no such branch" }),
      event({ kind: "workspace-seed", version: 9, error: "clone failed" }),
      event({ agentId: "a2", kind: "workspace-seed", version: 7, error: "x" }),
    ]);

    const failures = await createOutboxRepo(db).workspaceFailures(["a1", "a2"]);

    expect(failures.get("a1")).toEqual([
      {
        kind: "workspace-seed",
        error: "clone failed",
        settled: false,
        attempts: 0,
        maxAttempts: 8,
      },
      {
        kind: "workspace-command",
        error: "no such branch",
        settled: false,
        attempts: 0,
        maxAttempts: 8,
      },
    ]);
  });

  // TEST_SCENARIO: a kind whose newest event succeeded is not a failure at all, even though an older event of that kind failed — the row that carries the answer is the newest one alone.
  it("reports only a kind whose newest event failed", async () => {
    const { db } = capturingDb([
      event({ kind: "workspace-command", version: 2, error: null }),
      event({
        kind: "workspace-seed",
        version: 3,
        error: "clone failed",
        dispatchedAt: "2026-01-02T03:04:05.000Z",
        attempts: 3,
      }),
    ]);

    const failures = await createOutboxRepo(db).workspaceFailures(["a1"]);

    expect(failures.get("a1")).toEqual([
      {
        kind: "workspace-seed",
        error: "clone failed",
        settled: true,
        attempts: 3,
        maxAttempts: 8,
      },
    ]);
  });

  // TEST_SCENARIO: nothing to ask about costs no query, so a page of Agents with no workspace event never waits on Postgres for a failure list.
  it("asks nothing when there is no Agent", async () => {
    const { db, reads } = capturingDb();

    const failures = await createOutboxRepo(db).workspaceFailures([]);

    expect(reads).toHaveLength(0);
    expect(failures.size).toBe(0);
  });
});
