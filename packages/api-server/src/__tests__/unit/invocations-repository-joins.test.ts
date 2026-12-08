// TEST_OVERVIEW: run-driven invocation reads join invocation_runs to invocations in PostgreSQL instead of issuing a second query per read. Limited cross-target reads keep the candidate limit on invocation_runs before the join drops any orphan, and listRuns keeps its createdAt DESC, id DESC order.
import { describe, expect, it } from "vitest";
import { createDb, type Db } from "db";
import { createInvocationsRepository } from "../../modules/invocations/infrastructure/invocations-repository.js";

function captureSelectSql() {
  const probe = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const realSelect = probe.db.select.bind(probe.db);

  function wrap<T extends object>(builder: T): T {
    return new Proxy(builder, {
      get(target, prop, receiver) {
        if (prop === "then") {
          return (resolve: (value: unknown) => void) => {
            queries.push(
              (
                target as { toSQL: () => { sql: string; params: unknown[] } }
              ).toSQL(),
            );
            resolve([]);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        if (typeof value === "function") {
          return (...args: unknown[]) => {
            const next = value.apply(target, args);
            return next && typeof next === "object" ? wrap(next) : next;
          };
        }
        return value;
      },
    });
  }

  const db = {
    select: (...args: unknown[]) =>
      wrap((realSelect as (...a: unknown[]) => object)(...args)),
  } as unknown as Db;

  return {
    repo: createInvocationsRepository(db),
    queries,
    close: () => void probe.sql.end({ timeout: 0 }),
  };
}

describe("invocations repository run-driven joins", () => {
  // TEST_SCENARIO: unlimited owner/root/driver run reads filter directly on the joined target columns in one query rather than nesting a target-ID subquery.
  it("joins directly without a target-ID subquery on unlimited run reads", async () => {
    const ctx = captureSelectSql();
    try {
      await ctx.repo.listAskingByRoot("root-1");
      await ctx.repo.listAskingByOwner("owner-1");
      await ctx.repo.listScriptsByRoot("root-1");
      await ctx.repo.listRunningByDriver("driver-1");

      expect(ctx.queries).toHaveLength(4);
      for (const q of ctx.queries) {
        expect(q.sql).toContain('inner join "invocations"');
        expect(q.sql).not.toContain('in (select "id" from "invocations"');
      }
    } finally {
      ctx.close();
    }
  });

  // TEST_SCENARIO: limited cross-target reads cap the candidate invocation_runs rows before the inner join drops orphans, so orphan runs at the limit keep the original candidate cap.
  it("applies the candidate limit on invocation_runs before the join on limited queries", async () => {
    const ctx = captureSelectSql();
    try {
      await ctx.repo.listRunning(25);
      await ctx.repo.listAskingDue(new Date("2026-04-01T00:00:00Z"), 10);

      expect(ctx.queries).toHaveLength(2);
      for (const q of ctx.queries) {
        expect(q.sql).toContain('inner join "invocations"');
        expect(q.sql).toMatch(
          /"invocation_runs"\."id" in \(select "id" from "invocation_runs" where .* limit \$\d+\)/,
        );
      }
    } finally {
      ctx.close();
    }
  });

  // TEST_SCENARIO: listRuns keeps its explicit createdAt DESC, id DESC sort and limit in a single joined query, and listCancelPending joins directly with reaped_at IS NULL.
  it("keeps explicit ordering on listRuns and direct join on listCancelPending", async () => {
    const ctx = captureSelectSql();
    try {
      await ctx.repo.listRuns("inv-1", 15);
      await ctx.repo.listCancelPending(20);

      expect(ctx.queries).toHaveLength(2);
      expect(ctx.queries[0]!.sql).toContain('inner join "invocations"');
      expect(ctx.queries[0]!.sql).toContain(
        'order by "invocation_runs"."created_at" desc, "invocation_runs"."id" desc limit',
      );
      expect(ctx.queries[1]!.sql).toContain('inner join "invocations"');
      expect(ctx.queries[1]!.sql).toContain(
        '"invocations"."reaped_at" is null',
      );
      expect(ctx.queries[1]!.sql).not.toContain(
        'in (select "id" from "invocations"',
      );
    } finally {
      ctx.close();
    }
  });
});
