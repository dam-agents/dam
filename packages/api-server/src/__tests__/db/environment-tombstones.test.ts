// TEST_OVERVIEW: deleting an App on real Postgres keeps only its host and endpoint names. Repeated cleanup is harmless, active lists forget the App, and a new App may reuse its name and host.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, environmentTombstones } from "db";
import type { EnvironmentRecord } from "../../modules/environments/domain/environment.js";
import { createEnvironmentsRepository } from "../../modules/environments/infrastructure/environments-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let repo: ReturnType<typeof createEnvironmentsRepository>;

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url);
  repo = createEnvironmentsRepository(connections.db);
});

afterAll(async () => {
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

function record(agentId: string, host: string): EnvironmentRecord {
  return {
    agentId,
    owningAgentId: "parent",
    owner: "owner",
    name: "preview",
    host,
    endpoints: [{ name: "app", port: 3000, ready: "/private-health" }],
    expiresAt: null,
    createdAt: new Date(),
  };
}

describe("deleted App addresses", () => {
  // TEST_SCENARIO: nested Agent cleanup and the App delete service can delete the same row twice, or race across replicas. The tombstone survives without keeping owner or runtime data.
  it("keeps a minimal address record after repeated deletion", async () => {
    const app = record("app-deleted", "preview-abcdef");
    await repo.insert(app);
    await Promise.all([repo.delete(app.agentId), repo.delete(app.agentId)]);
    const reopened = createEnvironmentsRepository(connections.db);
    expect(await reopened.getByHost(app.host)).toEqual({
      deleted: true,
      host: app.host,
      endpoints: [{ name: "app" }],
    });
    expect(await connections.db.select().from(environmentTombstones)).toEqual([
      { host: app.host, endpoints: [{ name: "app" }] },
    ]);
    expect(await reopened.get(app.agentId)).toBeNull();
    expect(await reopened.listByOwner(app.owner)).toEqual([]);
    expect(await reopened.listByOwningAgent(app.owningAgentId)).toEqual([]);
    expect(await reopened.listAgentIds()).toEqual([]);
    expect(await reopened.listOwningAgentIds()).toEqual([]);
  });

  // TEST_SCENARIO: a new App can reuse a deleted App's name and host. Its live record takes precedence, and deleting it later remembers its own endpoints rather than the previous App's.
  it("allows name and host reuse and replaces the deletion record", async () => {
    const original = record("app-original", "reused-abcdef");
    await repo.insert(original);
    await repo.delete(original.agentId);
    const replacement = {
      ...record("app-replacement", original.host),
      endpoints: [{ name: "web", port: 4000 }],
    };
    await repo.insert(replacement);
    expect(await repo.getByHost(replacement.host)).toEqual(replacement);
    await repo.delete(replacement.agentId);
    expect(await repo.getByHost(replacement.host)).toEqual({
      deleted: true,
      host: replacement.host,
      endpoints: [{ name: "web" }],
    });
  });
});
