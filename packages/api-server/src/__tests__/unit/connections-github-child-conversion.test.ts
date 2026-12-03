// TEST_OVERVIEW: the conversion of the connections made from a GitHub account, carried out on a store: each Agent that held one ends with a grant of the account itself, with that connection's exact scope and the very token that connection held, and the connections are gone with their Secrets. The account's own Secret, which holds the refresh token or the App's key, is never copied or handed out. An Agent never ends with more than it had, a connection whose reach cannot be read is left alone, and a second run changes nothing.
import type { Connection } from "api-server-api";
import { describe, expect, it } from "vitest";

import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  newConnectionsStore,
  serviceHarness,
} from "../helpers/connections-service.js";

const CONTRIBUTIONS = buildCatalog().find(
  (t) => t.id === "github",
)!.contributions;
const ref = (path: string, field: string) => ({ storeId: "test", path, field });

const signIn = (): Connection =>
  ({
    id: "conn-signin",
    ownerId: "owner",
    templateId: "github",
    name: "github",
    inputs: {},
    isParent: true,
    contributions: CONTRIBUTIONS,
    auth: {
      kind: "oauth",
      clientId: "Iv1.client",
      refreshTokenRef: ref("secret-signin", "refresh_token"),
      accessTokenRef: ref("secret-signin", "access_token"),
      scopes: [],
      tokenUrl: "https://github.com/login/oauth/access_token",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      expiresAt: 2_000_000_000,
    },
  }) as unknown as Connection;

const child = (
  id: string,
  reach: Record<string, unknown>,
  expiresAt = 1_900_000_000,
): Connection =>
  ({
    id,
    ownerId: "owner",
    templateId: "github",
    name: id,
    inputs: {},
    parentId: "conn-signin",
    contributions: CONTRIBUTIONS,
    auth: {
      kind: "oauth",
      clientId: "Iv1.client",
      accessTokenRef: ref(`secret-${id}`, "access_token"),
      scopes: [],
      tokenUrl: "https://github.com/login/oauth/access_token",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      expiresAt,
      ...reach,
    },
  }) as unknown as Connection;

const DOCS_SCOPE = {
  targetId: 42,
  targetLogin: "acme",
  repositoryIds: [7],
  repositoryNames: ["docs"],
  permissions: { contents: "read" },
};
const WEB_SCOPE = {
  targetId: 42,
  repositoryIds: [8],
  permissions: { contents: "write" },
};

function setup(children: Connection[], grants: [string, string][]) {
  const store = newConnectionsStore();
  store.rows.set("conn-signin", signIn());
  store.secrets.set("secret-signin", {
    fields: { access_token: "ghu_user", refresh_token: "ghr_refresh" },
    annotations: {},
    labels: {},
    purpose: "connection:github",
  });
  for (const c of children) {
    store.rows.set(c.id, c);
    store.secrets.set(`secret-${c.id}`, {
      fields: { access_token: `token-of-${c.id}` },
      annotations: {},
      labels: {},
      purpose: "connection:github",
    });
  }
  for (const [connectionId, agentId] of grants)
    store.grants.add(`${connectionId}|${agentId}`);
  const { svc } = serviceHarness({
    templates: createConnectionTemplateRegistry(buildCatalog()),
    brandName: "Test",
    store,
  });
  const derived = () => {
    const auth = store.rows.get("conn-signin")!.auth;
    return auth.kind === "oauth" ? (auth.derived ?? []) : [];
  };
  const tokenOf = (agentId: string) => {
    const key = store.grantScopes.get(`conn-signin|${agentId}`)?.derivedKey;
    const entry = derived().find((d) => d.key === key);
    return entry && store.secrets.get(entry.valueRef.path)?.fields.value;
  };
  return { svc, store, derived, tokenOf };
}

