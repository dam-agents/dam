import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import { storedParentOf } from "../../modules/agents/compose.js";
import { createWebSearchGatePorts } from "../../modules/web-search/compose.js";
import { createWebSearchRepository } from "../../modules/web-search/infrastructure/web-search-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: a sub-agent's web search rule on a real database, read as the egress check reads it: through the stored parent and both stored rules, at each search. Builder is the parent and tester its sub-agent.

const OWNER = "sub-web-search-within-parent";
const BUILDER = "builder";
const TESTER = "tester";

describe("a sub-agent's web search rule on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let rules: ReturnType<typeof createWebSearchRepository>;
  let verdictOf: (agentId: string) => Promise<"allow" | "deny" | null>;

  const rule = (agentId: string, verdict: "allow" | "deny" | null) =>
    verdict === null
      ? rules.clearRule(agentId)
      : rules.writeRule({ agentId, verdict, decidedBy: OWNER });

  beforeAll(async () => {
    database = await freshDatabase();
    connections = createDb(database.url, { poolMax: 2 });
    const { db } = connections;
    rules = createWebSearchRepository(db);
    for (const id of [BUILDER, TESTER])
      await db.execute(
        sql`INSERT INTO control.agents (id, owner_sub, image, cpu_limit, memory_limit) VALUES (${id}, ${OWNER}, 'image', '1', '1Gi')`,
      );
    await db.execute(
      sql`INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES (${TESTER}, ${BUILDER})`,
    );
    verdictOf = createWebSearchGatePorts(
      db,
      async () => true,
      storedParentOf(db),
    ).rules.verdictOf;
  });

  beforeEach(async () => {
    await rule(BUILDER, null);
    await rule(TESTER, null);
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  it("searches unasked only when both rules allow it", async () => {
    await rule(TESTER, "allow");
    expect(await verdictOf(TESTER)).toBeNull();
    await rule(BUILDER, "allow");
    expect(await verdictOf(TESTER)).toBe("allow");
  });

  it("is denied by its parent's deny, whatever its own rule says", async () => {
    await rule(TESTER, "allow");
    await rule(BUILDER, "deny");
    expect(await verdictOf(TESTER)).toBe("deny");
  });

  it("is denied by its own deny, though its parent's allows", async () => {
    await rule(TESTER, "deny");
    await rule(BUILDER, "allow");
    expect(await verdictOf(TESTER)).toBe("deny");
  });

  it("follows its parent at once when the parent's rule is cleared", async () => {
    await rule(TESTER, "allow");
    await rule(BUILDER, "allow");
    expect(await verdictOf(TESTER)).toBe("allow");
    await rule(BUILDER, null);
    expect(await verdictOf(TESTER)).toBeNull();
  });

  it("leaves the parent's own rule as its own", async () => {
    await rule(TESTER, "deny");
    await rule(BUILDER, "allow");
    expect(await verdictOf(BUILDER)).toBe("allow");
  });
});
