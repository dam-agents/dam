import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import type { Connection, GrantToolAccess } from "api-server-api";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: a save of one grant's tool access with the access the client started from, on a real database. Under the lock the write takes, a grant whose rules no longer store that access, because the description was written since, is answered "changed" and keeps its rules; a grant that still stores it is saved, also after a remembered answer; a grant the Agent does not hold is answered "not-granted".

const OWNER = "sub-tool-access-started-from";
const STARTING: GrantToolAccess = {
  read: "allow",
  write: "ask",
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
  mode: "block",
  reason: "Never comments on issues.",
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

describe("a save with the access it started from, on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createConnectionsRepository>;

  const accessOf = async (agentId: string) =>
    (await repo.listAgentGrants(agentId))[0]!.toolAccess!;
  const blocksWrites = (access: GrantToolAccess): GrantToolAccess => ({
    ...access,
    overrides: { ...access.overrides, issue_write: "block" },
  });

  beforeAll(async () => {
    database = await freshDatabase();
    connections = createDb(database.url, { poolMax: 2 });
    repo = createConnectionsRepository(connections.db);
    await repo.insert(connection("conn-started"));
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  // TEST_SCENARIO: a client reads a new grant's access; the description is written, which replaces the write group and blocks comments. The client's save is answered "changed", and the grant keeps the description's rules.
  it("answers changed and writes nothing when the description was written since", async () => {
    await repo.grant("conn-started", "agent-stale", STARTING);
    const opened = await accessOf("agent-stale");
    await repo.writeDescriptionToolRules(
      "conn-started",
      "agent-stale",
      [COMMENTS],
      DEFAULTS,
    );
    const now = await accessOf("agent-stale");
    expect(
      await repo.setGrantToolAccess(
        "conn-started",
        "agent-stale",
        blocksWrites(opened),
        OWNER,
        [],
        {},
        opened,
      ),
    ).toBe("changed");
    expect(await accessOf("agent-stale")).toEqual(now);
  });

  // TEST_SCENARIO: a client reads the access after the description's write, and an Ask once answer of every other tool is remembered meanwhile. The save goes through.
  it("saves when the rules still store the access read, after an answer", async () => {
    await repo.grant("conn-started", "agent-fresh", STARTING);
    await repo.writeDescriptionToolRules(
      "conn-started",
      "agent-fresh",
      [COMMENTS],
      DEFAULTS,
    );
    const opened = await accessOf("agent-fresh");
    const [rule] = await connections.db.execute<{ id: string }>(
      sql`SELECT id FROM tool_rules WHERE agent_id = 'agent-fresh' AND tool_group = 'other'`,
    );
    await repo.rememberToolAnswers([rule!.id], {
      verdict: "allow",
      answeredBy: OWNER,
    });
    expect(
      await repo.setGrantToolAccess(
        "conn-started",
        "agent-fresh",
        blocksWrites(opened),
        OWNER,
        [],
        {},
        opened,
      ),
    ).toBe("saved");
    expect((await accessOf("agent-fresh")).overrides.issue_write).toBe("block");
  });

  // TEST_SCENARIO: an Agent that does not hold the Connection.
  it("answers not-granted for a grant the Agent does not hold", async () => {
    expect(
      await repo.setGrantToolAccess(
        "conn-started",
        "agent-none",
        STARTING,
        OWNER,
        [],
        {},
        STARTING,
      ),
    ).toBe("not-granted");
  });
});
