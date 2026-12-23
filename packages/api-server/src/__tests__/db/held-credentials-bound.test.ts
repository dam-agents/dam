import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import type { Connection, GrantScope } from "api-server-api";
import { storedParentOf } from "../../modules/agents/compose.js";
import type { InjectedCredential } from "../../modules/approvals/services/ext-authz-gate.js";
import { heldCredentialsBound } from "../../modules/approvals/services/held-credentials-bound.js";
import type { RequestBound } from "../../modules/approvals/services/request-bounds.js";
import { createHeldCredentialKeys } from "../../modules/connections/compose.js";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the credentials the gateway injects, held to the grants on a real database, with the reads the api-server wires. Builder holds a GitHub Connection through a derived key and a mail Connection through its own Secret; tester is its sub-agent and holds both as builder does.

const OWNER = "sub-credential-binding";
const BUILDER = "builder";
const TESTER = "tester";
const GITHUB = "conn-github";
const MAIL = "conn-mail";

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

const TOOLS = { read: "allow" as const, write: "ask" as const, overrides: {} };
const scopeOf = (repositoryId: number): GrantScope => ({
  kind: "github-sign-in",
  scope: { targetId: 42, repositoryIds: [repositoryId], permissions: {} },
});

describe("the credentials the gateway injects, on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createConnectionsRepository>;
  let bound: RequestBound;

  const reasonFor = async (
    agentId: string,
    injects: readonly InjectedCredential[] | null,
  ) =>
    (
      await bound({
        agentId,
        host: "api.github.com",
        port: 443,
        tls: true,
        method: "GET",
        path: "/repos/acme/app",
        injects,
      })
    )?.reason ?? null;
  const github = (key: string | null) => [{ connectionId: GITHUB, key }];
  const mail = [{ connectionId: MAIL, key: null }];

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
    for (const id of [GITHUB, MAIL]) await repo.insert(connection(id));
    await repo.grantSet(BUILDER, {
      grants: [
        {
          connectionId: GITHUB,
          toolAccess: TOOLS,
          channels: null,
          own: { scope: scopeOf(7), derivedKey: "github-narrow" },
        },
        { connectionId: MAIL, toolAccess: TOOLS, channels: null },
      ],
      rescopes: [],
    });
    await repo.grantSet(TESTER, {
      grants: [
        { connectionId: GITHUB, toolAccess: TOOLS, channels: null },
        { connectionId: MAIL, toolAccess: TOOLS, channels: null },
      ],
      rescopes: [],
    });
    bound = heldCredentialsBound({
      heldKeysOf: createHeldCredentialKeys(db),
      parentOf: storedParentOf(db),
      refresh: () => {},
    });
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  it("holds to the key each grant names, and to a Connection's own Secret", async () => {
    for (const agentId of [BUILDER, TESTER]) {
      expect(await reasonFor(agentId, github("github-narrow"))).toBeNull();
      expect(await reasonFor(agentId, mail)).toBeNull();
      expect(await reasonFor(agentId, github("github-full"))).toBe(
        "credential-stale",
      );
      expect(await reasonFor(agentId, github(null))).toBe("credential-stale");
    }
  });

  it("refuses a gateway that names nothing for the sub-agent alone", async () => {
    expect(await reasonFor(BUILDER, null)).toBeNull();
    expect(await reasonFor(TESTER, null)).toBe("credentials-unsent");
  });

  // TEST_SCENARIO: only builder's grants change; the gateways of both still hold what they held before.
  it("takes up a changed scope and a removed grant at once, for the sub-agent too", async () => {
    await repo.setGrantScope(GITHUB, BUILDER, scopeOf(8), "github-other");
    await repo.revoke(MAIL, BUILDER);
    for (const agentId of [BUILDER, TESTER]) {
      expect(await reasonFor(agentId, github("github-narrow"))).toBe(
        "credential-stale",
      );
      expect(await reasonFor(agentId, github("github-other"))).toBeNull();
      expect(await reasonFor(agentId, mail)).toBe("credential-unheld");
    }
  });
});
