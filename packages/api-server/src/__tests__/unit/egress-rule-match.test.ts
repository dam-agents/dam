// TEST_OVERVIEW: the conditions the gate's rule lookup carries in its SQL: a path pattern's `*` alone is a wildcard, `%`, `_` and a backslash in it match themselves, and a deny is tried before an allow when the two rank equally. The suite runs no Postgres, so these specs pin the conditions the statement carries.
import { describe, expect, it } from "vitest";
import { createDb, type Db } from "db";

import { createEgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";

type Dialect = { sqlToQuery: (q: never) => { sql: string; params: unknown[] } };

function capturingDb(): { db: Db; statements: () => string[] } {
  const probe = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  const dialect = (probe.db as unknown as { dialect: Dialect }).dialect;
  void probe.sql.end({ timeout: 0 });
  const statements: string[] = [];
  const db = {
    execute: (query: unknown) => {
      statements.push(dialect.sqlToQuery(query as never).sql);
      return Promise.resolve([]);
    },
  } as unknown as Db;
  return { db, statements: () => statements };
}

describe("findMatch", () => {
  // TEST_SCENARIO: a rule for `/repos/o/r_name` must cover that path alone; `_` and `%` escaped to themselves and a literal backslash escaped first leave `*` the only wildcard LIKE sees. A GitHub host compares the pattern twice, once for an allow in its own case and once for a deny in any case, and both must escape it.
  it("escapes the characters a path pattern reads literally", async () => {
    for (const [host, comparisons] of [
      ["example.com", 1],
      ["api.github.com", 2],
    ] as const) {
      const { db, statements } = capturingDb();
      await createEgressRulesRepository(db).findMatch(
        "a1",
        host,
        443,
        true,
        "GET",
        "/repos/o/r_name",
      );

      expect(statements(), host).toHaveLength(1);
      const escapes =
        statements()[0]!.match(
          /replace\(replace\(replace\(replace\(path_pattern/g,
        ) ?? [];
      expect(escapes, host).toHaveLength(comparisons);
      for (const statement of statements())
        expect(statement).toContain(
          String.raw`replace(replace(replace(replace(path_pattern, '\', '\\'), '%', '\%'), '_', '\_'), '*', '%')`,
        );
    }
  });

  // TEST_SCENARIO: an allow and a deny that match the request equally are ordered by nothing else, so the verdict decides and the deny is read first, whatever their insertion order.
  it("orders a deny before an allow of the same rank", async () => {
    const { db, statements } = capturingDb();
    await createEgressRulesRepository(db).findMatch(
      "a1",
      "api.github.com",
      443,
      true,
      "GET",
      "/repos/o/r",
    );

    const order = statements()[0]!.slice(statements()[0]!.indexOf("ORDER BY"));
    expect(
      order.trimEnd().endsWith("CASE WHEN verdict = 'deny' THEN 0 ELSE 1 END"),
    ).toBe(true);
    expect(order.indexOf("length(path_pattern) DESC")).toBeLessThan(
      order.indexOf("CASE WHEN verdict = 'deny'"),
    );
  });
});
