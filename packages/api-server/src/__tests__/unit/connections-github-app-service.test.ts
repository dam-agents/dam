import { createMemoryTtlStore } from "../../core/ttl-store.js";
import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import { type DomainEvent, events$, EventType } from "../../events.js";
import type { Connection, ConnectionAuthConfig } from "api-server-api";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createOAuthEngine } from "../../modules/connections/infrastructure/oauth-engine.js";
import { createGitHubAppEngine } from "../../modules/connections/infrastructure/github-app-engine.js";
import {
  buildConnectionSdsFields,
  sdsFileKeyForHost,
} from "../../modules/connections/domain/connection-sds.js";
import type { ConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import type { OAuthFlowService } from "../../modules/connections/services/oauth-flow.js";
import {
  fakeMcpToolLister,
  noConnectionsParent,
} from "../helpers/connections-service.js";

const NOW_MS = 1_800_000_000_000;
const OWNER = "owner-sub";

const { privateKey: PRIVATE_KEY_PEM } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
});

function makeRepoFake() {
  const rows = new Map<string, Connection>();
  const repo: ConnectionsRepository = {
    insert: async (input) => {
      rows.set(input.id, { ...input });
    },
    listByOwner: async (ownerId) =>
      [...rows.values()].filter((c) => c.ownerId === ownerId),
    listChildren: async (parentId) =>
      [...rows.values()].filter((c) => c.parentId === parentId),
    listByOwnerOldestFirst: async (ownerId) =>
      [...rows.values()].filter((c) => c.ownerId === ownerId),
    get: async (id, ownerId) => {
      const c = rows.get(id);
      return c && c.ownerId === ownerId ? c : null;
    },
    getById: async (id) => rows.get(id) ?? null,
    listDue: async () => [],
    updateAuth: async (id, auth) => {
      const c = rows.get(id);
      if (c) rows.set(id, { ...c, auth });
    },
    updateToolAccess: async () => {},
    updateContributions: async () => {},
    adoptDamKey: async () => {},
    mergeInputs: async (id, inputs) => {
      const c = rows.get(id);
      if (c) rows.set(id, { ...c, inputs: { ...c.inputs, ...inputs } });
    },
    delete: async (id) => {
      rows.delete(id);
    },
    grant: async () => {},
    grantSet: async () => {},
    revoke: async () => {},
    setPreferred: async () => {},
    listAgentGrants: async () => [],
    listConnectionsForAgent: async () => [],
    setGrantToolAccess: async () => false,
    setGrantScope: async () => false,
    clearGrantToolAccess: async () => {},
    listGrantedConnections: async () => [],
    listAgentsForConnection: async () => [],
    listGrantKeys: async () => [],
    revokeAllForAgent: async () => {},
    listDistinctGrantAgentIds: async () => [],
    updateName: async () => {},
    listOwnersOfTemplate: async () => [],
  };
  return { repo, rows };
}

function makeSecretStoreFake() {
  const stored = new Map<string, Record<string, string>>();
  const deleted: string[] = [];
  const minted = new Map<string, number>();
  const store: SecretStore = {
    storeId: "test",
    mintRef: (meta) => {
      const n = (minted.get(meta.purpose) ?? 0) + 1;
      minted.set(meta.purpose, n);
      return {
        storeId: "test",
        path:
          n === 1 ? `secret-${meta.purpose}` : `secret-${meta.purpose}-${n}`,
        field: "",
      };
    },
    put: async (ref, fields) => {
      stored.set(ref.path, { ...fields });
    },
    putFields: async (ref, fields) => {
      stored.set(ref.path, { ...(stored.get(ref.path) ?? {}), ...fields });
    },
    get: async (ref) => stored.get(ref.path) ?? null,
    getField: async (ref) => stored.get(ref.path)?.[ref.field] ?? null,
    delete: async (ref) => {
      deleted.push(ref.path);
      stored.delete(ref.path);
    },
  };
  return { store, stored, deleted };
}

