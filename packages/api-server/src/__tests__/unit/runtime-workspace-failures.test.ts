/** TEST_OVERVIEW: which workspace failures an Agent's view reports, and in what
 *  order. A workspace-seed and a workspace-command each keep every event they
 *  ever produced, so the newest one of a kind is the only one that says whether
 *  the workspace is broken: the read asks SQL for that row instead of shipping
 *  an Agent's whole history to the app to pick through. The notice below renders
 *  the array as it comes back, so the failures arrive newest first. The SQL runs
 *  against a real Postgres nowhere in this suite, so these specs pin the
 *  statement and drive the shaped rows. */
import { describe, it, expect } from "vitest";
import { createDb, runtimeEvents, type Db } from "db";
import type { SQL } from "drizzle-orm";
import { createOutboxRepo } from "../../modules/runtime-delivery/infrastructure/outbox-repo.js";

interface Read {
  distinctOn?: unknown[];
  where?: unknown;
  orderBy?: unknown[];
  sql(): string;
}

function capturingDb(rows: Record<string, unknown>[]) {
  const probe = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  void probe.sql.end({ timeout: 0 });
  const reads: Read[] = [];
  let latest: Read | undefined;
  const chain = {
    from: () => chain,
    where: (condition: unknown) => {
      if (latest) latest.where = condition;
      return chain;
    },
    orderBy: (...columns: unknown[]) => {
      if (latest) latest.orderBy = columns;
      return Promise.resolve(rows);
    },
  };
  const db = {
    selectDistinctOn: (distinctOn: unknown[]) => {
      const read: Read = {
        distinctOn,
        sql: () =>
          probe.db
            .selectDistinctOn(distinctOn as never[], {
              agentId: runtimeEvents.agentId,
              kind: runtimeEvents.kind,
            })
            .from(runtimeEvents)
            .where(read.where as SQL)
            .orderBy(...(read.orderBy as never[]))
            .toSQL().sql,
      };
      latest = read;
      reads.push(read);
      return chain;
    },
  } as unknown as Db;
  return { db, reads };
}

function event(over: Record<string, unknown>) {
  return {
    agentId: "a1",
    kind: "workspace-seed",
    version: 1,
    error: null,
    dispatchedAt: null,
    attempts: 0,
    ...over,
  };
}

describe("workspaceFailures", () => {
  // TEST_SCENARIO: the newest event of each kind decides whether a kind is reported, so one statement picks it per Agent and kind, ordered by the version it picked — the order its filter reads in.
  it("asks for the newest event of each Agent's kind", async () => {
    const { db, reads } = capturingDb([]);

    await createOutboxRepo(db).workspaceFailures(["a1", "a2"]);

    expect(reads).toHaveLength(1);
    const sql = reads[0]!.sql();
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

    expect(failures.get("a1")?.map((f) => f.kind)).toEqual([
      "workspace-seed",
      "workspace-command",
    ]);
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
        dispatchedAt: new Date("2026-01-02T03:04:05.000Z"),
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
    const { db, reads } = capturingDb([]);

    const failures = await createOutboxRepo(db).workspaceFailures([]);

    expect(reads).toHaveLength(0);
    expect(failures.size).toBe(0);
  });
});
