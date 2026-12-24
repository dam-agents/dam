import { platformOwnScope } from "api-server-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GrantScope,
  Connection,
  ConnectionAuthConfig,
  SecretRef,
} from "api-server-api";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { type DomainEvent, events$, EventType } from "../../events.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import {
  createOAuthEngine,
  type OAuthEngine,
  type PendingFlow,
} from "../../modules/connections/infrastructure/oauth-engine.js";
import { createGitHubAppEngine } from "../../modules/connections/infrastructure/github-app-engine.js";
import {
  buildConnectionSdsFields,
  CONNECTION_TOKEN_PLACEHOLDER,
  sdsFileKeyForHost,
} from "../../modules/connections/domain/connection-sds.js";
import { refreshOAuthAccessToken } from "../../modules/connections/services/oauth-token.js";
import {
  createOAuthFlowService,
  type OAuthFlowPendingCtx,
} from "../../modules/connections/services/oauth-flow.js";
import type { XactLock } from "../../core/xact-lock.js";
import type { ConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import type { RuntimeMutator } from "../../modules/runtime-delivery/index.js";
import {
  fakeMcpToolLister,
  memorySecretStore,
  noConnectionsParent,
  type StoredSecret,
  unused,
  ownerGrantCheck,
} from "../helpers/connections-service.js";

/**
 * TEST_OVERVIEW: a GitHub sign-in made through the GitHub App is a parent: it
 * holds the user token and the refresh token, and its own Secret reaches no
 * agent. An agent is given the sign-in itself, and its grant carries what it
 * reaches: a scope (an account, repositories, permissions) GitHub derives a
 * token for, or everything the sign-in reaches. Renewing the sign-in renews
 * every grant's token. A connection made from the sign-in by an earlier
 * release is made by nothing any more; while one is left, the sign-in still
 * renews it, and removing the sign-in removes it.
 */

const NOW_MS = 1_800_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const OWNER = "owner-sub";
const PARENT_SECRET = "secret-sign-in";
const API_SDS = sdsFileKeyForHost("api.github.com");

type OAuthAuth = Extract<ConnectionAuthConfig, { kind: "oauth" }>;

const ref = (path: string, field: string): SecretRef => ({
  storeId: "test",
  path,
  field,
});

const CONTRIBUTIONS: Connection["contributions"] = [
  {
    kind: "egress-inject",
    host: "api.github.com",
    headerName: "Authorization",
    valueFormat: "Bearer {value}",
  },
];

function signIn(): Connection {
  return {
    id: "conn-signin",
    ownerId: OWNER,
    templateId: "github",
    name: "github",
    inputs: { accountLabel: "octocat" },
    isParent: true,
    auth: {
      kind: "oauth",
      clientId: "Iv1.client",
      refreshTokenRef: ref(PARENT_SECRET, "refresh_token"),
      accessTokenRef: ref(PARENT_SECRET, "access_token"),
      scopes: [],
      tokenUrl: "https://github.com/login/oauth/access_token",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      connectedAt: NOW_SEC - 3600,
      expiresAt: NOW_SEC + 28_000,
      tokenEndpointAcceptJson: true,
    },
    contributions: CONTRIBUTIONS,
  };
}

interface Call {
  url: string;
  body: Record<string, unknown> | undefined;
  authorization: string | undefined;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeGitHub() {
  const calls: Call[] = [];
  const state = { refuseScoped: false, failScoped: false, scoped: 0 };
  const engine = createGitHubAppEngine({
    now: () => NOW_MS,
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(url),
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined,
        authorization: (init?.headers as Record<string, string> | undefined)
          ?.Authorization,
      };
      calls.push(call);
      if (call.url.endsWith("/token/scoped")) {
        if (state.refuseScoped) {
          return json({ message: "Validation Failed" }, 422);
        }
        if (state.failScoped) {
          return json({ message: "Server Error" }, 500);
        }
        state.scoped += 1;
        return json({
          token: `ghu_scoped_${state.scoped}`,
          expires_at: new Date((NOW_SEC + 1800) * 1000).toISOString(),
          installation: { account: { login: "acme" } },
        });
      }
      if (call.url.includes("/user/installations?")) {
        return json({
          installations: [
            {
              id: 100,
              target_id: 42,
              account: { id: 42, login: "acme" },
              permissions: { contents: "write" },
              repository_selection: "selected",
            },
          ],
        });
      }
      if (call.url.includes("/user/installations/100/repositories")) {
        return json({
          repositories: [
            { id: 7, name: "docs" },
            { id: 8, name: "web" },
          ],
        });
      }
      return json({ message: "Not Found" }, 404);
    }) as typeof fetch,
  });
  return { engine, calls, state };
}

function makeSecretStore() {
  const secrets = new Map<string, StoredSecret>([
    [
      PARENT_SECRET,
      {
        fields: { access_token: "ghu_user", refresh_token: "ghr_1" },
        annotations: {},
        purpose: "connection",
      },
    ],
  ]);
  const deleted: string[] = [];
  const base = memorySecretStore(secrets);
  const store = unused<SecretStore>({
    ...base,
    put: async (r, fields, meta) => base.put(r, { ...fields }, meta),
    delete: async (r) => {
      deleted.push(r.path);
      await base.delete(r);
    },
  });
  const stored = {
    get: (path: string) => secrets.get(path)?.fields,
    has: (path: string) => secrets.has(path),
    set: (path: string, fields: Record<string, string>) =>
      void secrets.set(path, {
        fields: { ...fields },
        annotations: secrets.get(path)?.annotations ?? {},
        purpose: secrets.get(path)?.purpose ?? "connection",
      }),
    get size() {
      return secrets.size;
    },
  };
  const annotations = {
    get: (path: string) => secrets.get(path)?.annotations,
  };
  return { store, stored, annotations, deleted };
}

