import { afterEach, describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";

import { configureLogger } from "../../core/logger.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  bobBalance,
  liteLlmBalance,
} from "../../modules/connections/domain/provider-balance.js";
import type { ConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { configureOutboundTransport } from "../../modules/connections/infrastructure/outbound-fetch.js";
import { createProviderBalanceSource } from "../../modules/connections/infrastructure/provider-balance-source.js";
import { configureOutboundTargets } from "../../modules/connections/infrastructure/refused-target.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import {
  fakeMcpToolLister,
  noConnectionsParent,
  unused,
  ownerGrantCheck,
} from "../helpers/connections-service.js";

/**
 * TEST_OVERVIEW: the Providers page shows how much of a provider's budget the
 * stored key has used. Bob reports it per team on its profile, and LiteLLM
 * reports it on the key itself.
 */

describe("provider balance", () => {
  it("reads the Bob team the connection pins, with its monthly reset", () => {
    const profile = {
      instances: [
        {
          instance_id: "inst-a",
          refresh_at: 1793491200,
          teams: [{ id: "team-1", budget_limit: 500, usage: 12 }],
        },
        {
          instance_id: "inst-b",
          refresh_at: 1793491200,
          teams: [
            { id: "team-2", budget_limit: 1000, usage: 40 },
            { id: "team-3", budget_limit: 100, usage: 100.11284 },
          ],
        },
      ],
    };

    expect(bobBalance(profile, { teamId: "team-3" })).toEqual({
      unit: "bobcoins",
      used: 100.11284,
      limit: 100,
      resetsAt: "2026-11-01T00:00:00.000Z",
    });
    expect(bobBalance(profile, {})?.limit).toBe(500);
    expect(bobBalance(profile, { instanceId: "inst-c" })).toBeNull();
  });

  it("reads a LiteLLM key's spend, and no limit when the key has none", () => {
    expect(
      liteLlmBalance({
        info: {
          spend: 3.25,
          max_budget: 50,
          budget_reset_at: "2026-11-01T00:00:00Z",
        },
      }),
    ).toEqual({
      unit: "usd",
      used: 3.25,
      limit: 50,
      resetsAt: "2026-11-01T00:00:00.000Z",
    });
    expect(liteLlmBalance({ info: { spend: 7, max_budget: null } })).toEqual({
      unit: "usd",
      used: 7,
      limit: null,
      resetsAt: null,
    });
  });
});

describe("provider balance source", () => {
  afterEach(() => {
    configureOutboundTransport();
    configureOutboundTargets({ allowPrivateTargets: false });
  });

  it.each([401, 403])(
    "shows no balance when Bob refuses the key with %i",
    async (status) => {
      configureOutboundTargets({
        allowPrivateTargets: false,
        resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
      });
      configureOutboundTransport(async () => new Response("", { status }));

      await expect(
        createProviderBalanceSource().lookup(
          { kind: "bob", pins: {} },
          "sk-bob",
        ),
      ).resolves.toBeNull();
    },
  );

  // TEST_SCENARIO: a malformed JSON response from a provider balance endpoint never escapes as a parser error containing response text.
  it("keeps malformed JSON response text out of thrown errors", async () => {
    const marker = "S3CR3T03";
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    configureOutboundTransport(
      async () => new Response(`${marker} not json`, { status: 200 }),
    );

    const err = await createProviderBalanceSource()
      .lookup({ kind: "bob", pins: {} }, "sk-bob")
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).not.toBe("SyntaxError");
    expect((err as Error).message).not.toContain(marker);
  });

  // TEST_SCENARIO: a malformed stored credential triggers Node's header-validation TypeError carrying the key; provider-balance-source translates fetch rejections so the connection.balance_lookup security log never carries the credential.
  it("keeps a malformed bearer out of the connection.balance_lookup security log", async () => {
    const marker = "BAL_BEARER_SECRET_507";
    const logLines: string[] = [];
    configureLogger({ level: "info", write: (line) => logLines.push(line) });
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });

    const conn: Connection = {
      id: "conn-bob",
      ownerId: "owner-1",
      templateId: "bob",
      name: "my-bob",
      inputs: {},
      auth: {
        kind: "header",
        valueRef: { storeId: "test", path: "s", field: "value" },
        headerName: "Authorization",
        valueFormat: "Apikey {value}",
      },
      contributions: [],
    };
    const svc = createConnectionsService({
      agentHasEditors: async () => false,
      signedIn: true,
      parentOf: noConnectionsParent,
      mcpToolLister: fakeMcpToolLister(),
      slackChannelLister: unused(),
      harnesses: { default: "claude-code", harnesses: [] },
      ownerId: "owner-1",
      grantCheck: ownerGrantCheck("owner-1"),
      templates: createConnectionTemplateRegistry(buildCatalog()),
      repo: unused<ConnectionsRepository>({ get: async () => conn }),
      secretStore: unused<SecretStore>({
        getField: async () => `sk_${marker}\r\nbad`,
      }),
      fanOut: unused(),
      oauthFlow: unused(),
      oauthEngine: unused(),
      githubAppEngine: unused(),
      s3CredentialProbe: unused(),
      providerBalance: createProviderBalanceSource(),
      credentialProbe: unused(),
      providerKeyProbe: unused(),
      providerModelCatalog: unused(),
      oauthCallbackUrl: "https://app.example/callback",
      brandName: "Test",
      connectionLock: (_key, fn) => fn(),
      isRestrictedAgent: async () => false,
      isOwnedAgent: async () => true,
      resolveKbShare: unused(),
    });

    await expect(svc.getProviderBalance("conn-bob")).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
    const audit = logLines.filter((l) =>
      l.includes("connection.balance_lookup"),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toContain("Bob balance lookup could not be reached");
    expect(audit[0]).not.toContain(marker);
  });
});
