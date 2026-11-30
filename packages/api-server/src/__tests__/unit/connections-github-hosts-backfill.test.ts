// TEST_OVERVIEW: gh's `--attach` uploads to `uploads.github.com`, so every github.com Connection injects its token there, as on `api.github.com`. A Connection made before that keeps the injections it was made with; the boot sweep adds the hosts its Template injects on now and it lacks, to its row and to its Secret, with no reconnect, and delivers to every Agent that holds it. The Secret's new field copies the one of an injection with the same header format, so it carries the same token. Writes go under the lock the Connection's token writers hold, the mint lock for a GitHub App installation's Connection and the refresh lock for any other, and, for a Connection made from a sign-in or an installation, under its parent's lock of the same kind first. A parent gets the hosts in its row alone, and a Connection of another family is not touched.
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
  newConnectionsStore,
  serviceHarness,
  type ConnectionsStore,
} from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(
  buildCatalog({
    github: { clientId: "Iv1.client", clientSecret: "shh" },
    slack: { clientId: "slack-client", clientSecret: "shh" },
  }),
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

/* UNIT_BOUNDARY_DESCRIPTION: turns a Connection into one made before its Template injected on `uploads.github.com`: the row, the Secret's fields and its annotations all lack the host. */
function madeBeforeUploads(
  store: ConnectionsStore,
  id: string,
  path: string,
): void {
  const row = store.rows.get(id)!;
  const contributions = row.contributions.filter(
    (c) => !(c.kind === "egress-inject" && c.host === UPLOADS),
  );
  store.rows.set(id, { ...row, contributions });
  const secret = store.secrets.get(path);
  if (!secret) return;
  const { [UPLOADS_SDS]: _dropped, ...fields } = secret.fields;
  store.secrets.set(path, {
    ...secret,
    fields,
    annotations: connectionSecretAnnotations(contributions, []),
  });
}

function recordingLock(): { lock: XactLock; entered: string[][] } {
  const held: string[] = [];
  const entered: string[][] = [];
  const lock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    held.push(key);
    entered.push([...held]);
    try {
      return await fn();
    } finally {
      held.pop();
    }
  };
  return { lock, entered };
}

async function connectPat(h: ReturnType<typeof serviceHarness>) {
  const id = await h.svc.createFromTemplate({
    templateId: "github-pat",
    name: "github-pat",
    authKind: "header",
    value: "ghp_real",
  });
  const conn = h.rows.get(id)!;
  if (conn.auth.kind !== "header") throw new Error("not a header auth");
  return { id, path: conn.auth.valueRef.path };
}