function makeRepo(
  initial: Connection[],
  opts: {
    grantSetFails?: (connectionIds: readonly string[]) => boolean;
    subAgentsOf?: Record<string, string[]>;
  } = {},
) {
  const rows = new Map(initial.map((c) => [c.id, c]));
  const grants = new Set<string>();
  const own = new Map<
    string,
    { scope: GrantScope | null; derivedKey: string }
  >();
  const agentsOf = (id: string) =>
    [...grants].flatMap((g) => {
      const [c, a] = g.split("|");
      return c === id ? [a!] : [];
    });
  const repo = unused<ConnectionsRepository>({
    insert: async (input) => {
      if (
        [...rows.values()].some(
          (r) => !r.isParent === !input.isParent && r.name === input.name,
        )
      ) {
        throw Object.assign(new Error("duplicate"), { code: "23505" });
      }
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
    updateAuth: async (id, auth) => {
      const c = rows.get(id);
      if (c) rows.set(id, { ...c, auth });
    },
    updateContributions: async (id, contributions) => {
      const c = rows.get(id);
      if (c) rows.set(id, { ...c, contributions });
    },
    mergeInputs: async (id, inputs) => {
      const c = rows.get(id);
      if (c) rows.set(id, { ...c, inputs: { ...c.inputs, ...inputs } });
    },
    delete: async (id) => {
      const removed = [
        id,
        ...[...rows.values()].flatMap((c) => (c.parentId === id ? [c.id] : [])),
      ];
      for (const r of removed) {
        rows.delete(r);
        for (const g of grants) if (g.startsWith(`${r}|`)) grants.delete(g);
      }
    },
    grant: async (c, a, _access, held) => {
      if (grants.has(`${c}|${a}`)) return;
      grants.add(`${c}|${a}`);
      if (held) own.set(`${c}|${a}`, held);
    },
    grantSet: async (a, { grants: wanted, rescopes }) => {
      if (opts.grantSetFails?.(wanted.map((row) => row.connectionId)))
        throw new Error("grant failed");
      for (const row of wanted) {
        if (grants.has(`${row.connectionId}|${a}`)) continue;
        grants.add(`${row.connectionId}|${a}`);
        if (row.own) own.set(`${row.connectionId}|${a}`, row.own);
      }
      for (const rescope of rescopes)
        if (grants.has(`${rescope.connectionId}|${a}`))
          own.set(`${rescope.connectionId}|${a}`, {
            scope: rescope.scope,
            derivedKey: rescope.derivedKey,
          });
    },
    listHeldThrough: async (_connectionId, parents) =>
      parents.flatMap((parent) => opts.subAgentsOf?.[parent] ?? []),
    revoke: async (c, a) => {
      grants.delete(`${c}|${a}`);
      own.delete(`${c}|${a}`);
    },
    listAgentGrants: async (agentId) =>
      [...grants].flatMap((g) => {
        const [c, a] = g.split("|");
        return a === agentId
          ? [
              {
                connectionId: c!,
                grantedAt: new Date(0),
                preferred: false,
                toolAccess: null,
                channels: null,
                scope: own.get(g)?.scope ?? null,
                derivedKey: own.get(g)?.derivedKey ?? null,
              },
            ]
          : [];
      }),
    listConnectionsForAgent: async (agentId) =>
      [...rows.values()].filter((c) => grants.has(`${c.id}|${agentId}`)),
    setGrantScope: async (c, a, scope, derivedKey) => {
      if (!grants.has(`${c}|${a}`)) return false;
      if (derivedKey === null) own.delete(`${c}|${a}`);
      else own.set(`${c}|${a}`, { scope, derivedKey });
      return true;
    },
    listAgentsForConnection: async (id) => agentsOf(id),
    listGrantKeys: async (c) => [
      ...new Set(
        [...own]
          .filter(([k]) => k.startsWith(`${c}|`))
          .map(([, v]) => v.derivedKey),
      ),
    ],
  });
  return { repo, rows, grants, own };
}

const templates = createConnectionTemplateRegistry(
  buildCatalog({ github: { clientId: "Iv1.client", clientSecret: "shh" } }),
);

function makeService(
  initial: Connection[] = [signIn()],
  opts: {
    grantSetFails?: (connectionIds: readonly string[]) => boolean;
    subAgentsOf?: Record<string, string[]>;
    lock?: XactLock;
  } = {},
) {
  const { repo, rows, grants, own } = makeRepo(initial, opts);
  const secrets = makeSecretStore();
  const github = makeGitHub();
  const fannedOut: string[] = [];
  const svc = createConnectionsService({
    agentHasEditors: async () => false,
    signedIn: true,
    parentOf: noConnectionsParent,
    mcpToolLister: fakeMcpToolLister(),
    slackChannelLister: unused(),
    harnesses: { default: "claude-code", harnesses: [] },
    isRestrictedAgent: async () => false,
    isOwnedAgent: async () => true,
    ownerId: OWNER,
    grantCheck: ownerGrantCheck(OWNER),
    templates,
    repo,
    secretStore: secrets.store,
    fanOut: {
      project: async (input) => void fannedOut.push(input.agentId),
      publish: async () => {},
      relist: async () => {},
      apply: async (input) => void fannedOut.push(input.agentId),
    },
    oauthFlow: unused(),
    oauthEngine: createOAuthEngine({
      pendingStore: createMemoryTtlStore(600_000),
      now: () => NOW_MS,
    }),
    githubAppEngine: github.engine,
    s3CredentialProbe: unused(),
    providerModelCatalog: unused(),
    providerBalance: unused(),
    credentialProbe: { probe: async () => ({ status: "passed" }) },
    providerKeyProbe: { probe: async () => ({ ok: true }) },
    oauthCallbackUrl: "https://cb.example/oauth/callback",
    brandName: "Test",
    connectionLock:
      opts.lock ?? (<T>(_key: string, fn: () => Promise<T>) => fn()),
  });
  return { svc, repo, rows, grants, own, fannedOut, ...secrets, github };
}

function oauthAuthOf(conn: Connection | undefined): OAuthAuth {
  if (conn?.auth.kind !== "oauth") throw new Error("not an OAuth connection");
  return conn.auth;
}

/* UNIT_BOUNDARY_DESCRIPTION: a connection made from the sign-in by an earlier release, as it lies at rest: its reach on its own auth, and its token in a Secret of its own. Nothing makes one any more. */
interface LeftOver {
  id: string;
  reach: Partial<OAuthAuth>;
  token: string;
}

const NARROWED: LeftOver = {
  id: "conn-docs",
  reach: {
    githubUserTokenScope: {
      targetId: 42,
      targetLogin: "acme",
      repositoryIds: [7],
      repositoryNames: ["docs"],
      permissions: { contents: "read" },
    },
    expiresAt: NOW_SEC + 1800,
  },
  token: "ghu_scoped_0",
};

const FULL: LeftOver = {
  id: "conn-everything",
  reach: { fullAccess: true },
  token: "ghu_user",
};

const secretOf = (left: LeftOver) => `secret-of-${left.id}`;

function secondSignIn(): Connection {
  const second = signIn();
  return {
    ...second,
    id: "conn-signin-2",
    name: "github-2",
    auth: {
      ...oauthAuthOf(second),
      refreshTokenRef: ref("secret-signin-2", "refresh_token"),
      accessTokenRef: ref("secret-signin-2", "access_token"),
    },
  };
}

function serviceWith(...left: LeftOver[]) {
  const parent = signIn();
  const { isParent: _isParent, ...row } = parent;
  const t = makeService([
    parent,
    ...left.map((each): Connection => {
      const auth: OAuthAuth = {
        ...oauthAuthOf(parent),
        accessTokenRef: ref(secretOf(each), "access_token"),
        ...each.reach,
      };
      delete auth.refreshTokenRef;
      return { ...row, id: each.id, name: each.id, parentId: parent.id, auth };
    }),
  ]);
  for (const each of left)
    t.stored.set(secretOf(each), {
      access_token: each.token,
      ...buildConnectionSdsFields(CONTRIBUTIONS, each.token),
    });
  return t;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("GitHub sign-in — the sign-in itself", () => {
  // TEST_SCENARIO: signing in gives no agent anything yet: the sign-in is a parent and its Secret names no host to inject on. A grant of a sign-in that has not finished is refused, since there is no user token to give an agent a token from.
  it("is a parent that no agent holds before the sign-in finishes", async () => {
    const { svc, rows, annotations } = makeService([]);
    const id = await svc.createFromTemplate({
      templateId: "github",
      name: "github",
      authKind: "oauth",
    });

    expect(rows.get(id)?.isParent).toBe(true);
    expect((await svc.getConnection(id))?.isParent).toBe(true);
    const secretPath = oauthAuthOf(rows.get(id)).accessTokenRef.path;
    expect(annotations.get(secretPath)).toEqual({});

    await expect(
      svc.setAgentConnections("agent-a", [id]),
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: /has not finished/,
    });
  });
});

describe("GitHub sign-in — given to an agent", () => {
  const SCOPE = {
    kind: "github-sign-in" as const,
    scope: {
      targetId: 42,
      repositoryIds: [7],
      permissions: { contents: "read" },
    },
  };
  const derivedOf = (rows: Map<string, Connection>) =>
    oauthAuthOf(rows.get("conn-signin")).derived ?? [];

  // TEST_SCENARIO: a set names two scopes and the second does not fit its Connection, so the set fails after the first scope's token was issued. The failure collects that token: the sign-in keeps no token that no grant names.
  it("collects a token it issued when a later scope is refused", async () => {
    const t = makeService([signIn(), secondSignIn()]);
    t.stored.set("secret-signin-2", {
      access_token: "ghu_user",
      refresh_token: "ghr_2",
    });
    await expect(
      t.svc.setAgentConnections("agent-a", ["conn-signin", "conn-signin-2"], {
        scopes: new Map<string, GrantScope>([
          ["conn-signin", SCOPE],
          ["conn-signin-2", platformOwnScope()],
        ]),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(derivedOf(t.rows)).toEqual([]);
  });

  // TEST_SCENARIO: another writer creates and grants a sign-in after the set prepared its keys and before it takes the lock, and the set asks for a narrower scope on it. The set has no token for that scope, so it refuses and writes nothing rather than report a success that left the broader grant in place.
  it("refuses a scope whose key the write did not prepare", async () => {
    let grantOnLock: (() => void) | null = null;
    const lock: XactLock = async (key, fn) => {
      if (grantOnLock && key.startsWith("agent:connections:")) {
        const write = grantOnLock;
        grantOnLock = null;
        write();
      }
      return fn();
    };
    const t = makeService([signIn()], { lock });
    t.stored.set("secret-signin-2", {
      access_token: "ghu_user",
      refresh_token: "ghr_2",
    });
    await t.svc.setAgentConnections("agent-a", ["conn-signin"]);

    const made = secondSignIn();
    grantOnLock = () => {
      t.rows.set(made.id, made);
      t.grants.add("conn-signin-2|agent-a");
    };
    await expect(
      t.svc.setAgentConnections("agent-a", ["conn-signin", "conn-signin-2"], {
        scopes: new Map<string, GrantScope>([["conn-signin-2", SCOPE]]),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    expect(t.own.has("conn-signin-2|agent-a")).toBe(false);
    expect(t.grants.has("conn-signin-2|agent-a")).toBe(true);
  });

  // TEST_SCENARIO: the set's write fails, so none of its rows landed. The rollback must write nothing back: the grant keeps the scope it had and no scope write runs.
  it("compensates nothing when the set's write fails", async () => {
    let fails = false;
    const { svc, repo, own } = makeService([signIn()], {
      grantSetFails: () => fails,
    });
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    const before = own.get("conn-signin|agent-a")?.scope;
    const written = vi.spyOn(repo, "setGrantScope");
    fails = true;
    await expect(
      svc.setAgentConnections("agent-a", ["conn-signin"], {
        scopes: new Map([["conn-signin", SCOPE]]),
      }),
    ).rejects.toThrow(/grant failed/);
    expect(written).not.toHaveBeenCalled();
    expect(own.get("conn-signin|agent-a")?.scope).toEqual(before);
  });

  // TEST_SCENARIO: a grant of a sign-in with no scope reaches all the sign-in does. The grant names a token of its own, in a derived Secret with the sign-in's injection; the sign-in's own Secret, which holds the refresh token, is never named.
  it("gives an agent a token for all the sign-in reaches when it names no scope", async () => {
    const { svc, rows, own, stored } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);

    expect(own.get("conn-signin|agent-a")).toEqual({
      scope: null,
      derivedKey: "github-full",
    });
    const [entry] = derivedOf(rows);
    expect(entry).toMatchObject({
      key: "github-full",
      inputs: { scope: "full" },
    });
    expect(entry!.valueRef.path).not.toBe(PARENT_SECRET);
    const secret = stored.get(entry!.valueRef.path)!;
    expect(secret.value).toBe("ghu_user");
    expect(secret[API_SDS]).toContain("Bearer ghu_user");
    expect(JSON.stringify(secret)).not.toContain("ghr_1");
  });

  // TEST_SCENARIO: a scope on the grant gives the agent the token GitHub derives for it. A second agent with the same scope shares that token, so GitHub is asked once; the token for all the sign-in reaches, which no grant names any more, is removed with its Secret.
  it("shares the token for a scope between agents, and removes one no grant names", async () => {
    const { svc, rows, own, stored, github } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    await svc.setAgentConnections("agent-b", ["conn-signin"]);
    const full = derivedOf(rows)[0]!;

    await svc.setGrantScope({
      agentId: "agent-a",
      connectionId: "conn-signin",
      scope: SCOPE,
    });
    await svc.setGrantScope({
      agentId: "agent-b",
      connectionId: "conn-signin",
      scope: SCOPE,
    });

    const keyA = own.get("conn-signin|agent-a")!.derivedKey;
    expect(keyA).toMatch(/^github-[0-9a-f]{16}$/);
    expect(own.get("conn-signin|agent-b")!.derivedKey).toBe(keyA);
    expect(github.calls.filter((c) => c.url.endsWith("/scoped"))).toHaveLength(
      1,
    );
    expect(derivedOf(rows).map((d) => d.key)).toEqual([keyA]);
    expect(stored.get(derivedOf(rows)[0]!.valueRef.path)!.value).toBe(
      "ghu_scoped_1",
    );
    expect(stored.has(full.valueRef.path)).toBe(false);
  });

  // TEST_SCENARIO: taking the sign-in away from the last agent that holds a token removes that token and its Secret.
  it("removes the token when its last grant goes", async () => {
    const { svc, rows, stored } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    const [entry] = derivedOf(rows);
    await svc.setAgentConnections("agent-a", []);
    expect(derivedOf(rows)).toEqual([]);
    expect(stored.has(entry!.valueRef.path)).toBe(false);
  });

  // TEST_SCENARIO: another grant's removal collects the shared token between its issue and the new grant's write, as a removal that runs at the same moment can. The new grant still ends with its token, issued again, so the agent does not lose GitHub.
  it("issues a shared token again when a removal collected it meanwhile", async () => {
    const { svc, repo, rows } = makeService();
    const write = repo.grant;
    repo.grant = async (...args) => {
      const parent = rows.get("conn-signin")!;
      rows.set("conn-signin", {
        ...parent,
        auth: { ...oauthAuthOf(parent), derived: [] },
      });
      return write(...args);
    };
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    expect(derivedOf(rows).map((d) => d.key)).toEqual(["github-full"]);
  });

  // TEST_SCENARIO: a token GitHub derives for a scope lasts a shorter time than the sign-in's user token. Issuing one moves the sign-in's renewal date up to it, so the renewal comes before the grant's token runs out.
  it("moves the sign-in's renewal up to a grant token that expires earlier", async () => {
    const { svc, rows } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    expect(oauthAuthOf(rows.get("conn-signin")).expiresAt).toBe(
      NOW_SEC + 28_000,
    );
    await svc.setGrantScope({
      agentId: "agent-a",
      connectionId: "conn-signin",
      scope: SCOPE,
    });
    expect(oauthAuthOf(rows.get("conn-signin")).expiresAt).toBe(NOW_SEC + 1800);
  });

  // TEST_SCENARIO: an agent that holds the sign-in gets a scope through a set of grants, the way a child takes its parent's scope. Its grant names the token for the scope, and the token it named before, which no grant names now, is removed with its Secret.
  it("removes a held grant's old token when a set gives it a scope", async () => {
    const { svc, rows, own, stored } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    const full = derivedOf(rows)[0]!;
    await svc.setAgentConnections("agent-a", ["conn-signin"], {
      scopes: new Map([["conn-signin", SCOPE]]),
    });
    const key = own.get("conn-signin|agent-a")!.derivedKey;
    expect(key).not.toBe("github-full");
    expect(derivedOf(rows).map((d) => d.key)).toEqual([key]);
    expect(stored.has(full.valueRef.path)).toBe(false);
  });

  // TEST_SCENARIO: builder holds the sign-in, and tester holds it as builder does. Every change of builder's grant writes tester's gateway again too, whichever call makes it, and a change of another agent's grant does not.
  it("refreshes the sub-agents that hold it through the agent whose grant changes", async () => {
    const { svc, fannedOut } = makeService([signIn()], {
      subAgentsOf: { builder: ["tester"] },
    });
    const refreshedBy = async (change: () => Promise<unknown>) => {
      fannedOut.length = 0;
      await change();
      return [...new Set(fannedOut)].sort();
    };
    const scopeOf = (repositoryId: number) => ({
      ...SCOPE,
      scope: { ...SCOPE.scope, repositoryIds: [repositoryId] },
    });
    await svc.setAgentConnections("builder", ["conn-signin"]);
    await svc.setAgentConnections("other", ["conn-signin"]);

    expect(
      await refreshedBy(() =>
        svc.setGrantScope({
          agentId: "builder",
          connectionId: "conn-signin",
          scope: scopeOf(7),
        }),
      ),
    ).toEqual(["builder", "tester"]);
    expect(
      await refreshedBy(() =>
        svc.setAgentConnections("builder", ["conn-signin"], {
          scopes: new Map([["conn-signin", scopeOf(8)]]),
        }),
      ),
    ).toEqual(["builder", "tester"]);
    expect(
      await refreshedBy(() => svc.setAgentConnections("builder", [])),
    ).toEqual(["builder", "tester"]);
    expect(
      await refreshedBy(() => svc.refreshAgent("other", "conn-signin")),
    ).toEqual(["other"]);
  });

  // TEST_SCENARIO: the owner adds the sign-in to an agent with a scope in one step. The agent's grant is written with the token for that scope, and no token for all the sign-in reaches is ever made for it.
  it("gives an agent the sign-in with a scope in one step", async () => {
    const { svc, rows, own, stored } = makeService();
    await svc.setGrantScope({
      agentId: "agent-a",
      connectionId: "conn-signin",
      scope: SCOPE,
    });
    expect(own.get("conn-signin|agent-a")!.derivedKey).toMatch(
      /^github-[0-9a-f]{16}$/,
    );
    expect(derivedOf(rows).map((d) => d.key)).not.toContain("github-full");
    for (const entry of derivedOf(rows))
      expect(stored.get(entry.valueRef.path)!.value).not.toBe("ghu_user");
  });

  // TEST_SCENARIO: the names the owner reads on a grant's scope are the ones GitHub reports for its account and repositories, read with the sign-in's token. Names a caller sends are dropped, so a scope cannot be shown as reaching something it does not.
  it("stores the account and repository names GitHub reports, not the caller's", async () => {
    const { svc, own } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    await svc.setGrantScope({
      agentId: "agent-a",
      connectionId: "conn-signin",
      scope: {
        kind: "github-sign-in",
        scope: {
          targetId: 42,
          targetLogin: "someone-else",
          repositoryIds: [7],
          repositoryNames: ["not-docs"],
        },
      },
    });
    expect(own.get("conn-signin|agent-a")!.scope).toEqual({
      kind: "github-sign-in",
      scope: {
        targetId: 42,
        targetLogin: "acme",
        repositoryIds: [7],
        repositoryNames: ["docs"],
      },
    });
  });

  // TEST_SCENARIO: a scope that names another kind of connection's scope is refused on a sign-in.
  it("refuses a scope that does not fit a sign-in", async () => {
    const { svc } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    await expect(
      svc.setGrantScope({
        agentId: "agent-a",
        connectionId: "conn-signin",
        scope: platformOwnScope(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("GitHub sign-in — renewal", () => {
  function refreshingEngine(): OAuthEngine {
    return {
      refresh: async () => ({
        accessToken: "ghu_user2",
        refreshToken: "ghr_2",
        expiresAt: NOW_SEC + 28_800,
      }),
    } as unknown as OAuthEngine;
  }

  // TEST_SCENARIO: GitHub rotates the user token on every refresh, so each connection made from the sign-in gets a token from the new one: the full-access one the new user token, a narrowed one a freshly derived token.
  it("gives every connection a token from the new user token", async () => {
    const { repo, rows, stored, store, github } = serviceWith(NARROWED, FULL);
    const narrowed = NARROWED.id;
    const full = FULL.id;
    const parent = rows.get("conn-signin")!;

    const out = await refreshOAuthAccessToken({
      conn: parent,
      auth: oauthAuthOf(parent),
      engine: refreshingEngine(),
      githubAppEngine: github.engine,
      templates,
      secretStore: store,
      children: repo,
    });

    expect(stored.get(PARENT_SECRET)).toEqual({
      access_token: "ghu_user2",
      refresh_token: "ghr_2",
    });
    const fullSecret = oauthAuthOf(rows.get(full)).accessTokenRef.path;
    expect(stored.get(fullSecret)!.access_token).toBe("ghu_user2");
    expect(stored.get(fullSecret)![API_SDS]).toContain("ghu_user2");
    const narrowedSecret = oauthAuthOf(rows.get(narrowed)).accessTokenRef.path;
    expect(stored.get(narrowedSecret)!.access_token).toBe("ghu_scoped_1");
    expect(
      github.calls.filter((c) => c.url.endsWith("/scoped")).at(-1)?.body,
    ).toMatchObject({ access_token: "ghu_user2" });
    expect(out.expiresAt).toBe(NOW_SEC + 1800);
  });

  // TEST_SCENARIO: a grant's token renews with the sign-in like a connection made from it: the token for all the sign-in reaches is the new user token, and a scoped one is derived again from it.
  it("gives every grant's token one from the new user token", async () => {
    const { svc, repo, rows, stored, store, github } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    await svc.setAgentConnections("agent-b", ["conn-signin"]);
    await svc.setGrantScope({
      agentId: "agent-b",
      connectionId: "conn-signin",
      scope: {
        kind: "github-sign-in",
        scope: { targetId: 42, repositoryIds: [7] },
      },
    });
    const parent = rows.get("conn-signin")!;

    await refreshOAuthAccessToken({
      conn: parent,
      auth: oauthAuthOf(parent),
      engine: refreshingEngine(),
      githubAppEngine: github.engine,
      templates,
      secretStore: store,
      children: repo,
    });

    const byKey = new Map(
      (oauthAuthOf(rows.get("conn-signin")).derived ?? []).map((d) => [
        d.key,
        stored.get(d.valueRef.path)!,
      ]),
    );
    expect(byKey.get("github-full")!.value).toBe("ghu_user2");
    const scoped = [...byKey].find(([k]) => k !== "github-full")![1];
    expect(scoped.value).toBe("ghu_scoped_2");
    expect(scoped[API_SDS]).toContain("ghu_scoped_2");
  });

  // TEST_SCENARIO: GitHub refuses the scope of one grant's token at a renewal. That token's record is marked refused and the agent that holds it is shown so; the other agent's token renews and shows nothing. When GitHub gives the token again, the mark goes.
  it("shows the owner which agent's grant GitHub refused, until it renews", async () => {
    const { svc, repo, rows, store, github } = makeService();
    await svc.setAgentConnections("agent-a", ["conn-signin"]);
    await svc.setGrantScope({
      agentId: "agent-b",
      connectionId: "conn-signin",
      scope: {
        kind: "github-sign-in",
        scope: { targetId: 42, repositoryIds: [7] },
      },
    });
    const renew = async () => {
      const parent = rows.get("conn-signin")!;
      const out = await refreshOAuthAccessToken({
        conn: parent,
        auth: oauthAuthOf(parent),
        engine: refreshingEngine(),
        githubAppEngine: github.engine,
        templates,
        secretStore: store,
        children: repo,
      });
      await repo.updateAuth("conn-signin", {
        ...oauthAuthOf(rows.get("conn-signin")),
        ...(out.derived ? { derived: out.derived } : {}),
      });
    };
    const refusedFor = async (agentId: string) =>
      (await svc.getAgentConnections(agentId)).connections[0]!.tokenRefused;

    github.state.refuseScoped = true;
    await renew();
    expect(await refusedFor("agent-b")).toBe(true);
    expect(await refusedFor("agent-a")).toBeUndefined();

    github.state.refuseScoped = false;
    await renew();
    expect(await refusedFor("agent-b")).toBeUndefined();
  });

  // TEST_SCENARIO: a grant token is marked refused. Giving another agent the same scope asks GitHub for the token again: while GitHub still refuses, that agent gets no grant; once GitHub gives it, the agent is granted, the token is renewed in the Secret both grants name, and the mark is gone for the first agent too.
  it("asks GitHub again when a refused scope is given to another agent", async () => {
    const { svc, repo, rows, store, stored, github, grants } = makeService();
    const scope = {
      kind: "github-sign-in" as const,
      scope: { targetId: 42, repositoryIds: [7] },
    };
    await svc.setGrantScope({
      agentId: "agent-b",
      connectionId: "conn-signin",
      scope,
    });
    github.state.refuseScoped = true;
    const parent = rows.get("conn-signin")!;
    const out = await refreshOAuthAccessToken({
      conn: parent,
      auth: oauthAuthOf(parent),
      engine: refreshingEngine(),
      githubAppEngine: github.engine,
      templates,
      secretStore: store,
      children: repo,
    });
    await repo.updateAuth("conn-signin", {
      ...oauthAuthOf(rows.get("conn-signin")),
      ...(out.derived ? { derived: out.derived } : {}),
    });
    const entry = oauthAuthOf(rows.get("conn-signin")).derived![0]!;
    expect(entry.inputs.refusedAt).toBeDefined();

    await expect(
      svc.setGrantScope({
        agentId: "agent-c",
        connectionId: "conn-signin",
        scope,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(grants.has("conn-signin|agent-c")).toBe(false);

    github.state.refuseScoped = false;
    await svc.setGrantScope({
      agentId: "agent-c",
      connectionId: "conn-signin",
      scope,
    });
    const renewed = oauthAuthOf(rows.get("conn-signin")).derived![0]!;
    expect(renewed.inputs.refusedAt).toBeUndefined();
    expect(renewed.valueRef.path).toBe(entry.valueRef.path);
    expect(stored.get(renewed.valueRef.path)!.value).toMatch(/^ghu_scoped_/);
    expect(
      (await svc.getAgentConnections("agent-b")).connections[0]!.tokenRefused,
    ).toBeUndefined();
  });

  // TEST_SCENARIO: when GitHub refuses one connection's scope, that connection reads expired while its sibling is still renewed, so one narrowing never costs the others their access.
  it("parks a refused connection without costing its sibling", async () => {
    const { svc, repo, rows, stored, store, github } = serviceWith(
      NARROWED,
      FULL,
    );
    const narrowed = NARROWED.id;
    const full = FULL.id;
    github.state.refuseScoped = true;
    const parent = rows.get("conn-signin")!;

    await refreshOAuthAccessToken({
      conn: parent,
      auth: oauthAuthOf(parent),
      engine: refreshingEngine(),
      githubAppEngine: github.engine,
      templates,
      secretStore: store,
      children: repo,
    });

    expect((await svc.getConnection(narrowed))?.status).toBe("expired");
    expect((await svc.getConnection(full))?.status).toBe("active");
    const fullSecret = oauthAuthOf(rows.get(full)).accessTokenRef.path;
    expect(stored.get(fullSecret)!.access_token).toBe("ghu_user2");
    expect(oauthAuthOf(rows.get(narrowed)).refreshBackoff).toBeUndefined();
  });

  // TEST_SCENARIO: a refused scope is not retried, so it never pulls the sign-in's renewal forward: the sign-in renews by its own token and its other connections.
  it("does not move the sign-in's renewal up for a refused connection", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS });
    const { repo, rows, store, github } = serviceWith(NARROWED, FULL);
    github.state.refuseScoped = true;
    const parent = rows.get("conn-signin")!;

    const out = await refreshOAuthAccessToken({
      conn: parent,
      auth: oauthAuthOf(parent),
      engine: refreshingEngine(),
      githubAppEngine: github.engine,
      templates,
      secretStore: store,
      children: repo,
    });

    expect(out.expiresAt).toBe(NOW_SEC + 28_800);
  });

  // TEST_SCENARIO: GitHub failing to answer a connection's scoped-token request (a 5xx) is not a refusal: that connection is retried on a widening backoff, the sign-in's next renewal moves up to the retry, and once GitHub answers again the connection is renewed and its backoff cleared — minutes of failure, not the user token's eight hours.
  it("retries a connection GitHub failed to renew on a backoff", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS });
    const { svc, repo, rows, stored, store, github } = serviceWith(
      NARROWED,
      FULL,
    );
    const narrowed = NARROWED.id;
    const full = FULL.id;
    github.state.failScoped = true;
    const renew = async () => {
      const parent = rows.get("conn-signin")!;
      return refreshOAuthAccessToken({
        conn: parent,
        auth: oauthAuthOf(parent),
        engine: refreshingEngine(),
        githubAppEngine: github.engine,
        templates,
        secretStore: store,
        children: repo,
      });
    };

    const first = await renew();
    const failed = oauthAuthOf(rows.get(narrowed));
    expect(failed.refreshFailedAt).toBeUndefined();
    expect(failed.refreshBackoff).toEqual({
      failures: 1,
      nextAttempt: NOW_SEC + 60,
    });
    expect(first.expiresAt).toBe(NOW_SEC + 60 + 5 * 60);
    const fullSecret = oauthAuthOf(rows.get(full)).accessTokenRef.path;
    expect(stored.get(fullSecret)!.access_token).toBe("ghu_user2");

    const second = await renew();
    expect(oauthAuthOf(rows.get(narrowed)).refreshBackoff).toEqual({
      failures: 2,
      nextAttempt: NOW_SEC + 120,
    });
    expect(second.expiresAt).toBe(NOW_SEC + 120 + 5 * 60);

    github.state.failScoped = false;
    const third = await renew();
    const renewed = oauthAuthOf(rows.get(narrowed));
    expect(renewed.refreshBackoff).toBeUndefined();
    expect(renewed.refreshFailedAt).toBeUndefined();
    expect(renewed.expiresAt).toBe(NOW_SEC + 1800);
    expect(stored.get(renewed.accessTokenRef.path)!.access_token).toMatch(
      /^ghu_scoped_/,
    );
    expect(third.expiresAt).toBe(NOW_SEC + 1800);
    expect((await svc.getConnection(narrowed))?.status).toBe("active");
  });

  // TEST_SCENARIO: a connection on a backoff that GitHub then refuses is parked as expired, drops its backoff, and stops moving the sign-in's renewal up, so a permanent failure still stops the retries.
  it("parks a connection on a backoff once GitHub refuses it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS });
    const { svc, repo, rows, store, github } = serviceWith(NARROWED);
    const narrowed = NARROWED.id;
    const renew = async () => {
      const parent = rows.get("conn-signin")!;
      return refreshOAuthAccessToken({
        conn: parent,
        auth: oauthAuthOf(parent),
        engine: refreshingEngine(),
        githubAppEngine: github.engine,
        templates,
        secretStore: store,
        children: repo,
      });
    };

    github.state.failScoped = true;
    await renew();
    github.state.failScoped = false;
    github.state.refuseScoped = true;
    const out = await renew();

    const parked = oauthAuthOf(rows.get(narrowed));
    expect(parked.refreshFailedAt).toBe(NOW_SEC);
    expect(parked.refreshBackoff).toBeUndefined();
    expect(out.expiresAt).toBe(NOW_SEC + 28_800);
    expect((await svc.getConnection(narrowed))?.status).toBe("expired");
  });
});

describe("GitHub sign-in — a connection left from an earlier release", () => {
  // TEST_SCENARIO: what a connection can be narrowed to is read with the sign-in's user token, not with the connection's own narrowed token, which would hide everything outside its scope.
  it("reads what can be chosen with the sign-in's token", async () => {
    const { svc, github } = serviceWith(NARROWED);
    const id = NARROWED.id;

    const probe = await svc.probeGitHubUserTokenForConnection({
      connectionId: id,
    });

    expect(probe.installations.map((i) => i.accountLogin)).toEqual(["acme"]);
    expect(
      github.calls.filter((c) => c.url.includes("/user/installations?")).at(-1)
        ?.authorization,
    ).toBe("Bearer ghu_user");
  });

  it("keeps the credential on the sign-in", async () => {
    const { svc } = serviceWith(NARROWED);
    const id = NARROWED.id;
    await expect(
      svc.update(id, { value: "new-client-secret" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: /sign-in/ });
  });
});

describe("GitHub sign-in — where its app is installed", () => {
  // TEST_SCENARIO: the catalog lists the organizations under the sign-in's row, and a connection made from it shows the same list, so both read GitHub's installations with the sign-in's user token, never with a connection's narrowed one.
  it("lists the accounts with the sign-in's token, from the sign-in or a connection made from it", async () => {
    const { svc, github } = serviceWith(NARROWED);
    const id = NARROWED.id;
    const before = github.calls.length;

    for (const connectionId of ["conn-signin", id]) {
      const out = await svc.listGitHubAppInstallations({ connectionId });
      expect(out.accounts.map((a) => a.login)).toEqual(["acme"]);
    }
    expect(
      github.calls.slice(before).map((c) => [c.url, c.authorization]),
    ).toEqual([
      [
        "https://api.github.com/user/installations?per_page=100&page=1",
        "Bearer ghu_user",
      ],
      [
        "https://api.github.com/user/installations?per_page=100&page=1",
        "Bearer ghu_user",
      ],
    ]);
  });

  it("refuses a connection that is not a GitHub sign-in", async () => {
    const { svc } = makeService();
    await expect(
      svc.listGitHubAppInstallations({ connectionId: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("GitHub sign-in — removal", () => {
  // TEST_SCENARIO: removing the sign-in removes every connection made from it, with their Secrets, and redelivers to every agent that held one, so no agent keeps a token from a sign-in that is gone.
  it("removes every connection made from it and tells their agents", async () => {
    const { svc, rows, stored, deleted, fannedOut } = serviceWith(
      NARROWED,
      FULL,
    );
    const narrowed = NARROWED.id;
    const full = FULL.id;
    await svc.updateAgentConnections("agent-a", {
      grant: [narrowed],
      revoke: [],
    });
    await svc.updateAgentConnections("agent-b", { grant: [full], revoke: [] });
    const childSecrets = [narrowed, full].map(
      (id) => oauthAuthOf(rows.get(id)).accessTokenRef.path,
    );
    fannedOut.length = 0;

    await svc.deleteConnection("conn-signin");

    expect(rows.size).toBe(0);
    expect(deleted.sort()).toEqual([PARENT_SECRET, ...childSecrets].sort());
    expect(stored.size).toBe(0);
    expect(fannedOut.sort()).toEqual(["agent-a", "agent-b"]);
  });

  it("removes one connection and keeps the sign-in", async () => {
    const { svc, rows, stored, deleted } = serviceWith(FULL);
    const id = FULL.id;
    const own = oauthAuthOf(rows.get(id)).accessTokenRef.path;

    await svc.deleteConnection(id);

    expect([...rows.keys()]).toEqual(["conn-signin"]);
    expect(deleted).toEqual([own]);
    expect(stored.get(PARENT_SECRET)!.refresh_token).toBe("ghr_1");
  });

  // TEST_SCENARIO: a connection split from an older sign-in keeps the Secret it shares with the sign-in; removing it clears its own token there and leaves the sign-in's tokens, so the sign-in still renews.
  it("clears a shared Secret's own token when a split connection is removed", async () => {
    const parent = signIn();
    const split: Connection = {
      ...parent,
      id: "conn-split",
      isParent: undefined,
      parentId: parent.id,
      auth: {
        ...(parent.auth as OAuthAuth),
        refreshTokenRef: undefined,
        accessTokenRef: ref(PARENT_SECRET, "scoped_token"),
        fullAccess: true,
      },
    };
    delete split.isParent;
    const { svc, rows, stored, deleted } = makeService([parent, split]);
    stored.set(PARENT_SECRET, {
      access_token: "ghu_user",
      refresh_token: "ghr_1",
      scoped_token: "ghu_user",
      [API_SDS]: "Bearer ghu_user",
    });

    await svc.deleteConnection("conn-split");

    expect([...rows.keys()]).toEqual(["conn-signin"]);
    expect(deleted).toEqual([]);
    expect(stored.get(PARENT_SECRET)).toMatchObject({
      access_token: "ghu_user",
      refresh_token: "ghr_1",
      scoped_token: "",
    });
    expect(stored.get(PARENT_SECRET)![API_SDS]).toContain(
      CONNECTION_TOKEN_PLACEHOLDER,
    );
  });
});

describe("GitHub sign-in — signing in again", () => {
  function makeFlow(initial: Connection[]) {
    const { repo, rows } = makeRepo(initial);
    const secrets = makeSecretStore();
    const github = makeGitHub();
    const pending: PendingFlow<OAuthFlowPendingCtx> = {
      provider: {
        id: "connection:conn-signin:github",
        authorizationUrl: "https://github.com/login/oauth/authorize",
        tokenEndpoint: "https://github.com/login/oauth/access_token",
        clientId: "Iv1.client",
        clientSecret: "shh",
        scopes: [],
      },
      ctx: {
        connectionId: "conn-signin",
        ownerId: OWNER,
        host: undefined,
        accessTokenRef: ref(PARENT_SECRET, "access_token"),
        refreshTokenRef: ref(PARENT_SECRET, "refresh_token"),
      },
      codeVerifier: "v",
      redirectUri: "https://cb.example/oauth/callback",
      state: "s",
      createdAt: NOW_MS,
    };
    const engine = {
      peek: async () => pending,
      consume: async () => pending,
      park: async (_state: string, code: string) => {
        pending.code = code;
        return "ticket";
      },
      exchange: async () => ({
        accessToken: "ghu_fresh",
        refreshToken: "ghr_fresh",
        expiresAt: NOW_SEC + 28_800,
      }),
    } as unknown as OAuthEngine;
    const runtimeMutator = {
      bump: async () => 1,
      enqueueAfterCommit: async () => {},
    } as unknown as RuntimeMutator;
    const flow = createOAuthFlowService({
      engine,
      githubAppEngine: github.engine,
      repo,
      templates,
      secretStore: secrets.store,
      runtimeMutator,
      ownerId: OWNER,
      callbackUrl: "https://cb.example/oauth/callback",
      connectionLock: <T>(_key: string, fn: () => Promise<T>): Promise<T> =>
        fn(),
      mcpToolLister: fakeMcpToolLister(),
    });
    return { flow, rows, ...secrets };
  }

  // TEST_SCENARIO: the first sign-in is when the owner connects GitHub, so the sign-in raises the connect event the activity log, the usage metrics and the getting-started tasks count; signing in again raises none.
  it("raises the connect event at the first sign-in, and not when signing in again", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ login: "octocat", id: 1, name: null, email: null }),
    );
    const seen: DomainEvent[] = [];
    const sub = events$().subscribe((e) => {
      if (e.type === EventType.ConnectionCreated) seen.push(e);
    });
    try {
      const fresh = signIn();
      const auth = { ...(fresh.auth as OAuthAuth) };
      delete auth.connectedAt;
      delete auth.expiresAt;
      const first = makeFlow([{ ...fresh, auth }]).flow;
      const firstTicket = (await first.completeOAuth("s", "code")).ticket;
      await first.finishOAuth(firstTicket);
      const again = makeFlow([signIn()]).flow;
      const againTicket = (await again.completeOAuth("s", "code")).ticket;
      await again.finishOAuth(againTicket);
      expect(
        seen.map(
          (e) => e.type === EventType.ConnectionCreated && e.connectionKey,
        ),
      ).toEqual(["conn-signin"]);
    } finally {
      sub.unsubscribe();
    }
  });

  // TEST_SCENARIO: signing in again lands the new tokens on the sign-in alone, never as an injection of the sign-in, and gives each connection made from it a token from the new user token.
  it("stores the new tokens at rest and renews the connections made from it", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ login: "octocat", id: 1, name: null, email: null }),
    );
    const parent = signIn();
    const full: Connection = {
      ...parent,
      id: "conn-full",
      name: "github-full",
      parentId: parent.id,
      auth: {
        ...(parent.auth as OAuthAuth),
        refreshTokenRef: undefined,
        accessTokenRef: ref("secret-full", "access_token"),
        fullAccess: true,
      },
    };
    delete full.isParent;
    const { flow, rows, stored } = makeFlow([parent, full]);
    stored.set("secret-full", { access_token: "ghu_user" });

    const ticket = (await flow.completeOAuth("s", "code")).ticket;
    await flow.finishOAuth(ticket);

    expect(stored.get(PARENT_SECRET)).toEqual({
      access_token: "ghu_fresh",
      refresh_token: "ghr_fresh",
    });
    expect(stored.get("secret-full")!.access_token).toBe("ghu_fresh");
    expect(stored.get("secret-full")![API_SDS]).toContain("ghu_fresh");
    expect(oauthAuthOf(rows.get(parent.id)).expiresAt).toBe(NOW_SEC + 28_800);
    expect(oauthAuthOf(rows.get(full.id)).expiresAt).toBe(NOW_SEC + 28_800);
  });

  // TEST_SCENARIO: a sign-in split by the migration keeps its old scope only so an older api-server renewing it during the rollout still derives the narrowed token; the first sign-in through this release drops it, so the scope lives on the connection alone.
  it("drops a scope left on a split sign-in", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ login: "octocat", id: 1, name: null, email: null }),
    );
    const split = signIn();
    const { flow, rows } = makeFlow([
      {
        ...split,
        auth: {
          ...(split.auth as OAuthAuth),
          githubUserTokenScope: { targetId: 42 },
        },
      },
    ]);

    const ticket = (await flow.completeOAuth("s", "code")).ticket;
    await flow.finishOAuth(ticket);

    expect(
      oauthAuthOf(rows.get(split.id)).githubUserTokenScope,
    ).toBeUndefined();
  });

  it("refuses to sign in on a connection made from a sign-in", async () => {
    const parent = signIn();
    const child: Connection = {
      ...parent,
      id: "conn-child",
      parentId: parent.id,
    };
    delete child.isParent;
    const { flow } = makeFlow([parent, child]);
    await expect(flow.startOAuth("conn-child")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
