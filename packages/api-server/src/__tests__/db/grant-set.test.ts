import { platformOwnScope } from "api-server-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "db";
import type { Connection, GrantScope } from "api-server-api";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the grant-set write on a real database. The unit suite pins the rollback against a fake; what only a real server can show is that the rows of one set land together or not at all: an insert the database refuses takes the rest of the set with it, a grant the set did not touch keeps its access and scope, and a set that matches writes all of its changes.

const AGENT = "grant-set-check";
const OWNER = "sub-grant-set-check";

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

const ACCESS = { read: "allow" as const, write: "ask" as const, overrides: {} };
const PRIOR_SCOPE: GrantScope = platformOwnScope();
const OTHER_SCOPE: GrantScope = {
  kind: "github-sign-in",
  scope: { targetId: 42, repositoryIds: [7], permissions: {} },
};

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => null,
    (err: unknown) => err,
  );

describe("the grant-set write on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createConnectionsRepository>;

  const granted = async (): Promise<string[]> =>
    (await repo.listAgentGrants(AGENT)).map((grant) => grant.connectionId);
  const grantOf = async (connectionId: string) =>
    (await repo.listAgentGrants(AGENT)).find(
      (grant) => grant.connectionId === connectionId,
    );

  beforeAll(async () => {
    database = await freshDatabase();
    connections = createDb(database.url, { poolMax: 2 });
    repo = createConnectionsRepository(connections.db);
    for (const id of ["conn-prior", "conn-one", "conn-two"])
      await repo.insert(connection(id));
    await repo.grant("conn-prior", AGENT, ACCESS, {
      scope: PRIOR_SCOPE,
      derivedKey: "prior-key",
    });
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  // TEST_SCENARIO: a set whose second grant names a connection that does not exist, beside a rescope of a grant that does.
  it("an insert the database refuses fails the set", async () => {
    const refused = await failureOf(
      repo.grantSet(AGENT, {
        grants: [
          { connectionId: "conn-one", toolAccess: ACCESS, channels: null },
          { connectionId: "conn-missing", toolAccess: ACCESS, channels: null },
        ],
        rescopes: [
          {
            connectionId: "conn-prior",
            scope: OTHER_SCOPE,
            derivedKey: "other-key",
          },
        ],
      }),
    );
    expect(refused, "the set was written").toBeInstanceOf(Error);
  });

  it("the row before the failing one is not there", async () => {
    expect(await granted()).not.toContain("conn-one");
  });

  it("a grant the set did not write keeps its scope", async () => {
    const prior = await grantOf("conn-prior");
    expect(JSON.stringify(prior?.scope)).toBe(JSON.stringify(PRIOR_SCOPE));
  });

  it("a grant the set did not write keeps its access", async () => {
    const prior = await grantOf("conn-prior");
    expect(JSON.stringify(prior?.toolAccess)).toBe(JSON.stringify(ACCESS));
  });

  // TEST_SCENARIO: a set whose rescope names a connection the Agent holds no grant on.
  it("a rescope with no grant to change fails the set", async () => {
    const goneTarget = await failureOf(
      repo.grantSet(AGENT, {
        grants: [
          { connectionId: "conn-two", toolAccess: ACCESS, channels: null },
        ],
        rescopes: [
          {
            connectionId: "conn-one",
            scope: OTHER_SCOPE,
            derivedKey: "other-key",
          },
        ],
      }),
    );
    expect(goneTarget, "the set was written").toBeInstanceOf(Error);
  });

  it("the insert of that set is not there", async () => {
    expect(await granted()).not.toContain("conn-two");
  });

  it("a set writes its grant and its scope", async () => {
    await repo.grantSet(AGENT, {
      grants: [
        { connectionId: "conn-two", toolAccess: ACCESS, channels: null },
      ],
      rescopes: [
        {
          connectionId: "conn-prior",
          scope: OTHER_SCOPE,
          derivedKey: "other-key",
        },
      ],
    });
    const after = await grantOf("conn-prior");
    expect(await granted()).toContain("conn-two");
    expect(JSON.stringify(after?.scope)).toBe(JSON.stringify(OTHER_SCOPE));
    expect(after?.derivedKey).toBe("other-key");
  });
});