function makeService(
  respond: (url: string) => Response = () =>
    new Response(
      JSON.stringify({ token: "ghs_1", expires_at: "2027-01-15T13:00:00Z" }),
      { status: 201, headers: { "content-type": "application/json" } },
    ),
) {
  const { repo, rows } = makeRepoFake();
  const { store, stored, deleted } = makeSecretStoreFake();
  const tokenCalls: string[] = [];
  const tokenBodies: (string | undefined)[] = [];
  const githubAppEngine = createGitHubAppEngine({
    now: () => NOW_MS,
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      tokenCalls.push(String(url));
      if (String(url).includes("/access_tokens")) {
        tokenBodies.push(
          typeof init?.body === "string" ? init.body : undefined,
        );
      }
      return respond(String(url));
    }) as typeof fetch,
  });
  const lockKeys: string[] = [];
  const oauthFlow: OAuthFlowService = {
    startOAuth: async () => {
      throw new Error("startOAuth must not be called for github-app");
    },
    completeOAuth: async () => {
      throw new Error("completeOAuth must not be called");
    },
    finishOAuth: async () => {
      throw new Error("finishOAuth must not be called");
    },
  };
  const svc = createConnectionsService({
    parentOf: noConnectionsParent,
    mcpToolLister: fakeMcpToolLister(),
    harnesses: { default: "claude-code", harnesses: [] },
    isOwnedAgent: async () => true,
    ownerId: OWNER,
    templates: createConnectionTemplateRegistry(buildCatalog()),
    repo,
    secretStore: store,
    fanOut: {
      project: async () => {},
      publish: async () => {},
      apply: async () => {},
    },
    oauthFlow,
    oauthEngine: createOAuthEngine({
      pendingStore: createMemoryTtlStore(600_000),
      now: () => NOW_MS,
    }),
    githubAppEngine,
    s3CredentialProbe: {
      probe: async () => {
        throw new Error("Unexpected dependency: s3CredentialProbe");
      },
    },
    providerModelCatalog: {
      read: async () => {
        throw new Error("Unexpected dependency: providerModelCatalog");
      },
    },
    providerBalance: {
      lookup: async () => {
        throw new Error("Unexpected dependency: providerBalance");
      },
    },
    credentialProbe: { probe: async () => ({ status: "passed" }) },
    providerKeyProbe: { probe: async () => ({ ok: true }) },
    oauthCallbackUrl: "https://cb.example/oauth/callback",
    brandName: "Test",
    connectionLock: <T>(key: string, fn: () => Promise<T>): Promise<T> => {
      lockKeys.push(key);
      return fn();
    },
    resolveKbShare: async () => null,
  });
  /* UNIT_BOUNDARY_DESCRIPTION: a connection made from an installation by an earlier release, as it lies at rest: its reach on its own auth and its token in a Secret of its own. Nothing makes one any more; the platform renews and removes those that are left until they are converted into grants. */
  async function leftOver(
    reach: Record<string, unknown> = { fullAccess: true },
    n = 2,
  ): Promise<string> {
    const installationId =
      [...rows.values()].find((c) => c.isParent)?.id ??
      (await svc.createFromTemplate(createInput()));
    const { isParent: _isParent, ...installation } = rows.get(installationId)!;
    if (installation.auth.kind !== "github-app") throw new Error("kind");
    const path = `secret-connection:github-app-${n}`;
    const token = `ghs_left_${n}`;
    stored.set(path, {
      access_token: token,
      ...buildConnectionSdsFields(installation.contributions, token),
    });
    const id = `conn-left-${n}`;
    rows.set(id, {
      ...installation,
      id,
      name: n === 2 ? installation.name : `${installation.name}-${n}`,
      parentId: installationId,
      auth: {
        ...installation.auth,
        accessTokenRef: { storeId: "test", path, field: "access_token" },
        connectedAt: Math.floor(NOW_MS / 1000),
        expiresAt: Math.floor(Date.parse("2027-01-15T13:00:00Z") / 1000),
        ...reach,
      },
    });
    return id;
  }
  return {
    svc,
    repo,
    rows,
    stored,
    deleted,
    tokenCalls,
    tokenBodies,
    lockKeys,
    leftOver,
  };
}

function createInput(overrides: Record<string, string | boolean> = {}) {
  return {
    templateId: "github-app",
    name: "my-app",
    authKind: "github-app" as const,
    appId: "123456",
    installationId: "987654",
    privateKey: PRIVATE_KEY_PEM,
    ...overrides,
  };
}

