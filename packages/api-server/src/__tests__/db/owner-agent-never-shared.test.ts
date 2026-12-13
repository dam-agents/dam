import { platformOwnScope } from "api-server-api";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import type { Connection } from "api-server-api";
import { createXactLock } from "../../core/xact-lock.js";
import { configureLogger } from "../../core/logger.js";
import { createAgentEditorsRepository } from "../../modules/agents/infrastructure/agent-editors-repository.js";
import { agentGrantLockKey } from "../../modules/connections/domain/agent-grant-lock.js";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import type { ContributionFanOut } from "../../modules/connections/services/contribution-fanout.js";
import {
  stubAgentsService,
  unused,
  type AgentsDeps,
} from "../helpers/agents-service-stub.js";
import { signedIn } from "../helpers/caller-context.js";
import { ownerGrantCheck } from "../helpers/connections-service.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: an Agent that acts as its owner on the platform is never shared, on a real database. Which Agents act as their owner is read from their grants of the platform Connection: a grant with no scope or no key of its own, one from before scopes included, and no other. The two writes that would make an Agent both, naming an Agent Editor on it and clearing its scope on the platform Connection, each read the other's state under the Agent's grant lock, so two of them at once cannot both pass: what only a real server can show is that the advisory lock orders them.

configureLogger({ level: "error", write: () => {} });

const OWNER = "sub-ada";
const AGENT = "agent-shared-race";
const BEN = "ben@example.test";
const OWN = platformOwnScope();

function platformConnection(id: string, templateId = "dam"): Connection {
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

const pause = (ms: number) => new Promise((wake) => setTimeout(wake, ms));

describe("an Agent that acts as its owner, on a real database", () => {
  let database: FreshDatabase;
  let handle: ReturnType<typeof createDb>;
  let connections: ReturnType<typeof createConnectionsRepository>;
  let editors: ReturnType<typeof createAgentEditorsRepository>;

  beforeAll(async () => {
    database = await freshDatabase();
    handle = createDb(database.url, { poolMax: 8 });
    connections = createConnectionsRepository(handle.db);
    editors = createAgentEditorsRepository(handle.db);
    await connections.insert(platformConnection("conn-dam"));
    await connections.insert(platformConnection("conn-other", "custom-header"));
  });

  afterAll(async () => {
    await handle?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  beforeEach(async () => {
    await handle.db.execute(sql`DELETE FROM connection_grants`);
    await handle.db.execute(sql`DELETE FROM agent_editors`);
  });

  /* UNIT_BOUNDARY_DESCRIPTION: the two services as the server makes them for the owner, over this database and the real advisory lock. Each read of the other write's state waits a moment after it reads, so two writes at once both read before either writes unless the lock orders them. */
  function services() {
    const lock = createXactLock(handle.db);
    const slowly =
      <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        const answer = await read(...args);
        await pause(300);
        return answer;
      };
    const agents = stubAgentsService(undefined, {
      owner: OWNER,
      actor: OWNER,
      viewer: signedIn(OWNER, { email: "ada@example.test" }),
      resolveUserEmail: async () => "ada@example.test",
      editors,
      actingAsOwner: slowly((ids: readonly string[]) =>
        connections.actingAsOwner(ids),
      ),
      grantLock: (agentId, fn) => lock(agentGrantLockKey(agentId), fn),
      repo: unused<AgentsDeps["repo"]>({ isOwnedBy: async () => true }),
    }).agents;
    const platform = createConnectionsService({
      ownerId: OWNER,
      signedIn: true,
      parentOf: async () => null,
      grantCheck: ownerGrantCheck(OWNER),
      repo: connections,
      connectionLock: lock,
      agentHasEditors: slowly(
        async (agentId: string) => (await editors.list(agentId)).length > 0,
      ),
      isRestrictedAgent: async () => false,
      isOwnedAgent: async () => true,
      fanOut: unused<ContributionFanOut>({ apply: async () => {} }),
      brandName: "Acme",
      templates: unused(),
      secretStore: unused(),
      oauthFlow: unused(),
      oauthEngine: unused(),
      githubAppEngine: unused(),
      s3CredentialProbe: unused(),
      providerBalance: unused(),
      providerKeyProbe: unused(),
      credentialProbe: unused(),
      oauthCallbackUrl: "https://example.com/callback",
      resolveKbShare: unused(),
      mcpToolLister: unused(),
      slackChannelLister: unused(),
      harnesses: { default: "claude-code", harnesses: [] },
      providerModelCatalog: unused(),
    });
    return { agents, platform };
  }

  const bothAtOnce = async (agentId: string) =>
    (await editors.list(agentId)).length > 0 &&
    (await connections.actingAsOwner([agentId])).has(agentId);

  // TEST_SCENARIO: legacy holds the platform Connection with a grant from before scopes, no scope and no key; cleared holds a key but no scope; keyless holds a scope but no key, so its gateway sends the owner's; itself holds it with its own scope and key; other holds another Connection with no scope. The first three act as their owner, and only they.
  it("reads which Agents act as their owner from their platform grants", async () => {
    await connections.grant("conn-dam", "legacy", null);
    await connections.grant("conn-dam", "itself", null, {
      scope: OWN,
      derivedKey: "agent-itself",
    });
    await connections.grant("conn-dam", "cleared", null, {
      scope: OWN,
      derivedKey: "agent-cleared",
    });
    await connections.setGrantScope(
      "conn-dam",
      "cleared",
      null,
      "agent-cleared",
    );
    await connections.grant("conn-dam", "keyless", null, {
      scope: OWN,
      derivedKey: "agent-keyless",
    });
    await handle.db.execute(
      sql`UPDATE connection_grants SET derived_key = NULL WHERE agent_id = 'keyless'`,
    );
    await connections.grant("conn-other", "other", null);

    expect(
      [
        ...(await connections.actingAsOwner([
          "legacy",
          "itself",
          "cleared",
          "keyless",
          "other",
          "nobody",
        ])),
      ].sort(),
    ).toEqual(["cleared", "keyless", "legacy"]);
  });

  // TEST_SCENARIO: the Agent holds the platform Connection as itself and has no editors. At the same moment its owner names Ben on its Editor List and clears its scope on the platform Connection. Exactly one of the two writes passes and the other is refused, so the Agent is never both shared and acting as its owner.
  it("lets at most one of two writes at once through", async () => {
    await connections.grant("conn-dam", AGENT, null, {
      scope: OWN,
      derivedKey: `agent-${AGENT}`,
    });
    const { agents, platform } = services();

    const [named, cleared] = await Promise.allSettled([
      agents.setEditors(AGENT, [BEN]),
      platform.setGrantScope({
        agentId: AGENT,
        connectionId: "conn-dam",
        scope: null,
      }),
    ]);

    const editorNamed = named.status === "fulfilled" && named.value.ok;
    const madeOwner = cleared.status === "fulfilled";
    expect([editorNamed, madeOwner].filter(Boolean)).toHaveLength(1);
    expect(await bothAtOnce(AGENT)).toBe(false);
  });
});
