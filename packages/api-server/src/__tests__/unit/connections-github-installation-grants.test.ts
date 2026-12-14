// TEST_OVERVIEW: a GitHub App installation given to an agent. The grant carries the agent's scope, repositories and permissions, or none for the whole installation, and names an installation token minted for it with the App's key, in a derived Secret of the installation's. Grants with the same scope share the token, a token no grant names goes, and the installation's renewal date moves up to the earliest token, so the renewal keeps them fresh. The App's key never reaches an agent.
import crypto from "node:crypto";

import type { Connection } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  newConnectionsStore,
  serviceHarness,
} from "../helpers/connections-service.js";

const KEY_PATH = "install-secret";
const { privateKey: NEW_KEY_PEM } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
});

function installation(): Connection {
  return {
    id: "conn-install",
    ownerId: "owner",
    templateId: "github-app",
    name: "acme-app",
    inputs: {},
    isParent: true,
    auth: {
      kind: "github-app",
      appId: "1",
      installationId: "2",
      privateKeyRef: { storeId: "test", path: KEY_PATH, field: "private_key" },
      accessTokenRef: {
        storeId: "test",
        path: KEY_PATH,
        field: "access_token",
      },
      apiBaseUrl: "https://api.github.com",
    },
    contributions: buildCatalog().find((t) => t.id === "github-app")!
      .contributions,
  } as Connection;
}

function setup() {
  const store = newConnectionsStore();
  store.rows.set("conn-install", installation());
  store.secrets.set(KEY_PATH, {
    fields: { private_key: "PEM", access_token: "" },
    annotations: {},
    labels: {},
    purpose: "connection:github-app",
  });
  let minted = 0;
  const mintInstallationToken = vi.fn(async (_input: object) => ({
    accessToken: `ghs_${++minted}`,
    expiresAt: 1_900_000_000 + minted,
  }));
  const { svc } = serviceHarness({
    templates: createConnectionTemplateRegistry(buildCatalog()),
    brandName: "Test",
    store,
    githubAppEngine: {
      mintInstallationToken,
      describeInstallationToken: async () => ({}),
      revokeInstallationToken: async () => {},
    } as Parameters<typeof serviceHarness>[0]["githubAppEngine"],
  });
  const auth = () => {
    const a = store.rows.get("conn-install")!.auth;
    if (a.kind !== "github-app") throw new Error("not an installation");
    return a;
  };
  return { svc, store, auth, mintInstallationToken };
}

const SCOPE = {
  kind: "github-installation" as const,
  scope: {
    repositories: ["docs"] as [string],
    permissions: { contents: "read" },
  },
};

describe("a GitHub App installation given to an agent", () => {
  // TEST_SCENARIO: a grant with no scope reaches the whole installation through a token minted for it, in a derived Secret; the App's key stays in the installation's own Secret, and the installation's renewal date moves up to the token's expiry.
  it("gives an agent an installation token, never the App's key", async () => {
    const { svc, store, auth, mintInstallationToken } = setup();
    await svc.setAgentConnections("agent-a", ["conn-install"]);

    expect(store.grantScopes.get("conn-install|agent-a")).toEqual({
      scope: null,
      derivedKey: "github-app-full",
    });
    const [entry] = auth().derived!;
    expect(entry).toMatchObject({ key: "github-app-full" });
    const secret = store.secrets.get(entry!.valueRef.path)!;
    expect(secret.fields.value).toBe("ghs_1");
    expect(JSON.stringify(secret)).not.toContain("PEM");
    expect(auth().expiresAt).toBe(1_900_000_001);
    expect(mintInstallationToken.mock.calls[0]![0]).not.toHaveProperty(
      "repositories",
    );
  });

  // TEST_SCENARIO: a scope on the grant mints a token for those repositories and permissions; a second agent with the same scope shares it, and the whole-installation token no grant names any more is removed with its Secret.
  it("shares a token per scope and removes one no grant names", async () => {
    const { svc, store, auth, mintInstallationToken } = setup();
    await svc.setAgentConnections("agent-a", ["conn-install"]);
    await svc.setAgentConnections("agent-b", ["conn-install"]);
    const full = auth().derived![0]!;
    for (const agentId of ["agent-a", "agent-b"])
      await svc.setGrantScope({
        agentId,
        connectionId: "conn-install",
        scope: SCOPE,
      });

    const key = store.grantScopes.get("conn-install|agent-a")!.derivedKey;
    expect(key).toMatch(/^github-app-[0-9a-f]{16}$/);
    expect(store.grantScopes.get("conn-install|agent-b")!.derivedKey).toBe(key);
    expect(mintInstallationToken).toHaveBeenCalledTimes(2);
    expect(mintInstallationToken.mock.calls[1]![0]).toMatchObject({
      repositories: ["docs"],
      permissions: { contents: "read" },
    });
    expect(auth().derived!.map((d) => d.key)).toEqual([key]);
    expect(store.secrets.has(full.valueRef.path)).toBe(false);
  });

  // TEST_SCENARIO: when the last grant goes, its token goes too, and the installation has no renewal date left.
  it("removes the token and the renewal date with the last grant", async () => {
    const { svc, store, auth } = setup();
    await svc.setAgentConnections("agent-a", ["conn-install"]);
    const entry = auth().derived![0]!;
    await svc.setAgentConnections("agent-a", []);
    expect(auth().derived).toEqual([]);
    expect(auth().expiresAt).toBeUndefined();
    expect(store.secrets.has(entry.valueRef.path)).toBe(false);
  });

  // TEST_SCENARIO: a scope with nothing in it is refused and mints nothing: it would otherwise ask GitHub for a token with no narrowing, the whole installation, under a key that says it is narrowed.
  it("refuses a scope that names no repository and no permission", async () => {
    const { svc, auth, mintInstallationToken } = setup();
    await expect(
      svc.setGrantScope({
        agentId: "agent-a",
        connectionId: "conn-install",
        scope: { kind: "github-installation", scope: {} },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mintInstallationToken).not.toHaveBeenCalled();
    expect(auth().derived ?? []).toEqual([]);
  });

  // TEST_SCENARIO: the owner replaces the App's key. Every grant token is minted again with the new key at once, each for its own scope, so no grant waits for the next renewal on a token of the old key.
  it("mints every grant token again when the App's key is replaced", async () => {
    const { svc, store, auth, mintInstallationToken } = setup();
    await svc.setAgentConnections("agent-a", ["conn-install"]);
    const entry = auth().derived![0]!;
    expect(store.secrets.get(entry.valueRef.path)!.fields.value).toBe("ghs_1");
    mintInstallationToken.mockClear();

    await svc.update("conn-install", { value: NEW_KEY_PEM });

    const withNewKey = mintInstallationToken.mock.calls.filter(
      ([input]) => (input as { privateKeyPem: string }).privateKeyPem !== "PEM",
    );
    expect(withNewKey.length).toBeGreaterThanOrEqual(2);
    expect(store.secrets.get(entry.valueRef.path)!.fields.value).not.toBe(
      "ghs_1",
    );
  });
});
