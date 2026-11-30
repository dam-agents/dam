// TEST_OVERVIEW: a Connection keeps the injections it was made with, in its row and its Secret, so at every start the api-server brings it to the hosts its Template injects on today. A host the Template added is added, a host it dropped is taken out, a host the Connection has from its own settings stays. The Secret is written again whole from the credential it holds, with the builder a token renewal uses, never from the SDS files it had; the write holds the lock its token writers hold, its parent's first; every Agent holding it is delivered again; and a Connection with nothing to change is not written. The boot sync records what each Template injected on, so a later start knows which hosts it dropped, does its work under one lock, and writes no record that did not change.
import { describe, expect, it } from "vitest";
import type { Connection, SecretRef } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import {
  createConnectionTemplateRegistry,
  type ConnectionTemplate,
} from "../../modules/connections/domain/connection-template.js";
import {
  buildConnectionSdsFields,
  connectionSecretAnnotations,
  sdsFileKeyForHost,
} from "../../modules/connections/domain/connection-sds.js";
import {
  nextTemplateHostsRecord,
  syncedInjections,
  templateInjectionHosts,
  type TemplateHostsRecord,
} from "../../modules/connections/domain/template-hosts.js";
import {
  syncTemplateHosts,
  TEMPLATE_HOSTS_SYNC_LOCK_KEY,
} from "../../modules/connections/sagas/template-hosts.js";
import { gitHubAppMintLockKey } from "../../modules/connections/services/github-app.js";
import { connectionRefreshLockKey } from "../../modules/connections/services/oauth-refresh.js";
import type { XactLock } from "../../core/xact-lock.js";
import {
  newConnectionsStore,
  serviceHarness,
  type ConnectionsStore,
} from "../helpers/connections-service.js";

const CATALOG = buildCatalog({
  github: { clientId: "Iv1.client", clientSecret: "shh" },
  githubEnterprise: { hosts: [{ host: "ghe.example.com" }] },
});
const templates = createConnectionTemplateRegistry(CATALOG);

const HOSTS_ANNOTATION = "agent-platform.ai/injection-hosts";
const UPLOADS = "uploads.github.com";
const RAW = "raw.githubusercontent.com";
const GITHUB_HOSTS = ["api.github.com", "github.com", RAW, UPLOADS];

/* UNIT_BOUNDARY_DESCRIPTION: the catalog with one Template's injections changed, as a later release or the install's settings would. */
function catalogWith(
  templateId: string,
  change: (t: ConnectionTemplate) => ConnectionTemplate,
) {
  return createConnectionTemplateRegistry(
    CATALOG.map((t) => (t.id === templateId ? change(t) : t)),
  );
}

const withoutInjectionOn =
  (host: string) =>
  (t: ConnectionTemplate): ConnectionTemplate => ({
    ...t,
    contributions: t.contributions.filter(
      (c) => !(c.kind === "egress-inject" && c.host === host),
    ),
  });

const ref = (path: string, field: string): SecretRef => ({
  storeId: "test",
  path,
  field,
});

function injectedHosts(conn: Connection): string[] {
  return conn.contributions.flatMap((c) =>
    c.kind === "egress-inject" ? [c.host] : [],
  );
}

function annotatedHosts(store: ConnectionsStore, path: string): string[] {
  const raw = store.secrets.get(path)!.annotations[HOSTS_ANNOTATION]!;
  return (JSON.parse(raw) as { host: string }[]).map((e) => e.host);
}

/* UNIT_BOUNDARY_DESCRIPTION: a lock that records, each time a key is taken, every key held at that moment, and serializes nothing. */
function recordingLock() {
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
  return { lock, entered };
}

