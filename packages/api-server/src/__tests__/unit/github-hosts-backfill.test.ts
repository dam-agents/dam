// TEST_OVERVIEW: gh's `--attach` uploads to `uploads.github.com`, so every github.com Connection injects its token there, as on `api.github.com`. A Connection made before that keeps the injections it was made with; the one-off backfill an operator runs after the upgrade adds the hosts its Template injects on now and it lacks, to its Secret and to its row, with no reconnect, and delivers to every Agent that holds it. The Secret's new field copies the one of an injection with the same header format, so it carries the same token. Writes go under the lock the Connection's token writers hold, the mint lock for a GitHub App installation's Connection and the refresh lock for any other, and, for a Connection made from a sign-in or an installation, under its parent's lock of the same kind first. A parent's own Secret is never written: it gets the hosts in its row, and the Secret of each token of its grants gets them too, with the Agents holding the parent delivered to. A Connection of another family is not touched, a dry run writes nothing, and a rerun finds nothing to do.
import { describe, expect, it } from "vitest";
import type { Connection, SecretRef } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  connectionSecretAnnotations,
  sdsFileKeyForHost,
} from "../../modules/connections/domain/connection-sds.js";
import type { XactLock } from "../../core/xact-lock.js";
import {
  backfillGitHubHosts,
  type GitHubHostsBackfillDeps,
} from "../../github-hosts-backfill.js";
import {
  memorySecretStore,
  newConnectionsStore,
  serviceHarness,
  type ConnectionsStore,
} from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(
  buildCatalog(
    {
      github: { clientId: "Iv1.client", clientSecret: "shh" },
      slack: { clientId: "slack-client", clientSecret: "shh" },
    },
    { githubPersonalAccessTokens: true },
  ),
);

const HOSTS_ANNOTATION = "agent-platform.ai/injection-hosts";
const UPLOADS = "uploads.github.com";
const UPLOADS_SDS = sdsFileKeyForHost(UPLOADS);
const API_SDS = sdsFileKeyForHost("api.github.com");
const GIT_SDS = sdsFileKeyForHost("github.com");

const ref = (path: string, field: string): SecretRef => ({
  storeId: "test",
  path,
  field,
});

function annotatedHosts(store: ConnectionsStore, path: string): string[] {
  const raw = store.secrets.get(path)!.annotations[HOSTS_ANNOTATION]!;
  return (JSON.parse(raw) as { host: string }[]).map((e) => e.host);
}

function injectedHosts(conn: Connection): string[] {
  return conn.contributions.flatMap((c) =>
    c.kind === "egress-inject" ? [c.host] : [],
  );
}