function signInWithChild(store: ConnectionsStore): void {
  const base = templates
    .get("github")!
    .contributions.filter(
      (c) => !(c.kind === "egress-inject" && c.host === UPLOADS),
    );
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
  const base = templates
    .get("github-app")!
    .contributions.filter(
      (c) => !(c.kind === "egress-inject" && c.host === UPLOADS),
    );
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

describe("GitHub hosts a Connection lacks", () => {
  // TEST_SCENARIO: a token Connection made before `uploads.github.com` was injected. The sweep adds the injection to its row, gives its Secret the host's field with the same Bearer value `api.github.com` gets, not the Basic one of `github.com`, names the host in the gateway's annotation, keeps every other field, and delivers to the Agents holding it.
  it("adds uploads.github.com to a token Connection and its Secret", async () => {
    const h = serviceHarness({ templates, brandName: "Platform" });
    const { id, path } = await connectPat(h);
    madeBeforeUploads(h.store, id, path);
    const before = h.secrets.get(path)!.fields;
    h.fannedOut.length = 0;

    await h.svc.addMissingGitHubHosts();

    expect(injectedHosts(h.rows.get(id)!)).toEqual([
      "api.github.com",
      "github.com",
      "raw.githubusercontent.com",
      UPLOADS,
    ]);
    const after = h.secrets.get(path)!.fields;
    expect(after).toEqual({ ...before, [UPLOADS_SDS]: before[API_SDS] });
    expect(after[UPLOADS_SDS]).not.toBe(before[GIT_SDS]);
    expect(annotatedHosts(h.store, path)).toContain(UPLOADS);
    expect(h.fannedOut).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: every api-server runs the sweep at each boot. A Connection that already has every host is neither written nor delivered again.
  it("leaves a Connection that has every host alone", async () => {
    const h = serviceHarness({ templates, brandName: "Platform" });
    const { id, path } = await connectPat(h);
    expect(injectedHosts(h.rows.get(id)!)).toContain(UPLOADS);
    const row = h.rows.get(id);
    const secret = h.secrets.get(path);
    h.fannedOut.length = 0;

    await h.svc.addMissingGitHubHosts();

    expect(h.rows.get(id)).toBe(row);
    expect(h.secrets.get(path)).toBe(secret);
    expect(h.fannedOut).toEqual([]);
  });

  // TEST_SCENARIO: a sign-in and a Connection made from it. The Connection gets the host in its row and Secret while the sign-in's lock and then its own are held, since the sign-in's renewal writes its token; the sign-in gets the host in its row, for the Connections made from it later, and its Secret, which holds the user token, is not written.
  it("adds the host to a sign-in's Connection under both locks", async () => {
    const store = newConnectionsStore();
    signInWithChild(store);
    const parentSecret = store.secrets.get("secret-signin");
    const { lock, entered } = recordingLock();
    const h = serviceHarness({ templates, brandName: "Platform", store, lock });

    await h.svc.addMissingGitHubHosts();

    expect(injectedHosts(h.rows.get("conn-signin")!)).toContain(UPLOADS);
    expect(h.secrets.get("secret-signin")).toBe(parentSecret);
    expect(injectedHosts(h.rows.get("conn-child")!)).toContain(UPLOADS);
    expect(h.secrets.get("secret-child")!.fields[UPLOADS_SDS]).toBe(
      "api-field-of-ghu_scoped",
    );
    expect(annotatedHosts(store, "secret-child")).toContain(UPLOADS);
    expect(entered).toContainEqual([
      "connection:refresh:conn-signin",
      "connection:refresh:conn-child",
    ]);
    expect(h.fannedOut).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: an installation and a Connection made from it. Its token is minted under the GitHub App mint lock, not the refresh lock, so the Connection gets the host while the installation's mint lock and then its own are held; a refresh lock would let a mint running at the same time write its token over the new Secret, or the sweep write an older token back.
  it("adds the host to an installation's Connection under both mint locks", async () => {
    const store = newConnectionsStore();
    installationWithChild(store);
    const parentSecret = store.secrets.get("secret-installation");
    const { lock, entered } = recordingLock();
    const h = serviceHarness({ templates, brandName: "Platform", store, lock });

    await h.svc.addMissingGitHubHosts();

    expect(injectedHosts(h.rows.get("conn-installation")!)).toContain(UPLOADS);
    expect(h.secrets.get("secret-installation")).toBe(parentSecret);
    expect(h.secrets.get("secret-app-child")!.fields[UPLOADS_SDS]).toBe(
      "api-field-of-ghs_minted",
    );
    expect(entered).toContainEqual([
      "github-app-mint:conn-installation",
      "github-app-mint:conn-app-child",
    ]);
    expect(entered.flat()).not.toContain("connection:refresh:conn-app-child");
    expect(h.fannedOut).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: only github.com Connections are swept. A Slack Connection's injections differ from any GitHub Template's and stay as they are.
  it("does not touch a Connection of another family", async () => {
    const h = serviceHarness({ templates, brandName: "Platform" });
    const id = await h.svc.createFromTemplate({
      templateId: "slack",
      authKind: "oauth",
      name: "my-slack",
    });
    const row = h.rows.get(id);
    h.fannedOut.length = 0;

    await h.svc.addMissingGitHubHosts();

    expect(h.rows.get(id)).toBe(row);
    expect(h.fannedOut).toEqual([]);
  });
});
