import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import type { Connection, GrantScope } from "api-server-api";
import { storedParentOf } from "../../modules/agents/compose.js";
import type {
  ExtAuthzDecision,
  ExtAuthzGate,
  InjectedCredential,
} from "../../modules/approvals/services/ext-authz-gate.js";
import { createCredentialBindingGate } from "../../modules/approvals/services/credential-binding-gate.js";
import { createHeldCredentialKeys } from "../../modules/connections/compose.js";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the credentials the gateway injects, held to the grants on a real database: the wrapper of the egress check over the held grants and the stored parent, as the api-server wires them. Builder holds a GitHub Connection through a derived key and a mail Connection through its own Secret; tester holds both as builder holds them. The egress check it wraps allows everything, so every refusal below is the credential's. What only the real read shows is that a sub-agent's key is its parent's at that moment.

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

type Request = Parameters<ExtAuthzGate["gateRequest"]>[0];

describe("the credentials the gateway injects, on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createConnectionsRepository>;
  let gate: ExtAuthzGate;

  const ask = (
    agentId: string,
    injects: readonly InjectedCredential[] | null,
  ): Promise<ExtAuthzDecision> =>
    gate.gateRequest({
      agentId,
      host: "api.github.com",
      port: 443,
      tls: true,
      method: "GET",
      path: "/repos/acme/app",
      injects,
    } satisfies Request);
  const github = (key: string | null) => [{ connectionId: GITHUB, key }];
  const mail = [{ connectionId: MAIL, key: null }];
  const refused = (decision: ExtAuthzDecision) =>
    typeof decision === "object" && decision.basis === "credential";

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
    gate = createCredentialBindingGate({
      gate: { gateRequest: async () => "allow" },
      heldKeysOf: createHeldCredentialKeys(db),
      parentOf: storedParentOf(db),
    });
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  it("passes the key each grant names, and a Connection's own Secret", async () => {
    for (const agentId of [BUILDER, TESTER]) {
      expect(await ask(agentId, github("github-narrow"))).toBe("allow");
      expect(await ask(agentId, mail)).toBe("allow");
    }
  });

  it("refuses a wider key than the grant names, and the Connection's own Secret in its place", async () => {
    for (const agentId of [BUILDER, TESTER]) {
      expect(refused(await ask(agentId, github("github-full")))).toBe(true);
      expect(refused(await ask(agentId, github(null)))).toBe(true);
    }
  });

  // TEST_SCENARIO: the gateway of a sub-agent still holds the parent's old key after the parent's grant was narrowed to another scope.
  it("follows the parent's key at once when the parent's grant changes", async () => {
    await repo.setGrantScope(GITHUB, BUILDER, scopeOf(8), "github-other");
    expect(refused(await ask(TESTER, github("github-narrow")))).toBe(true);
    expect(await ask(TESTER, github("github-other"))).toBe("allow");
  });

  it("refuses a gateway that names nothing for the sub-agent alone", async () => {
    expect(await ask(BUILDER, null)).toBe("allow");
    expect(refused(await ask(TESTER, null))).toBe(true);
  });

  it("refuses a credential of a Connection the parent no longer holds", async () => {
    await repo.revoke(MAIL, BUILDER);
    expect(refused(await ask(TESTER, mail))).toBe(true);
    expect(refused(await ask(BUILDER, mail))).toBe(true);
  });
});