function withoutUploads(
  contributions: Connection["contributions"],
): Connection["contributions"] {
  return contributions.filter(
    (c) => !(c.kind === "egress-inject" && c.host === UPLOADS),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: turns a Connection into one made before its Template injected on `uploads.github.com`: the row, the Secret's fields and its annotations all lack the host. */
function madeBeforeUploads(
  store: ConnectionsStore,
  id: string,
  path: string,
): void {
  const row = store.rows.get(id)!;
  const contributions = withoutUploads(row.contributions);
  store.rows.set(id, { ...row, contributions });
  const secret = store.secrets.get(path)!;
  const { [UPLOADS_SDS]: _dropped, ...fields } = secret.fields;
  store.secrets.set(path, {
    ...secret,
    fields,
    annotations: connectionSecretAnnotations(contributions, []),
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the backfill's dependencies over one in-memory store: the rows, the Secrets, the grants of each Agent, a lock that records which keys are held when each is taken, and a fan-out that records which Agent it delivered to with which Connections. */
function backfillWorld(
  store: ConnectionsStore,
  grants: Record<string, string[]> = {},
) {
  const held: string[] = [];
  const entered: string[][] = [];
  const lock: XactLock = async <T>(key: string, fn: () => Promise<T>) => {
    held.push(key);
    entered.push([...held]);
    try {
      return await fn();
    } finally {
      held.pop();
    }
  };
  const delivered: { agentId: string; connections: string[] }[] = [];
  const rows = () => [...store.rows.values()];
  const deps = (dryRun = false): GitHubHostsBackfillDeps => ({
    templates,
    repo: {
      listOwnersOfTemplate: async (templateId) => [
        ...new Set(
          rows()
            .filter((c) => c.templateId === templateId)
            .map((c) => c.ownerId),
        ),
      ],
      listByOwner: async (owner) => rows().filter((c) => c.ownerId === owner),
      getById: async (id) => store.rows.get(id) ?? null,
      updateContributions: async (id, contributions) =>
        void store.rows.set(id, { ...store.rows.get(id)!, contributions }),
      listAgentsForConnection: async (id) =>
        Object.entries(grants)
          .filter(([, ids]) => ids.includes(id))
          .map(([agentId]) => agentId),
      listConnectionsForAgent: async (agentId) =>
        (grants[agentId] ?? []).map((id) => store.rows.get(id)!),
    },
    secretStore: memorySecretStore(store.secrets),
    connectionLock: lock,
    fanOut: {
      project: async () => {},
      publish: async () => {},
      relist: async () => {},
      apply: async (input) =>
        void delivered.push({
          agentId: input.agentId,
          connections: input.grantedConnections.map((c) => c.id),
        }),
    },
    dryRun,
  });
  return { deps, entered, delivered };
}

async function oldPat(store: ConnectionsStore) {
  const h = serviceHarness({ templates, brandName: "Platform", store });
  const id = await h.svc.createFromTemplate({
    templateId: "github-pat",
    name: "github-pat",
    authKind: "header",
    value: "ghp_real",
  });
  const conn = store.rows.get(id)!;
  if (conn.auth.kind !== "header") throw new Error("not a header auth");
  const path = conn.auth.valueRef.path;
  madeBeforeUploads(store, id, path);
  return { id, path };
}

function signInWithChild(store: ConnectionsStore): void {
  const base = withoutUploads(templates.get("github")!.contributions);
  const oauth = (path: string) => ({
    kind: "oauth" as const,
    clientId: "Iv1.client",
    refreshTokenRef: ref(path, "refresh_token"),
    accessTokenRef: ref(path, "access_token"),
    scopes: [],
    tokenUrl: "https://github.com/login/oauth/access_token",
    authorizationUrl: "https://github.com/login/oauth/authorize",
  });
  store.rows.set("conn-signin", {
    id: "conn-signin",
    ownerId: "owner",
    templateId: "github",
    name: "github",
    inputs: {},
    isParent: true,
    auth: oauth("secret-signin"),
    contributions: base,
  });
  store.rows.set("conn-child", {
    id: "conn-child",
    ownerId: "owner",
    templateId: "github",
    name: "github-docs",
    inputs: {},
    parentId: "conn-signin",
    auth: oauth("secret-child"),
    contributions: base,
  });
  store.secrets.set("secret-signin", {
    fields: { access_token: "ghu_user", refresh_token: "ghr_refresh" },
    annotations: {},
    purpose: "connection:github",
  });
  store.secrets.set("secret-child", {
    fields: {
      access_token: "ghu_scoped",
      [API_SDS]: "api-field-of-ghu_scoped",
      [GIT_SDS]: "git-field-of-ghu_scoped",
    },
    annotations: connectionSecretAnnotations(base, []),
    purpose: "connection:github",
  });
}

function installationWithChild(store: ConnectionsStore): void {
  const base = withoutUploads(templates.get("github-app")!.contributions);
  const app = (path: string) => ({
    kind: "github-app" as const,
    appId: "123456",
    installationId: "987654",
    privateKeyRef: ref("secret-installation", "private_key"),
    accessTokenRef: ref(path, "access_token"),
    apiBaseUrl: "https://api.github.com",
    host: "github.com",
  });
  store.rows.set("conn-installation", {
    id: "conn-installation",
    ownerId: "owner",
    templateId: "github-app",
    name: "github-app",
    inputs: {},
    isParent: true,
    auth: app("secret-installation"),
    contributions: base,
  });
  store.rows.set("conn-app-child", {
    id: "conn-app-child",
    ownerId: "owner",
    templateId: "github-app",
    name: "github-app-docs",
    inputs: {},
    parentId: "conn-installation",
    auth: app("secret-app-child"),
    contributions: base,
  });
  store.secrets.set("secret-installation", {
    fields: { private_key: "pem" },
    annotations: {},
    purpose: "connection:github-app",
  });
  store.secrets.set("secret-app-child", {
    fields: {
      access_token: "ghs_minted",
      [API_SDS]: "api-field-of-ghs_minted",
      [GIT_SDS]: "git-field-of-ghs_minted",
    },
    annotations: connectionSecretAnnotations(base, []),
    purpose: "connection:github-app",
  });
}

describe("the GitHub hosts backfill", () => {
  // TEST_SCENARIO: a token Connection made before `uploads.github.com` was injected. The backfill gives its Secret the host's field with the same Bearer value `api.github.com` gets, not the Basic one of `github.com`, names the host in the gateway's annotation, keeps every other field, adds the injection to the row, and delivers to the Agent holding it with every Connection the Agent holds.
  it("adds uploads.github.com to a token Connection and its Secret", async () => {
    const store = newConnectionsStore();
    const { id, path } = await oldPat(store);
    const before = store.secrets.get(path)!.fields;
    const w = backfillWorld(store, { "agent-1": [id] });

    const done = await backfillGitHubHosts(w.deps());

    expect(done).toEqual([
      {
        id,
        owner: "owner",
        templateId: "github-pat",
        hosts: [UPLOADS],
        secret: true,
        agents: ["agent-1"],
      },
    ]);
    expect(injectedHosts(store.rows.get(id)!)).toEqual([
      "api.github.com",
      "github.com",
      "raw.githubusercontent.com",
      UPLOADS,
    ]);
    const after = store.secrets.get(path)!.fields;
    expect(after).toEqual({ ...before, [UPLOADS_SDS]: before[API_SDS] });
    expect(after[UPLOADS_SDS]).not.toBe(before[GIT_SDS]);
    expect(annotatedHosts(store, path)).toContain(UPLOADS);
    expect(w.delivered).toEqual([{ agentId: "agent-1", connections: [id] }]);
  });

  // TEST_SCENARIO: the operator looks before writing. A dry run reports the Connection and the host it would add, and leaves the row, the Secret and every Agent as they are.
  it("writes nothing in a dry run", async () => {
    const store = newConnectionsStore();
    const { id, path } = await oldPat(store);
    const row = store.rows.get(id);
    const secret = store.secrets.get(path);
    const w = backfillWorld(store, { "agent-1": [id] });

    const done = await backfillGitHubHosts(w.deps(true));

    expect(done.map((c) => [c.id, c.hosts, c.secret])).toEqual([
      [id, [UPLOADS], true],
    ]);
    expect(store.rows.get(id)).toBe(row);
    expect(store.secrets.get(path)).toBe(secret);
    expect(w.delivered).toEqual([]);
  });

  // TEST_SCENARIO: the operator runs it again, or on an install made after this release. A Connection that has every host is neither written nor delivered again.
  it("finds nothing to do on a rerun", async () => {
    const store = newConnectionsStore();
    const { id, path } = await oldPat(store);
    const w = backfillWorld(store, { "agent-1": [id] });
    await backfillGitHubHosts(w.deps());
    const row = store.rows.get(id);
    const secret = store.secrets.get(path);
    w.delivered.length = 0;

    expect(await backfillGitHubHosts(w.deps())).toEqual([]);
    expect(store.rows.get(id)).toBe(row);
    expect(store.secrets.get(path)).toBe(secret);
    expect(w.delivered).toEqual([]);
  });

  // TEST_SCENARIO: a sign-in and a Connection made from it. The Connection gets the host in its row and Secret while the sign-in's refresh lock and then its own are held, since the sign-in's renewal writes its token; the sign-in gets the host in its row, for the Connections made from it later, its Secret, which holds the user token, is not written, and no Agent is delivered for it.
  it("adds the host to a sign-in's Connection under both refresh locks", async () => {
    const store = newConnectionsStore();
    signInWithChild(store);
    const parentSecret = store.secrets.get("secret-signin");
    const w = backfillWorld(store, { "agent-1": ["conn-child"] });

    await backfillGitHubHosts(w.deps());

    expect(injectedHosts(store.rows.get("conn-signin")!)).toContain(UPLOADS);
    expect(store.secrets.get("secret-signin")).toBe(parentSecret);
    expect(injectedHosts(store.rows.get("conn-child")!)).toContain(UPLOADS);
    expect(store.secrets.get("secret-child")!.fields[UPLOADS_SDS]).toBe(
      "api-field-of-ghu_scoped",
    );
    expect(annotatedHosts(store, "secret-child")).toContain(UPLOADS);
    expect(w.entered).toContainEqual([
      "connection:refresh:conn-signin",
      "connection:refresh:conn-child",
    ]);
    expect(w.delivered).toEqual([
      { agentId: "agent-1", connections: ["conn-child"] },
    ]);
  });

  // TEST_SCENARIO: an installation and a Connection made from it. Its token is minted under the GitHub App mint lock, not the refresh lock, so the Connection gets the host while the installation's mint lock and then its own are held; a refresh lock would let a mint running at the same time write its token over the new Secret, or the backfill write an older token back.
  it("adds the host to an installation's Connection under both mint locks", async () => {
    const store = newConnectionsStore();
    installationWithChild(store);
    const parentSecret = store.secrets.get("secret-installation");
    const w = backfillWorld(store, { "agent-1": ["conn-app-child"] });

    await backfillGitHubHosts(w.deps());

    expect(injectedHosts(store.rows.get("conn-installation")!)).toContain(
      UPLOADS,
    );
    expect(store.secrets.get("secret-installation")).toBe(parentSecret);
    expect(store.secrets.get("secret-app-child")!.fields[UPLOADS_SDS]).toBe(
      "api-field-of-ghs_minted",
    );
    expect(w.entered).toContainEqual([
      "github-app-mint:conn-installation",
      "github-app-mint:conn-app-child",
    ]);
    expect(w.entered.flat()).not.toContain("connection:refresh:conn-app-child");
    expect(w.delivered).toEqual([
      { agentId: "agent-1", connections: ["conn-app-child"] },
    ]);
  });

  // TEST_SCENARIO: a sign-in that an Agent holds itself, through a grant whose token lives in a Secret of the sign-in's own, the one that Agent's gateway mounts. The backfill gives that Secret the host's field, copied from the same Bearer field, and the annotation, keeps its derived-key labels so the gateway still finds it for the grant, leaves the sign-in's own Secret as it is, and delivers to the Agent holding the sign-in.
  it("adds the host to the token of a sign-in's grant and delivers to its agent", async () => {
    const store = newConnectionsStore();
    signInWithChild(store);
    const signIn = store.rows.get("conn-signin")!;
    if (signIn.auth.kind !== "oauth") throw new Error("not a sign-in");
    store.rows.set("conn-signin", {
      ...signIn,
      auth: {
        ...signIn.auth,
        derived: [
          {
            key: "github-full",
            valueRef: ref("secret-grant", "value"),
            inputs: { scope: "full" },
          },
        ],
      },
    });
    store.secrets.set("secret-grant", {
      fields: {
        value: "ghu_user",
        [API_SDS]: "api-field-of-ghu_user",
        [GIT_SDS]: "git-field-of-ghu_user",
      },
      annotations: connectionSecretAnnotations(signIn.contributions, []),
      labels: {
        "agent-platform.ai/secret-type": "connection-derived",
        "agent-platform.ai/connection": "conn-signin",
        "agent-platform.ai/derived-key": "github-full",
      },
      purpose: "connection:github",
    });
    const parentSecret = store.secrets.get("secret-signin");
    const w = backfillWorld(store, { "agent-2": ["conn-signin"] });

    const done = await backfillGitHubHosts(w.deps());

    const grant = store.secrets.get("secret-grant")!;
    expect(grant.fields[UPLOADS_SDS]).toBe("api-field-of-ghu_user");
    expect(annotatedHosts(store, "secret-grant")).toContain(UPLOADS);
    expect(grant.labels).toMatchObject({
      "agent-platform.ai/secret-type": "connection-derived",
      "agent-platform.ai/connection": "conn-signin",
      "agent-platform.ai/derived-key": "github-full",
    });
    expect(store.secrets.get("secret-signin")).toBe(parentSecret);
    expect(done.find((c) => c.id === "conn-signin")).toMatchObject({
      secret: true,
      agents: ["agent-2"],
    });
    expect(w.delivered).toContainEqual({
      agentId: "agent-2",
      connections: ["conn-signin"],
    });
  });

  // TEST_SCENARIO: only github.com Connections are backfilled. A Slack Connection's injections differ from any GitHub Template's and stay as they are.
  it("does not touch a Connection of another family", async () => {
    const store = newConnectionsStore();
    const h = serviceHarness({ templates, brandName: "Platform", store });
    const id = await h.svc.createFromTemplate({
      templateId: "slack",
      authKind: "oauth",
      name: "my-slack",
    });
    const row = store.rows.get(id);
    const w = backfillWorld(store, { "agent-1": [id] });

    expect(await backfillGitHubHosts(w.deps())).toEqual([]);
    expect(store.rows.get(id)).toBe(row);
    expect(w.delivered).toEqual([]);
  });
});
