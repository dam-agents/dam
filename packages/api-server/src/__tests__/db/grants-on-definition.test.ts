import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import { platformOwnScope } from "api-server-api";
import type { Connection, GrantScope } from "api-server-api";
import { grantsOnDefinition } from "../../modules/connections/compose.js";
import { HELD_THROUGH_PARENT_KEY } from "../../modules/connections/domain/derived-credentials.js";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: what a sub-agent's definition, which a controller with no database reads, says of its grants, over the real grants. Builder is the parent and tester its sub-agent, holding a GitHub sign-in through builder and the platform's own Connection with a key of its own. Whatever builder's grant becomes, tester's definition names only builder for the sign-in and never a credential of it, so it never needs writing again when builder's changes.

const OWNER = "sub-grants-on-definition";
const BUILDER = "builder";
const TESTER = "tester";
const GITHUB = "conn-github";
const PLATFORM = "conn-platform";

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

const scopeOf = (repositoryId: number): GrantScope => ({
  kind: "github-sign-in",
  scope: { targetId: 42, repositoryIds: [repositoryId], permissions: {} },
});

describe("a sub-agent's grants on its definition", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createConnectionsRepository>;
  let write: ReturnType<typeof grantsOnDefinition>;
  const definitions = new Map<string, Record<string, unknown>>();

  const testerDefinition = async (connectionIds = [GITHUB, PLATFORM]) => {
    await write(TESTER, connectionIds);
    return definitions.get(TESTER);
  };
  const expected = {
    grantedConnectionIds: [GITHUB, PLATFORM],
    derivedCredentials: [
      { connectionId: GITHUB, key: HELD_THROUGH_PARENT_KEY },
      { connectionId: PLATFORM, key: "agent-tester" },
    ],
    heldThroughParent: { parent: BUILDER, connectionIds: [GITHUB] },
  };

  beforeAll(async () => {
    database = await freshDatabase();
    connections = createDb(database.url, { poolMax: 2 });
    const { db } = connections;
    repo = createConnectionsRepository(db);
    for (const id of [BUILDER, TESTER])
      await db.execute(
        sql`INSERT INTO control.agents (id, owner_sub, image, cpu_limit, memory_limit) VALUES (${id}, ${OWNER}, 'image', '1', '1Gi')`,
      );
    await db.execute(
      sql`INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES (${TESTER}, ${BUILDER})`,
    );
    await repo.insert(connection(GITHUB));
    await repo.insert(connection(PLATFORM, "dam"));
    await repo.grant(GITHUB, BUILDER, null);
    await repo.grant(GITHUB, TESTER, null);
    await repo.grant(PLATFORM, TESTER, null, {
      scope: platformOwnScope(),
      derivedKey: "agent-tester",
    });
    write = grantsOnDefinition({
      agentsRepo: {
        patchSpec: async (id, patch) => {
          definitions.set(id, { ...definitions.get(id), ...patch });
        },
      },
      repo,
    });
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  it("names its parent for the sign-in and its own key for the platform's Connection", async () => {
    expect(await testerDefinition()).toEqual(expected);
  });

  /* TEST_SCENARIO: builder's grant is narrowed to one repository, moved to another, then widened back. A definition that copied builder's credential would need writing again each time, and would keep the old one when that write failed. */
  it.each<[string, GrantScope | null, string | null]>([
    ["narrowed to one repository", scopeOf(7), "github-repo-7"],
    ["moved to another repository", scopeOf(8), "github-repo-8"],
    ["back to the whole sign-in", null, null],
  ])(
    "says the same when its parent's grant is %s",
    async (_name, scope, key) => {
      await repo.setGrantScope(GITHUB, BUILDER, scope, key);
      expect(await testerDefinition()).toEqual(expected);
    },
  );

  it("names no parent once the parent's grant is gone", async () => {
    await repo.revoke(GITHUB, BUILDER);
    expect(await testerDefinition([PLATFORM])).toEqual({
      grantedConnectionIds: [PLATFORM],
      derivedCredentials: [{ connectionId: PLATFORM, key: "agent-tester" }],
      heldThroughParent: null,
    });
  });
});
