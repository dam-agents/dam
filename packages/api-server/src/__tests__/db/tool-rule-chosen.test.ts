import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import type { Connection } from "api-server-api";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: whether a person chose a tool rule, on a real database. A new grant's group rules are written as not chosen, and a write from the description replaces them. A save that names a rule as chosen makes it the person's in place, a group rule included, so its row and its remembered answer stay; a save that names it as reset to the description gives it back to the description the same way. A group rule a person chose then stays through the next write from the description.

const OWNER = "sub-tool-rule-chosen";
const STARTING = {
  read: "allow" as const,
  write: "ask" as const,
  overrides: {},
};
const DEFAULTS = {
  actor: "sentry",
  groups: { read: "allow", write: "ask_once" },
  starting: { read: "allow", write: "ask" },
  connection: { read: "allow", write: "ask" },
  readTools: [],
} as const;
const COMMENTS = {
  tool: "add_issue_comment",
  operation: null,
  mode: "ask_once",
  reason: "Asks before it comments.",
} as const;

function connection(id: string): Connection {
  return {
    id,
    ownerId: OWNER,
    templateId: "custom-header",
    name: id,
    inputs: {},
    auth: {
      kind: "header",
      valueRef: { storeId: "test", path: `secret-of-${id}`, field: "value" },
      headerName: "Authorization",
      valueFormat: "Bearer {value}",
    },
    contributions: [],
  };
}

describe("whether a person chose a tool rule, on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createConnectionsRepository>;

  const rowOf = async (
    agentId: string,
    scope: { group: string } | { tool: string },
  ) => {
    const [row] = await connections.db.execute<{
      id: string;
      origin: string;
      chosen: boolean | null;
      mode: string;
    }>(
      "group" in scope
        ? sql`SELECT id, origin, chosen, mode FROM tool_rules WHERE agent_id = ${agentId} AND tool_group = ${scope.group}`
        : sql`SELECT id, origin, chosen, mode FROM tool_rules WHERE agent_id = ${agentId} AND tool = ${scope.tool} AND operation IS NULL`,
    );
    return row;
  };

  beforeAll(async () => {
    database = await freshDatabase();
    connections = createDb(database.url, { poolMax: 2 });
    repo = createConnectionsRepository(connections.db);
    await repo.insert(connection("conn-chosen"));
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  // TEST_SCENARIO: a new grant stores its starting access as not chosen, and the next write from the description replaces both group rules with its own.
  it("writes a new grant's group rules as not chosen, which the description replaces", async () => {
    await repo.grant("conn-chosen", "agent-fresh", STARTING);
    expect(await rowOf("agent-fresh", { group: "other" })).toMatchObject({
      origin: "user",
      chosen: false,
      mode: "ask_always",
    });
    await repo.writeDescriptionToolRules(
      "conn-chosen",
      "agent-fresh",
      [],
      DEFAULTS,
    );
    expect(await rowOf("agent-fresh", { group: "other" })).toMatchObject({
      origin: "description",
      chosen: false,
      mode: "ask_once",
    });
  });

  // TEST_SCENARIO: the owner picks Ask always for every other tool by hand, the value the new grant already holds. The row stays, now chosen, and the next write from the description leaves it.
  it("keeps a group rule chosen in place through the description's write", async () => {
    await repo.grant("conn-chosen", "agent-picks", STARTING);
    const before = await rowOf("agent-picks", { group: "other" });
    await repo.setGrantToolAccess(
      "conn-chosen",
      "agent-picks",
      STARTING,
      OWNER,
      [],
      { chosen: [{ group: "write" }] },
    );
    expect(await rowOf("agent-picks", { group: "other" })).toEqual({
      ...before,
      chosen: true,
    });
    await repo.writeDescriptionToolRules(
      "conn-chosen",
      "agent-picks",
      [],
      DEFAULTS,
    );
    expect(await rowOf("agent-picks", { group: "other" })).toEqual({
      ...before,
      chosen: true,
    });
  });

  // TEST_SCENARIO: the description asks once before comments, and someone answered. The owner picks Ask once by hand, then resets it to the description: each save changes only where the rule came from, in place, so its remembered answer stays.
  it("claims a rule and resets it in place, keeping its answer", async () => {
    await repo.grant("conn-chosen", "agent-claims", STARTING);
    await repo.writeDescriptionToolRules(
      "conn-chosen",
      "agent-claims",
      [COMMENTS],
      DEFAULTS,
    );
    const described = await rowOf("agent-claims", { tool: COMMENTS.tool });
    await repo.rememberToolAnswers([described!.id], {
      verdict: "allow",
      answeredBy: OWNER,
    });
    const [grant] = await repo.listAgentGrants("agent-claims");
    const access = grant!.toolAccess!;
    const answered = async () =>
      (await repo.listToolAnswers("agent-claims")).map((a) => a.ruleId);

    await repo.setGrantToolAccess(
      "conn-chosen",
      "agent-claims",
      access,
      OWNER,
      [],
      { chosen: [{ tool: COMMENTS.tool }] },
    );
    expect(await rowOf("agent-claims", { tool: COMMENTS.tool })).toEqual({
      ...described,
      origin: "user",
      chosen: true,
    });
    expect(await answered()).toEqual([described!.id]);

    await repo.setGrantToolAccess(
      "conn-chosen",
      "agent-claims",
      access,
      OWNER,
      [],
      { resetToDescription: [{ tool: COMMENTS.tool }] },
    );
    expect(await rowOf("agent-claims", { tool: COMMENTS.tool })).toEqual(
      described,
    );
    expect(await answered()).toEqual([described!.id]);
  });
});
