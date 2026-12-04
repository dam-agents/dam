// TEST_OVERVIEW: A Connection's provider sign-in is finished by the person who started it, and by no one else. The callback only records what the provider answered; the tokens reach the Connection when that same person's own credential calls finish, once, after the provider has answered. A link handed to someone else writes nothing, and a second finish writes nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, SecretRef } from "api-server-api";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type { ConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { createOAuthEngine } from "../../modules/connections/infrastructure/oauth-engine.js";
import { createOAuthFlowService } from "../../modules/connections/services/oauth-flow.js";
import type { SecretStore } from "../../modules/secret-store/index.js";

const OWNER = "owner-a";
const OTHER = "owner-b";
const CALLBACK = "https://platform.example/api/oauth/callback";

const ref = (path: string, field: string): SecretRef => ({ path, field });

function engineOf() {
  return createOAuthEngine({
    pendingStore: createMemoryTtlStore(600_000),
    fetchImpl: async () =>
      Response.json({
        access_token: "at-1",
        refresh_token: "rt-1",
        expires_in: 3600,
        scope: "user-read-private",
      }),
  });
}

function harness(ownerId: string, engine = engineOf()) {
  const auth = {
    kind: "oauth" as const,
    host: "accounts.spotify.com",
    accessTokenRef: ref("conn-secret", "access_token"),
    refreshTokenRef: ref("conn-secret", "refresh_token"),
    authorizationUrl: "https://accounts.spotify.com/authorize",
    tokenUrl: "https://accounts.spotify.com/api/token",
    clientId: "client-1",
    clientSecretRef: ref("client-secret", "client_secret"),
    scopes: ["user-read-private"],
  };
  const conn = {
    id: "conn-1",
    ownerId: OWNER,
    templateId: "spotify",
    name: "spotify",
    inputs: {},
    auth,
    contributions: [],
  } as unknown as Connection;
  const written: Record<string, Record<string, string>> = {};
  const secretStore = {
    getField: async () => null,
    putFields: async (target: SecretRef, fields: Record<string, string>) => {
      written[target.path] = { ...(written[target.path] ?? {}), ...fields };
    },
  } as unknown as SecretStore;
  const authUpdates: unknown[] = [];
  const repo = {
    get: async (id: string, owner: string) =>
      id === conn.id && owner === OWNER ? conn : null,
    updateAuth: async (_id: string, next: unknown) => {
      authUpdates.push(next);
    },
    listChildren: async () => [],
  } as unknown as ConnectionsRepository;
  const flow = createOAuthFlowService({
    engine,
    ownerId,
    callbackUrl: CALLBACK,
    templates: createConnectionTemplateRegistry(buildCatalog()),
    secretStore,
    repo,
    connectionLock: (async (_key: string, fn: () => Promise<void>) =>
      fn()) as never,
    githubAppEngine: {} as never,
    runtimeMutator: {} as never,
    mcpToolLister: { read: async () => ({}) } as never,
  });
  return { flow, written, authUpdates };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async () => new Response("unavailable", { status: 503 }),
  );
});

describe("a Connection sign-in and the person who started it", () => {
  // TEST_SCENARIO: the provider answers the callback, and the person's own finish is what writes the tokens; the callback alone leaves the Connection as it was.
  it("writes nothing until the initiator finishes the sign-in", async () => {
    const h = harness(OWNER);
    const { state } = await h.flow.startOAuth("conn-1");
    await h.flow.completeOAuth(state, "code");
    expect(h.written).toEqual({});
    expect(h.authUpdates).toEqual([]);

    await h.flow.finishOAuth(state);
    expect(h.written["conn-secret"]).toMatchObject({ access_token: "at-1" });
    expect(h.authUpdates).toHaveLength(1);
  });

  // TEST_SCENARIO: someone else finishes the flow a forwarded link belongs to. Nothing is written, and the flow stays as it was for its initiator.
  it("refuses to finish a sign-in that belongs to another person", async () => {
    const engine = engineOf();
    const mine = harness(OWNER, engine);
    const theirs = harness(OTHER, engine);
    const { state } = await mine.flow.startOAuth("conn-1");
    await mine.flow.completeOAuth(state, "code");

    await expect(theirs.flow.finishOAuth(state)).rejects.toThrow(
      "another person",
    );
    expect(theirs.written).toEqual({});
    expect(theirs.authUpdates).toEqual([]);

    await mine.flow.finishOAuth(state);
    expect(mine.written["conn-secret"]).toMatchObject({ access_token: "at-1" });
  });

  // TEST_SCENARIO: the initiator finishes twice, as a second tab would. The second finish writes nothing more.
  it("finishes a flow once", async () => {
    const h = harness(OWNER);
    const { state } = await h.flow.startOAuth("conn-1");
    await h.flow.completeOAuth(state, "code");
    await h.flow.finishOAuth(state);
    await expect(h.flow.finishOAuth(state)).rejects.toThrow();
    expect(h.authUpdates).toHaveLength(1);
  });

  // TEST_SCENARIO: the person finishes before the provider has answered, as the CLI's poll does every second. The flow survives that and finishes once the answer arrives.
  it("keeps the flow while the provider has not answered", async () => {
    const h = harness(OWNER);
    const { state } = await h.flow.startOAuth("conn-1");

    await expect(h.flow.finishOAuth(state)).rejects.toThrow("not answered");
    expect(h.written).toEqual({});

    await h.flow.completeOAuth(state, "code");
    await h.flow.finishOAuth(state);
    expect(h.written["conn-secret"]).toMatchObject({ access_token: "at-1" });
  });
});