describe("converting a GitHub account's connections on a store", () => {
  // TEST_SCENARIO: one Agent holds a narrowed connection, another a full-access one, and a third connection is held by nobody. Each Agent ends with a grant of the account with its connection's exact scope and that connection's own token; the unheld connection leaves no grant and no token; every connection and its Secret are gone, and the account's own Secret is as it was.
  it("gives each agent its connection's scope and token, and removes the connections", async () => {
    const { svc, store, derived, tokenOf } = setup(
      [
        child("docs-read", { githubUserTokenScope: DOCS_SCOPE }),
        child("everything", { fullAccess: true }),
        child("web-write", { githubUserTokenScope: WEB_SCOPE }),
      ],
      [
        ["docs-read", "coder"],
        ["everything", "admin"],
      ],
    );
    const result = await svc.convertChildConnections();

    expect(result).toEqual({
      grants: 2,
      removed: 3,
      dropped: 0,
      unconvertible: 0,
    });
    expect(store.grantScopes.get("conn-signin|coder")?.scope).toEqual({
      kind: "github-sign-in",
      scope: DOCS_SCOPE,
    });
    expect(store.grantScopes.get("conn-signin|admin")?.scope).toBeNull();
    expect(tokenOf("coder")).toBe("token-of-docs-read");
    expect(tokenOf("admin")).toBe("token-of-everything");
    expect(derived()).toHaveLength(2);

    for (const id of ["docs-read", "everything", "web-write"]) {
      expect(store.rows.has(id)).toBe(false);
      expect(store.secrets.has(`secret-${id}`)).toBe(false);
    }
    expect([...store.grants].sort()).toEqual([
      "conn-signin|admin",
      "conn-signin|coder",
    ]);
    expect(store.secrets.get("secret-signin")!.fields).toEqual({
      access_token: "ghu_user",
      refresh_token: "ghr_refresh",
    });
    for (const entry of derived())
      expect(
        JSON.stringify(store.secrets.get(entry.valueRef.path)!.fields),
      ).not.toContain("ghr_refresh");
  });

  // TEST_SCENARIO: an Agent holds two connections of the account, read on one repository and write on another. It ends with one grant whose scope and token are those of one of the two, never a scope that covers both.
  it("leaves an agent that held two connections with exactly one of them", async () => {
    const { svc, store, tokenOf } = setup(
      [
        child("docs-read", { githubUserTokenScope: DOCS_SCOPE }),
        child("web-write", { githubUserTokenScope: WEB_SCOPE }),
      ],
      [
        ["docs-read", "coder"],
        ["web-write", "coder"],
      ],
    );
    const result = await svc.convertChildConnections();

    expect(result).toMatchObject({ grants: 1, dropped: 1 });
    const scope = store.grantScopes.get("conn-signin|coder")!.scope;
    expect([
      { kind: "github-sign-in", scope: DOCS_SCOPE },
      { kind: "github-sign-in", scope: WEB_SCOPE },
    ]).toContainEqual(scope);
    expect(["token-of-docs-read", "token-of-web-write"]).toContain(
      tokenOf("coder"),
    );
    expect([...store.grants]).toEqual(["conn-signin|coder"]);
  });

  // TEST_SCENARIO: a connection that names neither a scope nor full access is left as it is, with its grant and its Secret, and its Agent gets no grant of the account from it.
  it("leaves a connection with no stated reach, and gives nothing for it", async () => {
    const { svc, store, derived } = setup(
      [child("unknown", {})],
      [["unknown", "coder"]],
    );
    const result = await svc.convertChildConnections();

    expect(result).toEqual({
      grants: 0,
      removed: 0,
      dropped: 0,
      unconvertible: 1,
    });
    expect(store.rows.has("unknown")).toBe(true);
    expect([...store.grants]).toEqual(["unknown|coder"]);
    expect(derived()).toEqual([]);
  });

  // TEST_SCENARIO: the conversion runs again after it finished, as it does on a schedule. Nothing changes: no grant, no token and no Secret is added or removed.
  it("changes nothing when it runs again", async () => {
    const { svc, store, derived } = setup(
      [child("docs-read", { githubUserTokenScope: DOCS_SCOPE })],
      [["docs-read", "coder"]],
    );
    await svc.convertChildConnections();
    const before = {
      grants: [...store.grants],
      derived: derived(),
      secrets: [...store.secrets.keys()],
    };
    expect(await svc.convertChildConnections()).toEqual({
      grants: 0,
      removed: 0,
      dropped: 0,
      unconvertible: 0,
    });
    expect({
      grants: [...store.grants],
      derived: derived(),
      secrets: [...store.secrets.keys()],
    }).toEqual(before);
  });

  // TEST_SCENARIO: the account's renewal must cover the copied tokens, so the account is due no later than the earliest connection it took a token from.
  it("makes the account due when its earliest copied token is", async () => {
    const { svc, store } = setup(
      [child("docs-read", { githubUserTokenScope: DOCS_SCOPE }, 1_800_000_500)],
      [["docs-read", "coder"]],
    );
    await svc.convertChildConnections();
    const auth = store.rows.get("conn-signin")!.auth;
    expect(auth.kind === "oauth" && auth.expiresAt).toBe(1_800_000_500);
  });

  // TEST_SCENARIO: a connection that an earlier release split off its account keeps its token in a field of the account's own Secret. The conversion copies that token into a Secret of its own for the grant, removes the connection, and leaves the account's Secret in place with the sign-in's user token and refresh token untouched.
  it("keeps the account's Secret when the connection shared it", async () => {
    const shared = child("split", { githubUserTokenScope: DOCS_SCOPE });
    (shared.auth as { accessTokenRef: unknown }).accessTokenRef = ref(
      "secret-signin",
      "scoped_token",
    );
    const { svc, store, tokenOf } = setup([], []);
    store.rows.set(shared.id, shared);
    store.secrets.get("secret-signin")!.fields.scoped_token = "ghu_narrowed";
    store.grants.add("split|coder");

    await svc.convertChildConnections();

    expect(tokenOf("coder")).toBe("ghu_narrowed");
    expect(store.rows.has("split")).toBe(false);
    const fields = store.secrets.get("secret-signin")!.fields;
    expect(fields.access_token).toBe("ghu_user");
    expect(fields.refresh_token).toBe("ghr_refresh");
    expect(fields.scoped_token).toBe("");
    expect(store.grantScopes.get("conn-signin|coder")?.scope).toEqual({
      kind: "github-sign-in",
      scope: DOCS_SCOPE,
    });
  });
});
