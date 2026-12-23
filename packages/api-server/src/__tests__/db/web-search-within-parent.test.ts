import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import { storedParentOf } from "../../modules/agents/compose.js";
import {
  createWebSearchGatePorts,
  createWebSearchRuleWriter,
} from "../../modules/web-search/compose.js";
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
  let standingOf: ReturnType<
    typeof createWebSearchGatePorts
  >["rules"]["standingOf"];
  let controlled: string[];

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
    standingOf = createWebSearchGatePorts(
      db,
      async (agentId) => controlled.includes(agentId),
      storedParentOf(db),
    ).rules.standingOf;
  });

  beforeEach(async () => {
    controlled = [BUILDER, TESTER];
    await rule(BUILDER, null);
    await rule(TESTER, null);
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  it("searches unasked only when both rules allow it", async () => {
    await rule(TESTER, "allow");
    expect(await standingOf(TESTER)).toEqual({
      kind: "ask",
      parentAgentId: BUILDER,
    });
    await rule(BUILDER, "allow");
    expect(await standingOf(TESTER)).toEqual({ kind: "allow" });
  });

  it("is denied by its parent's deny, whatever its own rule says", async () => {
    await rule(TESTER, "allow");
    await rule(BUILDER, "deny");
    expect(await standingOf(TESTER)).toEqual({ kind: "deny", by: "parent" });
  });

  it("is denied by its own deny, though its parent's allows", async () => {
    await rule(TESTER, "deny");
    await rule(BUILDER, "allow");
    expect(await standingOf(TESTER)).toEqual({ kind: "deny", by: "agent" });
  });

  it("follows its parent at once when the parent's rule is cleared", async () => {
    await rule(TESTER, "allow");
    await rule(BUILDER, "allow");
    expect(await standingOf(TESTER)).toEqual({ kind: "allow" });
    await rule(BUILDER, null);
    expect(await standingOf(TESTER)).toEqual({
      kind: "ask",
      parentAgentId: BUILDER,
    });
  });

  it("leaves the parent's own rule as its own", async () => {
    await rule(TESTER, "deny");
    await rule(BUILDER, "allow");
    expect(await standingOf(BUILDER)).toEqual({ kind: "allow" });
  });

  // TEST_SCENARIO: tester has web search control on and builder does not, so builder searches freely and has no say in tester's searches.
  it("asks nothing for a parent that searches freely", async () => {
    controlled = [TESTER];
    expect(await standingOf(TESTER)).toEqual({
      kind: "ask",
      parentAgentId: null,
    });
    await rule(TESTER, "allow");
    expect(await standingOf(TESTER)).toEqual({ kind: "allow" });
  });

  it("lets later searches run unasked once the owner always allows one for both", async () => {
    await createWebSearchRuleWriter(connections.db).write({
      agentIds: [TESTER, BUILDER],
      verdict: "allow",
      decidedBy: OWNER,
    });
    expect(await standingOf(TESTER)).toEqual({ kind: "allow" });
    expect(await standingOf(BUILDER)).toEqual({ kind: "allow" });
  });
});
