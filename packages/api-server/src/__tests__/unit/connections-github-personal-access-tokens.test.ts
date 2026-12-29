import { describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";

import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type { ConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import {
  issueSecretRequest,
  SECRET_REQUEST_TTL_MS,
} from "../../modules/connections/services/secret-request-issuer.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import { configureLogger } from "../../core/logger.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import {
  fakeMcpToolLister,
  memorySecretStore,
  noConnectionsParent,
  type StoredSecret,
  unused,
  ownerGrantCheck,
} from "../helpers/connections-service.js";

/**
 * TEST_OVERVIEW: an install turns GitHub personal access tokens on or off,
 * and they are off unless it turns them on. With them off, the catalog still
 * names both token templates, so an existing token Connection keeps its
 * template, but marks them turned off with the reason; the server refuses a
 * new token Connection, a new value for an existing one, and a secret-entry
 * link for either. A token made while they were on keeps working: it lists
 * with its own status and the reason, so its owner knows to connect GitHub
 * through the sign-in or an App. With tokens on, they work as they always did.
 */

configureLogger({ level: "error", write: () => {} });

const REASON =
  "Personal access tokens are turned off on this install. Connect GitHub through the GitHub sign-in or a GitHub App instead.";

function catalog(githubPersonalAccessTokens?: boolean) {
  return createConnectionTemplateRegistry(
    buildCatalog(
      { githubEnterprise: { host: "github.example.com" } },
      githubPersonalAccessTokens === undefined
        ? {}
        : { githubPersonalAccessTokens },
    ),
  );
}

function makeService(
  githubPersonalAccessTokens: boolean | undefined,
  rows = new Map<string, Connection>(),
  secrets = new Map<string, StoredSecret>(),
) {
  const baseSecretStore = memorySecretStore(secrets);
  const svc = createConnectionsService({
    agentHasEditors: async () => false,
    signedIn: true,
    parentOf: noConnectionsParent,
    mcpToolLister: fakeMcpToolLister(),
    slackChannelLister: unused(),
    harnesses: { default: "claude-code", harnesses: [] },
    isRestrictedAgent: async () => false,
    isOwnedAgent: async () => true,
    ownerId: "owner",
    grantCheck: ownerGrantCheck(),
    templates: catalog(githubPersonalAccessTokens),
    repo: unused<ConnectionsRepository>({
      insert: async (c) => void rows.set(c.id, c),
      get: async (id) => rows.get(id) ?? null,
      listByOwner: async () => [...rows.values()],
      listByOwnerOldestFirst: async () => [...rows.values()],
      listAgentsForConnection: async () => [],
      adoptDamKey: async () => {},
      mergeInputs: async (id, patch) => {
        const row = rows.get(id);
        if (row) rows.set(id, { ...row, inputs: { ...row.inputs, ...patch } });
      },
    }),
    secretStore: unused<SecretStore>({
      storeId: baseSecretStore.storeId,
      mintRef: baseSecretStore.mintRef,
      put: baseSecretStore.put,
      putFields: baseSecretStore.putFields,
      get: baseSecretStore.get,
      getField: baseSecretStore.getField,
    }),
    fanOut: unused(),
    oauthFlow: unused(),
    oauthEngine: unused(),
    githubAppEngine: unused(),
    s3CredentialProbe: unused(),
    providerModelCatalog: unused(),
    providerBalance: unused(),
    providerKeyProbe: {
      probe: async () => ({ ok: true, unchecked: true }),
    },
    credentialProbe: {
      probe: async () => ({ status: "passed", account: "octocat" }),
    },
    oauthCallbackUrl: "https://example.com/callback",
    brandName: "Test",
    connectionLock: (_key, fn) => fn(),
  });
  return { svc, rows, secrets };
}

const githubPat = {
  templateId: "github-pat",
  name: "my token",
  authKind: "header",
  value: "ghp_token",
} as const;

const enterprisePat = {
  templateId: "github-enterprise-pat",
  name: "my enterprise token",
  authKind: "header",
  host: "github.example.com",
  value: "ghp_token",
} as const;

describe("GitHub personal access tokens turned off", () => {
  // TEST_SCENARIO: an install that sets nothing gets the safe default, so a chart value forgotten on upgrade never offers tokens.
  it("is the default", async () => {
    const { svc, rows } = makeService(undefined);
    await expect(svc.createFromTemplate(githubPat)).rejects.toThrow(REASON);
    expect(rows.size).toBe(0);
  });

  // TEST_SCENARIO: the API refuses a token Connection for github.com and for a GitHub Enterprise host alike, with the reason that says how to connect instead, and stores no Secret.
  it("refuses a new token Connection on both hosts", async () => {
    const { svc, rows, secrets } = makeService(false);
    await expect(svc.createFromTemplate(githubPat)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: REASON,
    });
    await expect(svc.createFromTemplate(enterprisePat)).rejects.toThrow(REASON);
    expect(rows.size).toBe(0);
    expect(secrets.size).toBe(0);
  });

  // TEST_SCENARIO: the catalog keeps the token templates, so an existing token Connection still finds its template, but marks them off, so no client offers them; the GitHub sign-in and App stay offered.
  it("marks the token templates off in the catalog", async () => {
    const { svc } = makeService(false);
    const templates = await svc.listTemplates();
    const off = templates.filter((t) => t.disabledReason).map((t) => t.id);
    expect(off.sort()).toEqual(["github-enterprise-pat", "github-pat"]);
    expect(templates.find((t) => t.id === "github-pat")?.disabledReason).toBe(
      REASON,
    );
  });

  // TEST_SCENARIO: a token made while tokens were on keeps working and keeps its own status, but lists with the reason, and its value cannot be replaced, because that would be a new token.
  it("keeps an existing token working, tells its owner, and refuses a new value", async () => {
    const before = makeService(true);
    const id = await before.svc.createFromTemplate(githubPat);

    const { svc, secrets } = makeService(false, before.rows, before.secrets);
    const [view] = await svc.listConnections();
    expect(view).toMatchObject({
      id,
      status: "active",
      disabledReason: REASON,
    });
    const stored = JSON.stringify([...secrets.values()]);
    await expect(svc.update(id, { value: "ghp_other" })).rejects.toThrow(
      REASON,
    );
    expect(JSON.stringify([...secrets.values()])).toBe(stored);
  });

  // TEST_SCENARIO: a secret-entry link would only fail at submit, so the server refuses to issue one for a new token or for a new value of an existing token.
  it("issues no secret-entry link for a token", async () => {
    const before = makeService(true);
    const id = await before.svc.createFromTemplate(githubPat);
    const deps = {
      ownerId: "owner",
      uiBaseUrl: "https://ui.example.com",
      pending: createMemoryTtlStore(SECRET_REQUEST_TTL_MS),
      outcomes: createMemoryTtlStore(SECRET_REQUEST_TTL_MS),
      templates: catalog(false),
      repo: {
        get: async (connId: string) => before.rows.get(connId) ?? null,
        listAgentsForConnection: async () => [],
      },
      now: () => Date.now(),
    };
    await expect(
      issueSecretRequest(
        deps as never,
        {
          action: "create",
          connection: {
            templateId: "github-pat",
            name: "my token",
            authKind: "header",
          },
        } as never,
      ),
    ).rejects.toThrow(REASON);
    await expect(
      issueSecretRequest(
        deps as never,
        {
          action: "update",
          connectionId: id,
        } as never,
      ),
    ).rejects.toThrow(REASON);
  });
});

describe("GitHub personal access tokens turned on", () => {
  // TEST_SCENARIO: with the switch on, tokens work as before: they are offered, saved, and their value can be replaced.
  it("makes and updates a token as before", async () => {
    const { svc } = makeService(true);
    const id = await svc.createFromTemplate(githubPat);
    await svc.update(id, { value: "ghp_other" });
    const [view] = await svc.listConnections();
    expect(view?.disabledReason).toBeUndefined();
    const templates = await svc.listTemplates();
    expect(templates.some((t) => t.disabledReason)).toBe(false);
  });
});
