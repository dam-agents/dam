import { platformOwnScope } from "api-server-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import type { Connection, GrantScope } from "api-server-api";
import { ParentHoldsNoGrantError } from "../../modules/connections/domain/grant-escalation.js";
import { createAgentParentsRepository } from "../../modules/agents/infrastructure/agent-parents-repository.js";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: a sub-agent's grant on a real database. The rule is in the table and in the one read of a grant's terms, so only a real server shows it: a sub-agent's row names its parent and stores nothing else, its terms are read from its parent's grant in the same statement, the table refuses the row while the parent holds none and refuses any term on it, and the row goes in the statement that deletes the parent's. The controller's view names the same derived credential, and a change of the parent's renders the sub-agent's gateway again.

const OWNER = "sub-held-as-parent";
const PARENT = "builder";
const SUB = "tester";

function connection(id: string, templateId = "custom-header"): Connection {
  return {
    id,
    ownerId: OWNER,
    templateId,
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

const NARROW = { read: "allow" as const, write: "ask" as const, overrides: {} };
const WIDE = { read: "allow" as const, write: "allow" as const, overrides: {} };
const SCOPE: GrantScope = {
  kind: "github-sign-in",
  scope: { targetId: 42, repositoryIds: [7], permissions: {} },
};
const OTHER_SCOPE: GrantScope = {
  kind: "github-sign-in",
  scope: { targetId: 42, repositoryIds: [8], permissions: {} },
};

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => null,
    (err: unknown) => err,
  );

describe("a sub-agent's grant on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createConnectionsRepository>;

  const grantOf = async (agentId: string, connectionId: string) =>
    (await repo.listAgentGrants(agentId)).find(
      (grant) => grant.connectionId === connectionId,
    );
  const storedRow = async (agentId: string, connectionId: string) =>
    (
      await connections.db.execute<Record<string, unknown>>(
        sql`SELECT parent_agent_id, scope, derived_key, tool_access, channel_limit FROM connection_grants WHERE agent_id = ${agentId} AND connection_id = ${connectionId}`,
      )
    )[0];
  const generationOf = async (agentId: string): Promise<number> =>
    Number(
      (
        await connections.db.execute<{ generation: string }>(
          sql`SELECT generation FROM control.agents WHERE id = ${agentId}`,
        )
      )[0]!.generation,
    );
  const viewKeyOf = async (agentId: string, connectionId: string) =>
    (
      await connections.db.execute<{ derived_key: string | null }>(
        sql`SELECT derived_key FROM control.agent_connection_grants WHERE agent_id = ${agentId} AND connection_id = ${connectionId}`,
      )
    )[0];

  beforeAll(async () => {
    database = await freshDatabase();
    connections = createDb(database.url, { poolMax: 2 });
    repo = createConnectionsRepository(connections.db);
    for (const id of [PARENT, SUB])
      await connections.db.execute(
        sql`INSERT INTO control.agents (id, owner_sub, image, cpu_limit, memory_limit) VALUES (${id}, ${OWNER}, 'image', '1', '1Gi')`,
      );
    await connections.db.execute(
      sql`INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES (${SUB}, ${PARENT})`,
    );
    for (const id of ["conn-github", "conn-unheld", "conn-gone"])
      await repo.insert(connection(id));
    await repo.insert(connection("conn-platform", "dam"));
    await repo.grantSet(PARENT, {
      grants: [
        {
          connectionId: "conn-github",
          toolAccess: NARROW,
          channels: ["C0000000001"],
          own: { scope: SCOPE, derivedKey: "key-of-scope" },
        },
        { connectionId: "conn-gone", toolAccess: NARROW, channels: null },
      ],
      rescopes: [],
    });
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  // TEST_SCENARIO: the sub-agent is granted a Connection its parent holds, by a caller that passes wider terms than the parent's.
  it("stores nothing of its own and is read with its parent's terms", async () => {
    await repo.grantSet(SUB, {
      grants: [
        {
          connectionId: "conn-github",
          toolAccess: WIDE,
          channels: null,
          own: { scope: OTHER_SCOPE, derivedKey: "key-of-other-scope" },
        },
      ],
      rescopes: [],
    });

    expect(await storedRow(SUB, "conn-github")).toEqual({
      parent_agent_id: PARENT,
      scope: null,
      derived_key: null,
      tool_access: null,
      channel_limit: null,
    });
    expect(await grantOf(SUB, "conn-github")).toMatchObject({
      scope: SCOPE,
      derivedKey: "key-of-scope",
      toolAccess: NARROW,
      channels: ["C0000000001"],
    });
    expect(await repo.listGrantedConnections(SUB)).toMatchObject([
      {
        connection: { id: "conn-github" },
        toolAccess: NARROW,
        channels: ["C0000000001"],
      },
    ]);
    expect(await viewKeyOf(SUB, "conn-github")).toEqual({
      derived_key: "key-of-scope",
    });
  });

  // TEST_SCENARIO: the parent's grant gets another scope, tool access and channel limit; nothing is written for the sub-agent by the caller.
  it("follows every change of its parent's grant at once", async () => {
    const before = await generationOf(SUB);
    await repo.setGrantScope(
      "conn-github",
      PARENT,
      OTHER_SCOPE,
      "key-of-other-scope",
    );
    await repo.setGrantToolAccess("conn-github", PARENT, WIDE);
    await repo.setGrantChannels("conn-github", PARENT, ["C0000000002"]);

    expect(await grantOf(SUB, "conn-github")).toMatchObject({
      scope: OTHER_SCOPE,
      derivedKey: "key-of-other-scope",
      toolAccess: WIDE,
      channels: ["C0000000002"],
    });
    expect(await viewKeyOf(SUB, "conn-github")).toEqual({
      derived_key: "key-of-other-scope",
    });
    expect(await generationOf(SUB)).toBeGreaterThan(before);
    expect(await repo.listGrantKeys("conn-github")).toEqual([
      "key-of-other-scope",
    ]);
  });

  // TEST_SCENARIO: a grant of a Connection the parent does not hold, written straight to the repository as a caller that skipped every check would.
  it("is refused by the table while the parent holds none", async () => {
    const refused = await failureOf(
      repo.grantSet(SUB, {
        grants: [
          { connectionId: "conn-unheld", toolAccess: NARROW, channels: null },
        ],
        rescopes: [],
      }),
    );

    expect(refused).toBeInstanceOf(ParentHoldsNoGrantError);
    expect(await grantOf(SUB, "conn-unheld")).toBeUndefined();
    expect(
      await failureOf(repo.grant("conn-unheld", SUB, NARROW)),
    ).toBeInstanceOf(ParentHoldsNoGrantError);
  });

  // TEST_SCENARIO: terms are written onto the sub-agent's row, through the repository's setter and in plain SQL.
  it("can carry no term of its own", async () => {
    expect(
      await failureOf(repo.setGrantToolAccess("conn-github", SUB, WIDE)),
    ).not.toBeNull();
    expect(
      await failureOf(
        connections.db.execute(
          sql`UPDATE connection_grants SET scope = '{}'::jsonb WHERE agent_id = ${SUB} AND connection_id = 'conn-github'`,
        ),
      ),
    ).not.toBeNull();
    expect(await storedRow(SUB, "conn-github")).toMatchObject({
      scope: null,
      tool_access: null,
    });
  });

  // TEST_SCENARIO: the parent loses a Connection its sub-agent holds through it.
  it("goes in the statement that deletes its parent's", async () => {
    await repo.grantSet(SUB, {
      grants: [{ connectionId: "conn-gone", toolAccess: null, channels: null }],
      rescopes: [],
    });
    expect(await repo.listHeldThrough("conn-gone", [PARENT])).toEqual([SUB]);
    const before = await generationOf(SUB);

    await repo.revoke("conn-gone", PARENT);

    expect(await grantOf(SUB, "conn-gone")).toBeUndefined();
    expect(await storedRow(SUB, "conn-gone")).toBeUndefined();
    expect(await viewKeyOf(SUB, "conn-gone")).toBeUndefined();
    expect(await generationOf(SUB)).toBeGreaterThan(before);
  });

  // TEST_SCENARIO: the sub-agent is granted the platform's own Connection, which its parent does not hold, with a key of its own.
  it("holds the platform's own Connection with its own terms", async () => {
    await repo.grantSet(SUB, {
      grants: [
        {
          connectionId: "conn-platform",
          toolAccess: null,
          channels: null,
          own: { scope: platformOwnScope(), derivedKey: "key-of-tester" },
        },
      ],
      rescopes: [],
    });

    expect(await storedRow(SUB, "conn-platform")).toMatchObject({
      parent_agent_id: null,
      derived_key: "key-of-tester",
    });
    expect(await grantOf(SUB, "conn-platform")).toMatchObject({
      scope: platformOwnScope(),
      derivedKey: "key-of-tester",
    });
  });

  // TEST_SCENARIO: an Agent with no parent holds a Connection with its own terms, and is then recorded as a sub-agent.
  it("is never made of a grant an Agent already holds", async () => {
    await repo.grant("conn-unheld", "solo", WIDE);

    await expect(
      createAgentParentsRepository(connections.db).record("solo", PARENT, 10),
    ).rejects.toThrow("already holds a connection");
    expect(await storedRow("solo", "conn-unheld")).toMatchObject({
      parent_agent_id: null,
    });
  });
});
