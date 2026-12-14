import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import { createConnectionRulesSyncAdapter } from "../../modules/egress-rules/compose.js";
import { createEgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the network rules a Connection brings, on a real database. The unit suite pins the decisions against a fake; what only a real server can show is what the rows are afterwards. A rule the platform withdraws is gone. A rule a person removed stays as a row that keeps it out, and no later sync writes it again. A host the principal that granted a Connection did not reach is recorded as kept out. And one sync is one transaction: a sync that fails halfway leaves no rule and no kept-out record behind.

const AGENT = "connection-rules-check";
const OWNER = "sub-connection-rules-check";
const ACTING = "connection-rules-check-parent";
const WEATHER = { hosts: [{ host: "api.weather.test" }] };
const NEWS = { hosts: [{ host: "api.news.test" }] };
const OWNED = new Set(["weather", "news"]);

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let db: ReturnType<typeof createDb>["db"];
let sync: ReturnType<typeof createConnectionRulesSyncAdapter>;
let repo: ReturnType<typeof createEgressRulesRepository>;

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url, { poolMax: 2 });
  db = connections.db;
  sync = createConnectionRulesSyncAdapter(db);
  repo = createEgressRulesRepository(db);
});

afterAll(async () => {
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

const rows = async (): Promise<string> =>
  (
    await db.execute<{ row: string }>(
      sql`SELECT status || ' ' || source || ' ' || host || ' by ' || decided_by AS row FROM egress_rules WHERE agent_id = ${AGENT} ORDER BY 1`,
    )
  )
    .map((r) => r.row)
    .join("; ");

const grant = (
  grants: Record<string, { hosts: { host: string }[] }>,
  keepOut?: (connectionId: string, allow: { host: string }) => boolean,
  decidedBy = OWNER,
) =>
  sync.syncForAgent({
    agentId: AGENT,
    decidedBy,
    grants: new Map(Object.entries(grants)),
    ownedSourceIds: OWNED,
    ...(keepOut ? { keepOut } : {}),
  });

describe("the rules a Connection brings", () => {
  it("a Connection's host is written as an active rule", async () => {
    await grant({ weather: WEATHER });
    expect(await rows()).toBe(
      `active connection:weather api.weather.test by ${OWNER}`,
    );
  });

  it("a rule the platform withdraws leaves no row", async () => {
    await grant({});
    expect(await rows()).toBe("");
  });

  it("a rule a person removed is not written again when Connections change", async () => {
    await grant({ weather: WEATHER });
    const [written] = await repo.listConnectionDerivedForAgent(AGENT);
    await repo.revoke(written!.id);
    await grant({ weather: WEATHER, news: NEWS });
    expect(await rows()).toBe(
      `active connection:news api.news.test by ${OWNER}; revoked connection:weather api.weather.test by ${OWNER}`,
    );
  });

  it("it stays out when the Connection is taken away and granted again", async () => {
    await grant({ news: NEWS });
    await grant({ weather: WEATHER, news: NEWS });
    expect(await rows()).toBe(
      `active connection:news api.news.test by ${OWNER}; revoked connection:weather api.weather.test by ${OWNER}`,
    );
  });
});

describe("a host the granting principal does not reach", () => {
  beforeAll(async () => {
    await repo.deleteForAgent(AGENT);
  });

  it("a host the granting principal does not reach is recorded as kept out, for that principal", async () => {
    await grant(
      { weather: WEATHER, news: NEWS },
      (connectionId) => connectionId === "weather",
      ACTING,
    );
    expect(await rows()).toBe(
      `active connection:news api.news.test by ${ACTING}; revoked connection:weather api.weather.test by ${ACTING}`,
    );
  });

  it("a later sync with no granting principal leaves it out", async () => {
    await grant({ weather: WEATHER, news: NEWS });
    expect(await rows()).toBe(
      `active connection:news api.news.test by ${ACTING}; revoked connection:weather api.weather.test by ${ACTING}`,
    );
  });
});

describe("a sync that fails halfway", () => {
  let failed: boolean;

  beforeAll(async () => {
    await repo.deleteForAgent(AGENT);
    failed = await grant({ weather: WEATHER, news: NEWS }, (connectionId) => {
      if (connectionId === "news")
        throw new Error("the reach could not be read");
      return true;
    }).then(
      () => false,
      () => true,
    );
  });

  it("a sync whose check fails halfway fails", () => {
    expect(failed).toBe(true);
  });

  it("a failed sync leaves no rule and no kept-out record", async () => {
    expect(await rows()).toBe("");
  });
});