const SECRET_PATH = "secret-connection:github-app";
const CHILD_SECRET_PATH = "secret-connection:github-app-2";

function parentIdOf(rows: Map<string, Connection>, childId: string): string {
  const parentId = rows.get(childId)?.parentId;
  if (!parentId) throw new Error(`${childId} was made from no installation`);
  return parentId;
}

describe("github-app connection create", () => {
  // TEST_SCENARIO: an installation is saved alone: its Secret holds the App's key and nothing a gateway injects, it has no token of its own, and nothing is made from it. What an Agent reaches is chosen later, on that Agent's grant.
  it("saves the installation alone, with the key and no token", async () => {
    const { svc, rows, stored } = makeService();
    const id = await svc.createFromTemplate(createInput());

    expect([...rows.keys()]).toEqual([id]);
    const installation = rows.get(id)!;
    expect(installation.isParent).toBe(true);
    expect(installation.auth).not.toHaveProperty("expiresAt");
    expect(JSON.stringify(installation.inputs)).not.toContain("PRIVATE KEY");
    const fields = stored.get(SECRET_PATH)!;
    expect(fields.private_key).toBe(PRIVATE_KEY_PEM.trim());
    expect(fields).not.toHaveProperty("access_token");
    expect(fields).not.toHaveProperty(sdsFileKeyForHost("api.github.com"));
    expect((await svc.getConnection(id))?.isParent).toBe(true);
  });

  // TEST_SCENARIO: an installation is created with a scope or with full access named on it, as an earlier release took to make a first connection. It is refused before GitHub is asked and before anything is stored, so no connection is made from an installation and a scope is never dropped silently.
  it("refuses an installation created with a scope or full access", async () => {
    const named: Record<string, string | boolean>[] = [
      { fullAccess: true },
      { repositories: "docs" },
      { repositoryIds: "12" },
      { permissions: "contents:read" },
    ];
    for (const reach of named) {
      const { svc, rows, stored, tokenCalls } = makeService();
      await expect(
        svc.createFromTemplate(createInput(reach)),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: /connected whole/,
      });
      expect(rows.size).toBe(0);
      expect(stored.size).toBe(0);
      expect(tokenCalls).toHaveLength(0);
    }
  });

  it("persists nothing when the installation-token request fails", async () => {
    const { svc, rows, stored } = makeService(
      () => new Response("Bad credentials", { status: 401 }),
    );
    await expect(svc.createFromTemplate(createInput())).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "GitHub rejected the app's credentials. Check that the App ID and the private key come from the same app, and that the key has not been deleted from it.",
    });
    expect(rows.size).toBe(0);
    expect(stored.size).toBe(0);
  });

  it("tells the user which input GitHub rejected", async () => {
    const respond = (message: string, status: number) => () =>
      new Response(JSON.stringify({ message, status: String(status) }), {
        status,
        headers: { "content-type": "application/json" },
      });
    const cases: [string, number, RegExp][] = [
      ["Integration not found", 404, /^The App ID is wrong/],
      ["Not Found", 404, /^The Installation ID is wrong/],
      [
        "A JSON web token could not be decoded",
        401,
        /^The private key does not belong to the app with App ID 123456/,
      ],
    ];
    for (const [message, status, expected] of cases) {
      const { svc, rows, stored } = makeService(respond(message, status));
      await expect(svc.createFromTemplate(createInput())).rejects.toMatchObject(
        { code: "BAD_REQUEST", message: expect.stringMatching(expected) },
      );
      expect(rows.size).toBe(0);
      expect(stored.size).toBe(0);
    }
  });

  it("rejects an Installation ID that is not a number before reaching GitHub", async () => {
    const { svc, tokenCalls } = makeService();
    await expect(
      svc.createFromTemplate(
        createInput({
          installationId: "https://github.com/settings/installations/987654",
        }),
      ),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/^The Installation ID must be a number/),
    });
    expect(tokenCalls).toHaveLength(0);
  });

  it("fails before persisting when the private key is invalid", async () => {
    const { svc, rows, stored } = makeService();
    await expect(
      svc.createFromTemplate(createInput({ privateKey: "not-a-key" })),
    ).rejects.toThrow(
      /^The private key is not valid: it must be a PEM-encoded/,
    );
    expect(rows.size).toBe(0);
    expect(stored.size).toBe(0);
  });

  it("removing the installation removes the Secret of every connection made from it", async () => {
    const { svc, rows, deleted, leftOver } = makeService();
    const id = await leftOver();
    await svc.deleteConnection(parentIdOf(rows, id));
    expect(deleted).toEqual([SECRET_PATH, CHILD_SECRET_PATH]);
  });

  it("removing a connection keeps the installation's key", async () => {
    const { svc, rows, deleted, stored, leftOver } = makeService();
    const id = await leftOver();
    await svc.deleteConnection(id);
    expect(deleted).toEqual([CHILD_SECRET_PATH]);
    expect(stored.get(SECRET_PATH)!.private_key).toBe(PRIVATE_KEY_PEM.trim());
    expect(rows.size).toBe(1);
  });

  it("reports expired once the token horizon has passed", async () => {
    const { svc, rows, leftOver } = makeService();
    const id = await leftOver();
    const conn = rows.get(id)!;
    const auth: ConnectionAuthConfig = {
      ...(conn.auth as Extract<ConnectionAuthConfig, { kind: "github-app" }>),
      expiresAt: Math.floor(Date.now() / 1000) - 60,
    };
    rows.set(id, { ...conn, auth });
    const view = await svc.getConnection(id);
    expect(view?.status).toBe("expired");
  });

  it("exposes the injected GitHub hosts on the view", async () => {
    const { svc, leftOver } = makeService();
    const id = await leftOver();
    const view = await svc.getConnection(id);
    expect(view?.host).toBe("github.com");
    expect(view?.hosts).toEqual([
      "api.github.com",
      "github.com",
      "raw.githubusercontent.com",
      "uploads.github.com",
    ]);
  });

  it("rotates the private key, normalizing a flattened PEM paste", async () => {
    const { svc, rows, stored, leftOver } = makeService();
    const id = await leftOver();
    const created = rows.get(id)!;
    if (created.auth.kind !== "github-app") throw new Error("kind");
    rows.set(id, {
      ...created,
      auth: { ...created.auth, refreshFailedAt: 1700000000 },
    });

    const { privateKey: rotatedPem } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
    });
    await svc.update(parentIdOf(rows, id), {
      value: rotatedPem.replaceAll("\n", "\\n"),
    });

    expect(stored.get(SECRET_PATH)!.private_key).toBe(rotatedPem.trim());
    const auth = rows.get(id)!.auth;
    if (auth.kind !== "github-app") throw new Error("kind");
    expect(auth.refreshFailedAt).toBeUndefined();
    expect((await svc.getConnection(id))?.status).toBe("active");
  });

  it("refuses to replace the key on a connection made from an installation", async () => {
    const { svc, stored, leftOver } = makeService();
    const id = await leftOver();

    await expect(
      svc.update(id, { value: PRIVATE_KEY_PEM }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: /Replace the key on the installation/,
    });
    expect(stored.get(SECRET_PATH)!.private_key).toBe(PRIVATE_KEY_PEM.trim());
  });

  it("stores the new private key even when a re-mint went first", async () => {
    const { svc, repo, stored } = makeService();
    const id = await svc.createFromTemplate(createInput());
    const readRow = repo.getById.bind(repo);
    repo.getById = async (connectionId) => {
      const fresh = await readRow(connectionId);
      if (!fresh || fresh.auth.kind !== "github-app") return fresh;
      return {
        ...fresh,
        auth: { ...fresh.auth, expiresAt: (fresh.auth.expiresAt ?? 0) + 60 },
      };
    };

    const { privateKey: rotatedPem } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
    });
    await svc.update(id, { value: rotatedPem });

    expect(stored.get(SECRET_PATH)!.private_key).toBe(rotatedPem.trim());
  });

  it("leaves the connection untouched when the new key is unusable", async () => {
    const { svc, rows, stored } = makeService();
    const id = await svc.createFromTemplate(createInput());
    const authBefore = rows.get(id)!.auth;

    await expect(svc.update(id, { value: "not-a-key" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: /PEM-encoded/,
    });

    expect(stored.get(SECRET_PATH)!.private_key).toBe(PRIVATE_KEY_PEM.trim());
    expect(rows.get(id)!.auth).toEqual(authBefore);
  });
});