/* UNIT_BOUNDARY_DESCRIPTION: a personal access token Connection made before its Template injected on `uploads.github.com`: its row, its Secret's SDS files and its annotations lack the host. */
async function oldPat(store: ConnectionsStore) {
  const h = serviceHarness({ templates, brandName: "Platform", store });
  const id = await h.svc.createFromTemplate({
    templateId: "github-pat",
    name: "github-pat",
    authKind: "header",
    value: "ghp_real",
  });
  const row = store.rows.get(id)!;
  if (row.auth.kind !== "header") throw new Error("not a header auth");
  const path = row.auth.valueRef.path;
  const contributions = row.contributions.filter(
    (c) => !(c.kind === "egress-inject" && c.host === UPLOADS),
  );
  store.rows.set(id, { ...row, contributions });
  const secret = store.secrets.get(path)!;
  const { [sdsFileKeyForHost(UPLOADS)]: _dropped, ...fields } = secret.fields;
  store.secrets.set(path, {
    ...secret,
    fields,
    annotations: connectionSecretAnnotations(contributions, []),
  });
  return { id, path };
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
      ...buildConnectionSdsFields(base, "ghs_minted"),
    },
    annotations: connectionSecretAnnotations(base, []),
    purpose: "connection:github-app",
  });
}

describe("which hosts a Connection should inject on", () => {
  // TEST_SCENARIO: a Template seen for the first time drops nothing; one that loses a host drops it and keeps it dropped on later starts; one that gets a dropped host back no longer drops it.
  it("records the hosts a Template dropped since it was first seen", () => {
    const first = nextTemplateHostsRecord(null, ["b", "a"]);
    expect(first).toEqual({ hosts: ["a", "b"], droppedHosts: [] });

    const lost = nextTemplateHostsRecord(first, ["a"]);
    expect(lost).toEqual({ hosts: ["a"], droppedHosts: ["b"] });
    expect(nextTemplateHostsRecord(lost, ["a"])).toEqual(lost);

    expect(nextTemplateHostsRecord(lost, ["a", "b"])).toEqual({
      hosts: ["a", "b"],
      droppedHosts: [],
    });
  });

  // TEST_SCENARIO: the github.com Templates inject on four hosts, and a Template whose injections take their host from the Connection, such as GitHub Enterprise's, has none of its own.
  it("takes a Template's own injection hosts", () => {
    expect(templateInjectionHosts(templates.get("github-pat")!)).toEqual(
      [...GITHUB_HOSTS].sort(),
    );
    expect(
      templateInjectionHosts(templates.get("github-enterprise-pat")!),
    ).toEqual([]);
  });

  // TEST_SCENARIO: a GitHub Enterprise Connection injects on its own host, which its Template does not name; with the host even listed as dropped for another Template, nothing changes.
  it("keeps the hosts a Connection has from its own settings", () => {
    const own = [
      {
        kind: "egress-inject" as const,
        host: "ghe.example.com",
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
    ];
    expect(
      syncedInjections(own, templates.get("github-enterprise-pat")!, []),
    ).toBeNull();
  });
});

describe("a Connection brought to its Template's hosts", () => {
  // TEST_SCENARIO: a token Connection made before `uploads.github.com` was injected. It gets the host in its row, its Secret is written again with the SDS file of every injection built from the token it holds and the host in the gateway's annotation, the token's own field stays, and the Agent holding it is delivered again.
  it("adds a host the Template injects on now", async () => {
    const store = newConnectionsStore();
    const { id, path } = await oldPat(store);
    const h = serviceHarness({ templates, brandName: "Platform", store });

    await h.svc.syncTemplateHosts(new Map());

    const row = store.rows.get(id)!;
    expect(injectedHosts(row)).toEqual(GITHUB_HOSTS);
    expect(store.secrets.get(path)!.fields).toEqual({
      value: "ghp_real",
      ...buildConnectionSdsFields(row.contributions, "ghp_real"),
    });
    expect(annotatedHosts(store, path)).toEqual(GITHUB_HOSTS);
    expect(h.fannedOut).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: the Secret is rendered from the credential, not copied: an SDS file that went stale is written again from the token, and the file of a host the Connection no longer injects on is gone.
  it("writes the whole Secret again from the credential", async () => {
    const store = newConnectionsStore();
    const { id, path } = await oldPat(store);
    const secret = store.secrets.get(path)!;
    const api = sdsFileKeyForHost("api.github.com");
    store.secrets.set(path, {
      ...secret,
      fields: {
        ...secret.fields,
        [api]: "stale",
        [sdsFileKeyForHost("gone.example.com")]: "stale",
      },
    });
    const h = serviceHarness({ templates, brandName: "Platform", store });

    await h.svc.syncTemplateHosts(new Map());

    const fields = store.secrets.get(path)!.fields;
    expect(fields[api]).toBe(
      buildConnectionSdsFields(store.rows.get(id)!.contributions, "ghp_real")[
        api
      ],
    );
    expect(fields[sdsFileKeyForHost("gone.example.com")]).toBeUndefined();
  });

  // TEST_SCENARIO: a release drops `raw.githubusercontent.com` from the token Template. The Connection made before stops injecting there, in its row, its Secret's files and its annotation, and keeps every other host.
  it("takes out a host the Template dropped", async () => {
    const store = newConnectionsStore();
    const { id, path } = await oldPat(store);
    const later = catalogWith("github-pat", withoutInjectionOn(RAW));
    const h = serviceHarness({
      templates: later,
      brandName: "Platform",
      store,
    });

    await h.svc.syncTemplateHosts(new Map([["github-pat", [RAW]]]));

    const kept = ["api.github.com", "github.com", UPLOADS];
    expect(injectedHosts(store.rows.get(id)!)).toEqual(kept);
    expect(
      store.secrets.get(path)!.fields[sdsFileKeyForHost(RAW)],
    ).toBeUndefined();
    expect(annotatedHosts(store, path)).toEqual(kept);
  });

  // TEST_SCENARIO: a GitHub Enterprise token Connection injects on its own host alone. Nothing is written for it, nor for a Connection that already has every host of its Template.
  it("writes nothing when nothing changes", async () => {
    const store = newConnectionsStore();
    const h = serviceHarness({ templates, brandName: "Platform", store });
    const pat = await h.svc.createFromTemplate({
      templateId: "github-pat",
      name: "github-pat",
      authKind: "header",
      value: "ghp_real",
    });
    const ghe = await h.svc.createFromTemplate({
      templateId: "github-enterprise-pat",
      name: "ghe",
      authKind: "header",
      value: "ghp_enterprise",
      host: "ghe.example.com",
    });
    const rows = [store.rows.get(pat), store.rows.get(ghe)];
    const secrets = new Map(store.secrets);
    h.fannedOut.length = 0;

    await h.svc.syncTemplateHosts(new Map());

    expect(store.rows.get(pat)).toBe(rows[0]);
    expect(store.rows.get(ghe)).toBe(rows[1]);
    expect([...store.secrets].every(([k, v]) => secrets.get(k) === v)).toBe(
      true,
    );
    expect(injectedHosts(store.rows.get(ghe)!)).toContain("ghe.example.com");
    expect(h.fannedOut).toEqual([]);
  });

  // TEST_SCENARIO: a token Connection is written under its refresh lock, the lock a rotation of its value holds, so neither writes over the other.
  it("writes a token Connection under its refresh lock", async () => {
    const store = newConnectionsStore();
    const { id } = await oldPat(store);
    const { lock, entered } = recordingLock();
    const h = serviceHarness({ templates, brandName: "Platform", store, lock });

    await h.svc.syncTemplateHosts(new Map());

    expect(entered).toContainEqual([connectionRefreshLockKey(id)]);
  });

  // TEST_SCENARIO: an installation and a Connection made from it, whose token the installation's mint writes. The Connection is written under the installation's mint lock and then its own, with its new Secret built from the token it holds; the installation gets the host in its row alone, its Secret, which holds the private key, is not written, and no Agent is delivered for it.
  it("writes an installation's Connection under both mint locks", async () => {
    const store = newConnectionsStore();
    installationWithChild(store);
    const parentSecret = store.secrets.get("secret-installation");
    const { lock, entered } = recordingLock();
    const h = serviceHarness({ templates, brandName: "Platform", store, lock });

    await h.svc.syncTemplateHosts(new Map());

    expect(injectedHosts(store.rows.get("conn-installation")!)).toContain(
      UPLOADS,
    );
    expect(store.secrets.get("secret-installation")).toBe(parentSecret);
    const child = store.rows.get("conn-app-child")!;
    expect(injectedHosts(child)).toContain(UPLOADS);
    expect(store.secrets.get("secret-app-child")!.fields).toEqual({
      access_token: "ghs_minted",
      ...buildConnectionSdsFields(child.contributions, "ghs_minted"),
    });
    expect(entered).toContainEqual([
      gitHubAppMintLockKey("conn-installation"),
      gitHubAppMintLockKey("conn-app-child"),
    ]);
    expect(entered.flat()).not.toContain(
      connectionRefreshLockKey("conn-app-child"),
    );
    expect(h.fannedOut).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: the person rotates a token Connection's value. The new value is written under the refresh lock, from the row read again inside it, so a sync of its hosts at the same time cannot put the old value back.
  it("rotates a token Connection's value under its refresh lock", async () => {
    const store = newConnectionsStore();
    const { id, path } = await oldPat(store);
    const { lock, entered } = recordingLock();
    const h = serviceHarness({ templates, brandName: "Platform", store, lock });

    await h.svc.update(id, { value: "ghp_rotated" });

    expect(entered).toContainEqual([connectionRefreshLockKey(id)]);
    expect(store.secrets.get(path)!.fields.value).toBe("ghp_rotated");
  });
});

describe("the boot sync of Template hosts", () => {
  /* UNIT_BOUNDARY_DESCRIPTION: the boot sync over an in-memory record store, recording which owners it synced with which dropped hosts and which records it wrote. */
  function bootWorld(
    registry: ReturnType<typeof createConnectionTemplateRegistry>,
    records: Map<string, TemplateHostsRecord>,
    owners: string[],
    failing: string[] = [],
  ) {
    const synced: { owner: string; dropped: Record<string, string[]> }[] = [];
    const puts: string[] = [];
    const { lock, entered } = recordingLock();
    const run = () =>
      syncTemplateHosts({
        templates: registry,
        records: {
          list: async () => new Map(records),
          put: async (id, record) => {
            puts.push(id);
            records.set(id, record);
          },
        },
        ownersOfTemplates: async () => owners,
        syncFor: (owner) => ({
          syncTemplateHosts: async (dropped) => {
            if (failing.includes(owner)) throw new Error("boom");
            synced.push({
              owner,
              dropped: Object.fromEntries(
                [...dropped].map(([k, v]) => [k, [...v]]),
              ),
            });
          },
        }),
        lock,
      });
    return { run, synced, puts, entered };
  }

  // TEST_SCENARIO: the first start records every Template and drops nothing; a second start with the same catalog syncs every owner again, dropping nothing, and writes no record.
  it("records each Template once and rewrites no record that did not change", async () => {
    const records = new Map<string, TemplateHostsRecord>();
    const w = bootWorld(templates, records, ["owner"]);

    await w.run();
    expect(w.synced).toEqual([{ owner: "owner", dropped: {} }]);
    expect(records.get("github-pat")).toEqual({
      hosts: [...GITHUB_HOSTS].sort(),
      droppedHosts: [],
    });
    expect(w.puts.length).toBe(CATALOG.length);

    w.puts.length = 0;
    await w.run();
    expect(w.synced.length).toBe(2);
    expect(w.puts).toEqual([]);
    expect(w.entered).toEqual([
      [TEMPLATE_HOSTS_SYNC_LOCK_KEY],
      [TEMPLATE_HOSTS_SYNC_LOCK_KEY],
    ]);
  });

  // TEST_SCENARIO: a release drops a host from a Template. Every owner is synced with the host as dropped for that Template, and that Template's record alone is written; the next start still names it dropped.
  it("tells every owner the hosts a Template dropped", async () => {
    const records = new Map<string, TemplateHostsRecord>();
    await bootWorld(templates, records, []).run();
    const later = catalogWith("github-pat", withoutInjectionOn(RAW));
    const w = bootWorld(later, records, ["a", "b"]);

    await w.run();

    expect(w.synced).toEqual([
      { owner: "a", dropped: { "github-pat": [RAW] } },
      { owner: "b", dropped: { "github-pat": [RAW] } },
    ]);
    expect(w.puts).toEqual(["github-pat"]);
    await w.run();
    expect(w.synced[2]!.dropped).toEqual({ "github-pat": [RAW] });
  });

  // TEST_SCENARIO: one owner's sync fails. The others are still synced, and the records are written, since a dropped host stays dropped and a missing host is added at every start.
  it("goes on past an owner whose sync fails", async () => {
    const records = new Map<string, TemplateHostsRecord>();
    const w = bootWorld(templates, records, ["a", "b"], ["a"]);

    await w.run();

    expect(w.synced.map((s) => s.owner)).toEqual(["b"]);
    expect(records.size).toBe(CATALOG.length);
  });
});