describe("github-app connection left from an earlier release", () => {
  const okToken = () =>
    new Response(
      JSON.stringify({ token: "ghs_2", expires_at: "2027-01-15T13:00:00Z" }),
      { status: 201, headers: { "content-type": "application/json" } },
    );

  it("surfaces the stored scope on the connection view", async () => {
    const { svc, leftOver } = makeService(okToken);
    const id = await leftOver({
      repositories: ["docs"],
      permissions: { contents: "read" },
    });
    expect((await svc.getConnection(id))?.githubAppScope).toEqual({
      repositories: ["docs"],
      permissions: { contents: "read" },
    });
  });

  it("marks full access on the view instead of a scope", async () => {
    const { svc, leftOver } = makeService(okToken);
    const id = await leftOver();
    const view = await svc.getConnection(id);
    expect(view?.githubAppScope).toBeUndefined();
    expect(view?.fullAccess).toBe(true);
  });

  it("probes the installation using the connection's stored key", async () => {
    const { svc, tokenCalls, leftOver } = makeService((url) =>
      url.endsWith("/app/installations/987654")
        ? new Response(
            JSON.stringify({
              permissions: { contents: "write" },
              repository_selection: "selected",
              account: { login: "dam-agents" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          )
        : url.includes("/installation/repositories")
          ? new Response(
              JSON.stringify({ repositories: [{ id: 12, name: "docs" }] }),
              { status: 200, headers: { "content-type": "application/json" } },
            )
          : okToken(),
    );
    const id = await leftOver();

    const probe = await svc.probeGitHubAppInstallationForConnection({
      connectionId: id,
    });

    expect(probe.permissions).toEqual({ contents: "write" });
    expect(probe.repositories).toEqual([{ id: 12, name: "docs" }]);
    expect(tokenCalls).toContain(
      "https://api.github.com/app/installations/987654",
    );
  });
});

describe("github-app credential check", () => {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    });

  function github(
    overrides: { mint?: () => Response; installation?: () => Response } = {},
  ) {
    return (url: string) => {
      if (url.includes("/access_tokens")) {
        return (
          overrides.mint?.() ??
          json({ token: "ghs_1", expires_at: "2027-01-15T13:00:00Z" }, 201)
        );
      }
      if (url.endsWith("/app/installations/987654")) {
        return (
          overrides.installation?.() ??
          json({ app_slug: "dam-bot", account: { login: "dam-agents" } })
        );
      }
      if (url.includes("/installation/repositories")) {
        return json({
          total_count: 2,
          repositories: [
            { id: 12, name: "docs" },
            { id: 34, name: "web" },
          ],
        });
      }
      return new Response(null, { status: 204 });
    };
  }

  // TEST_SCENARIO: a GitHub App connection that mints a token is saved with a passed check that names the bot, the account the app is installed on and the repositories the token reaches, so the CLI and the page can tell the user who the connection acts as.
  it("names the bot, the installation's account and the repositories on save", async () => {
    const { svc } = makeService(github());
    const id = await svc.createFromTemplate(createInput());

    const check = (await svc.getConnection(id))?.check;
    expect(check).toMatchObject({
      status: "passed",
      account: "dam-bot[bot]",
      installedOn: "dam-agents",
      repositories: ["docs", "web"],
    });
    expect(check).not.toHaveProperty("repositoriesTruncated");
    expect(Date.parse(check!.at)).not.toBeNaN();
  });

  // TEST_SCENARIO: a custom Enterprise endpoint can answer the check with an app slug, an account or repository names that carry terminal escape bytes or no end, and the check is shown in a terminal and kept on the connection, so the labels arrive stripped of control bytes and capped.
  it("strips control bytes and caps the labels a hostile endpoint returns", async () => {
    const esc = "\u001b[31m";
    const { svc } = makeService((url) => {
      if (url.includes("/access_tokens"))
        return json(
          { token: "ghs_1", expires_at: "2027-01-15T13:00:00Z" },
          201,
        );
      if (url.endsWith("/app/installations/987654"))
        return json({
          app_slug: `${esc}dam-bot`,
          account: { login: `dam\u009b2J\r\nag\u0007ents` },
        });
      if (url.includes("/installation/repositories"))
        return json({
          total_count: 2,
          repositories: [
            { id: 12, name: `${esc}docs` },
            { id: 34, name: "r".repeat(5000) },
          ],
        });
      return new Response(null, { status: 204 });
    });
    const id = await svc.createFromTemplate(createInput());

    const check = (await svc.getConnection(id))?.check;
    expect(check).toMatchObject({
      status: "passed",
      account: "[31mdam-bot[bot]",
      installedOn: "dam2Jagents",
    });
    expect(check!.repositories).toEqual(["[31mdocs", "r".repeat(200)]);
  });

  // TEST_SCENARIO: the token the check minted for itself is revoked, and the token the connection holds stays its own, so a check on demand leaves no extra live token behind.
  it("checks a stored connection again and revokes the token it minted", async () => {
    let mints = 0;
    const { svc, stored, tokenCalls, leftOver } = makeService(
      github({
        mint: () =>
          json(
            { token: `ghs_${++mints}`, expires_at: "2027-01-15T13:00:00Z" },
            201,
          ),
      }),
    );
    const id = await leftOver();

    const check = await svc.checkCredential(id);

    expect(check).toMatchObject({ status: "passed", account: "dam-bot[bot]" });
    expect(mints).toBe(2);
    expect(tokenCalls.at(-1)).toBe("https://api.github.com/installation/token");
    expect(stored.get(CHILD_SECRET_PATH)!.access_token).toBe("ghs_left_2");
    expect((await svc.getConnection(id))?.check?.status).toBe("passed");
  });

  // TEST_SCENARIO: a key revoked or an installation removed after the save is found on demand: the check fails with the input GitHub rejected and the listing keeps that result, so the user learns before an agent's gh call is refused.
  it("fails a stored connection GitHub no longer accepts, naming the input", async () => {
    let refuse = false;
    const { svc } = makeService(
      github({
        mint: () =>
          refuse
            ? json({ message: "Not Found" }, 404)
            : json({ token: "ghs_1", expires_at: "2027-01-15T13:00:00Z" }, 201),
      }),
    );
    const id = await svc.createFromTemplate(createInput());
    refuse = true;

    const check = await svc.checkCredential(id);

    expect(check?.status).toBe("failed");
    expect(check?.reason).toMatch(/^The Installation ID is wrong/);
    expect((await svc.getConnection(id))?.check?.status).toBe("failed");
  });

  // TEST_SCENARIO: a suspended installation answers 403, which fails the check with advice about the installation.
  it("fails a suspended installation", async () => {
    let refuse = false;
    const { svc } = makeService(
      github({
        mint: () =>
          refuse
            ? json({ message: "This installation has been suspended" }, 403)
            : json({ token: "ghs_1" }, 201),
      }),
    );
    const id = await svc.createFromTemplate(createInput());
    refuse = true;

    const check = await svc.checkCredential(id);

    expect(check?.status).toBe("failed");
    expect(check?.reason).toMatch(/not suspended/);
  });

  // TEST_SCENARIO: a GitHub outage says nothing about the app's credentials, so the check is unchecked rather than failed.
  it("leaves the check unchecked when GitHub has an outage", async () => {
    let outage = false;
    const { svc } = makeService(
      github({
        mint: () =>
          outage
            ? new Response("oops", { status: 502 })
            : json({ token: "ghs_1" }, 201),
      }),
    );
    const id = await svc.createFromTemplate(createInput());
    outage = true;

    const check = await svc.checkCredential(id);

    expect(check?.status).toBe("unchecked");
    expect(check?.reason).toMatch(/HTTP 502/);
  });

  // TEST_SCENARIO: the bot and the repositories are details: when GitHub will not say them, the check still passes on the minted token, without the details.
  it("passes without details when the installation cannot be read", async () => {
    const { svc } = makeService(
      github({ installation: () => json({ message: "Not Found" }, 404) }),
    );
    const id = await svc.createFromTemplate(createInput());

    const check = (await svc.getConnection(id))?.check;
    expect(check?.status).toBe("passed");
    expect(check).not.toHaveProperty("account");
    expect(check?.repositories).toEqual(["docs", "web"]);
  });

  // TEST_SCENARIO: a key rotation records a fresh check, so the result reads as the new key's.
  it("records a fresh check when the private key is rotated", async () => {
    const { svc, rows } = makeService(github());
    const id = await svc.createFromTemplate(createInput());
    const row = rows.get(id)!;
    rows.set(id, {
      ...row,
      inputs: {
        ...row.inputs,
        credentialCheck: {
          status: "failed",
          reason: "old",
          at: "2026-01-01T00:00:00Z",
        },
      },
    });

    await svc.update(id, { value: PRIVATE_KEY_PEM });

    expect((await svc.getConnection(id))?.check).toMatchObject({
      status: "passed",
      account: "dam-bot[bot]",
    });
  });

  // TEST_SCENARIO: an installation with more repositories than one page lists the first page and says the list is truncated, rather than claim it is complete.
  it("flags a repository list longer than one page", async () => {
    const respond = github();
    const { svc } = makeService((url) =>
      url.includes("/installation/repositories")
        ? json({ total_count: 250, repositories: [{ id: 12, name: "docs" }] })
        : respond(url),
    );
    const id = await svc.createFromTemplate(createInput());

    expect((await svc.getConnection(id))?.check).toMatchObject({
      repositories: ["docs"],
      repositoriesTruncated: true,
    });
  });
});

describe("github-app connections made from one installation", () => {
  function numberedMints() {
    let mints = 0;
    return (url: string) =>
      url.includes("/access_tokens")
        ? new Response(
            JSON.stringify({
              token: `ghs_${++mints}`,
              expires_at: "2027-01-15T13:00:00Z",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          )
        : new Response(null, { status: 204 });
  }

  // TEST_SCENARIO: a replaced private key is written once, on the installation, and every connection made from it mints a fresh token with it right away.
  it("re-mints every connection when the installation's key is replaced", async () => {
    const { svc, rows, stored, leftOver } = makeService(numberedMints());
    const first = await leftOver();
    const parentId = parentIdOf(rows, first);
    await leftOver({ repositories: ["docs"] }, 3);

    await svc.update(parentId, { value: PRIVATE_KEY_PEM });

    const fresh = [
      stored.get(CHILD_SECRET_PATH)!.access_token,
      stored.get("secret-connection:github-app-3")!.access_token,
    ];
    expect(fresh.every((token) => /^ghs_\d+$/.test(token ?? ""))).toBe(true);
    expect(new Set(fresh).size).toBe(2);
  });

  // TEST_SCENARIO: the installation itself may be given to an agent now: a grant set that names it passes the check every grant set does, and what the grant gets is decided by its scope (connections-github-installation-grants.test.ts).
  it("lets the installation itself be given to an agent", async () => {
    const { svc } = makeService();
    const parentId = await svc.createFromTemplate(createInput());
    await expect(svc.validateGrantSet([parentId])).resolves.not.toThrow();
  });
});

describe("github-app connection activity", () => {
  // TEST_SCENARIO: an installation is what the owner connects, so the installation raises the connect and remove events that the activity log, the usage metrics and the getting-started tasks count. A connection an earlier release made from it raises neither when it goes, its own or with the installation, so the conversion of one into a grant, and the removal of a converted account, are never counted as two removals.
  it("raises the events for the installation and none for a connection made from it", async () => {
    const seen: DomainEvent[] = [];
    const sub = events$().subscribe((e) => {
      if (
        e.type === EventType.ConnectionCreated ||
        e.type === EventType.ConnectionRemoved
      )
        seen.push(e);
    });
    try {
      const { svc, leftOver } = makeService();
      const id = await svc.createFromTemplate(createInput());
      const left = await leftOver();
      await svc.deleteConnection(left);
      await leftOver({ repositories: ["api"] }, 3);
      await svc.deleteConnection(id);
      expect(
        seen.map((e) => [e.type, "connectionKey" in e && e.connectionKey]),
      ).toEqual([
        [EventType.ConnectionCreated, id],
        [EventType.ConnectionRemoved, id],
      ]);
    } finally {
      sub.unsubscribe();
    }
  });
});
