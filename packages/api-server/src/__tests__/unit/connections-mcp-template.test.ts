import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Connection, SecretRef } from "api-server-api";
import { buildConnection } from "../../modules/connections/domain/build-connection.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { configureOutboundTransport } from "../../modules/connections/infrastructure/outbound-fetch.js";
import { configureOutboundTargets } from "../../modules/connections/infrastructure/refused-target.js";
import type { ConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import {
  fakeMcpToolLister,
  noConnectionsParent,
  unused,
  ownerGrantCheck,
} from "../helpers/connections-service.js";

function mintRef(purpose: string): SecretRef {
  return { storeId: "k8s", path: `secret-${purpose}`, field: "" };
}

function mcpNoneTemplate() {
  const t = buildCatalog().find((t) => t.id === "custom-mcp-none");
  if (!t) throw new Error("custom-mcp-none template missing from catalog");
  return t;
}

function mcpOAuthTemplate() {
  const t = buildCatalog().find((t) => t.id === "custom-mcp-oauth");
  if (!t) throw new Error("custom-mcp-oauth template missing from catalog");
  return t;
}

beforeEach(() => {
  configureOutboundTargets({
    allowPrivateTargets: false,
    resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
  });
});

afterEach(() => {
  configureOutboundTransport();
  configureOutboundTargets({ allowPrivateTargets: false });
});

describe("custom-mcp-none build", () => {
  it("without a header credential stays auth-less", async () => {
    const built = await buildConnection(
      mcpNoneTemplate(),
      {
        templateId: "custom-mcp-none",
        authKind: "none",
        name: "plain-mcp",
        url: "https://mcp.example.com/sse",
      },
      mintRef,
      "http://cb",
      "Test",
    );

    expect(built.auth.kind).toBe("none");
    expect(built.secrets.size).toBe(0);
    expect(built.contributions).toEqual([
      { kind: "egress-allow", host: "mcp.example.com" },
      {
        kind: "mcp-entry",
        name: "custom-mcp-none",
        url: "https://mcp.example.com/sse",
      },
    ]);
  });

  it("with a header credential injects at the gateway, not the mcp-entry", async () => {
    const built = await buildConnection(
      mcpNoneTemplate(),
      {
        templateId: "custom-mcp-none",
        authKind: "none",
        name: "keyed-mcp",
        url: "https://mcp.example.com:8443/sse",
        headerName: "X-API-Key",
        value: "s3cret",
      },
      mintRef,
      "http://cb",
      "Test",
    );

    expect(built.auth).toMatchObject({
      kind: "header",
      headerName: "X-API-Key",
      valueFormat: "{value}",
      valueRef: { path: "secret-connection:custom-mcp-none", field: "value" },
    });

    const inject = built.contributions.find((c) => c.kind === "egress-inject");
    expect(inject).toMatchObject({
      host: "mcp.example.com",
      port: 8443,
      headerName: "X-API-Key",
      valueFormat: "{value}",
    });

    const mcpEntry = built.contributions.find((c) => c.kind === "mcp-entry");
    expect(mcpEntry).toMatchObject({ url: "https://mcp.example.com:8443/sse" });
    expect(mcpEntry).not.toHaveProperty("headers");

    const secret = built.secrets.get("secret-connection:custom-mcp-none");
    expect(secret?.value).toBe("s3cret");
    expect(JSON.stringify(built.contributions)).not.toContain("s3cret");
  });
});

describe("MCP URL credential rejection and redaction", () => {
  // TEST_SCENARIO: a credential-bearing MCP URL is refused at create for both OAuth and auth-less custom MCP templates, before any network call or persistence, and the error never echoes the credential.
  it.each(["custom-mcp-none", "custom-mcp-oauth"] as const)(
    "refuses a credential-bearing MCP URL on %s create and stores nothing",
    async (templateId) => {
      const asked: string[] = [];
      configureOutboundTransport(async (target) => {
        asked.push(String(target));
        return new Response("not found", { status: 404 });
      });

      const rows = new Map<string, Connection>();
      const secrets = new Map<string, Record<string, string>>();
      const svc = createConnectionsService({
        agentHasEditors: async () => false,
        signedIn: true,
        parentOf: noConnectionsParent,
        mcpToolLister: fakeMcpToolLister(),
        slackChannelLister: unused(),
        harnesses: { default: "claude-code", harnesses: [] },
        ownerId: "owner",
        grantCheck: ownerGrantCheck(),
        templates: createConnectionTemplateRegistry(buildCatalog()),
        repo: unused<ConnectionsRepository>({
          insert: async (c) => void rows.set(c.id, c),
          get: async (id) => rows.get(id) ?? null,
          listByOwner: async () => [...rows.values()],
        }),
        secretStore: unused<SecretStore>({
          storeId: "test",
          mintRef: (meta) => ({
            storeId: "test",
            path: meta.purpose,
            field: "",
          }),
          put: async (ref, fields) => void secrets.set(ref.path, fields),
        }),
        fanOut: unused(),
        oauthFlow: unused(),
        oauthEngine: unused(),
        githubAppEngine: unused(),
        s3CredentialProbe: unused(),
        providerModelCatalog: unused(),
        providerBalance: unused(),
        credentialProbe: unused(),
        providerKeyProbe: unused(),
        oauthCallbackUrl: "https://platform.example.com/api/oauth/callback",
        brandName: "Test",
        connectionLock: (_key, fn) => fn(),
        isRestrictedAgent: async () => false,
        isOwnedAgent: async () => true,
        resolveKbShare: unused(),
      });

      const url = "https://mcp-user:mcp-secret-pw@mcp.example.com/mcp";
      const input =
        templateId === "custom-mcp-none"
          ? {
              templateId,
              authKind: "none" as const,
              name: "bad-mcp",
              url,
            }
          : {
              templateId,
              authKind: "oauth" as const,
              name: "bad-mcp",
              url,
            };

      const failure = await svc
        .createFromTemplate(input)
        .catch((err: Error) => err);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/embedded credentials/i);
      expect((failure as Error).message).not.toContain("mcp-secret-pw");
      expect((failure as Error).message).not.toContain("mcp-user");
      expect(rows.size).toBe(0);
      expect(secrets.size).toBe(0);
      expect(asked).toEqual([]);
    },
  );

  // TEST_SCENARIO: a failure during OAuth MCP discovery or client-source lookup redacts the URL to its origin and path so no query or credential ever appears in the error message.
  it("redacts the MCP URL on discovery and client-source failure paths", async () => {
    configureOutboundTransport(
      async () => new Response("not found", { status: 404 }),
    );
    const noMeta = await buildConnection(
      mcpOAuthTemplate(),
      {
        templateId: "custom-mcp-oauth",
        authKind: "oauth",
        name: "missing-meta",
        url: "https://mcp.example.com/mcp?api_key=secret-query-marker",
      },
      mintRef,
      "https://platform.example.com/api/oauth/callback",
      "Test",
    ).catch((err: Error) => err);

    expect(noMeta).toBeInstanceOf(Error);
    expect((noMeta as Error).message).toContain("https://mcp.example.com/mcp");
    expect((noMeta as Error).message).not.toContain("secret-query-marker");

    configureOutboundTransport(async (target) => {
      const href = String(target);
      if (
        href ===
        "https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
      ) {
        return Response.json({
          authorization_servers: ["https://auth.example.com"],
        });
      }
      if (
        href ===
        "https://auth.example.com/.well-known/oauth-authorization-server"
      ) {
        return Response.json({
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
        });
      }
      return new Response("not found", { status: 404 });
    });

    const noClientSource = await buildConnection(
      mcpOAuthTemplate(),
      {
        templateId: "custom-mcp-oauth",
        authKind: "oauth",
        name: "no-dcr",
        url: "https://mcp.example.com/mcp?api_key=secret-query-marker",
      },
      mintRef,
      "https://platform.example.com/api/oauth/callback",
      "Test",
    ).catch((err: Error) => err);

    expect(noClientSource).toBeInstanceOf(Error);
    expect((noClientSource as Error).message).toContain(
      "https://mcp.example.com/mcp",
    );
    expect((noClientSource as Error).message).not.toContain(
      "secret-query-marker",
    );
  });

  // TEST_SCENARIO: a non-http(s) URL such as blob:https://user:secret@host/id has a non-null origin and holds the inner URL in its pathname; redaction must never echo its pathname.
  it("does not echo a blob URL pathname on failure", async () => {
    configureOutboundTransport(
      async () => new Response("not found", { status: 404 }),
    );
    const failure = await buildConnection(
      mcpOAuthTemplate(),
      {
        templateId: "custom-mcp-oauth",
        authKind: "oauth",
        name: "blob-mcp",
        url: "blob:https://user:secret-blob-pw@mcp.example.com/uuid",
      },
      mintRef,
      "https://platform.example.com/api/oauth/callback",
      "Test",
    ).catch((err: Error) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain("secret-blob-pw");
    expect((failure as Error).message).not.toContain("user:");
  });

  // TEST_SCENARIO: a host input carrying embedded user info is refused before persistence, and a host input with scheme, path or query is recorded in its normalized host[:port] form.
  it("refuses credential-bearing host inputs and records the normalized host", async () => {
    const rows = new Map<string, Connection>();
    const secrets = new Map<string, Record<string, string>>();
    const svc = createConnectionsService({
      agentHasEditors: async () => false,
      signedIn: true,
      parentOf: noConnectionsParent,
      mcpToolLister: fakeMcpToolLister(),
      slackChannelLister: unused(),
      harnesses: { default: "claude-code", harnesses: [] },
      ownerId: "owner",
      grantCheck: ownerGrantCheck(),
      templates: createConnectionTemplateRegistry(buildCatalog()),
      repo: unused<ConnectionsRepository>({
        insert: async (c) => void rows.set(c.id, c),
        get: async (id) => rows.get(id) ?? null,
        listByOwner: async () => [...rows.values()],
      }),
      secretStore: unused<SecretStore>({
        storeId: "test",
        mintRef: (meta) => ({
          storeId: "test",
          path: meta.purpose,
          field: "",
        }),
        put: async (ref, fields) => void secrets.set(ref.path, fields),
      }),
      fanOut: unused(),
      oauthFlow: unused(),
      oauthEngine: unused(),
      githubAppEngine: unused(),
      s3CredentialProbe: unused(),
      providerModelCatalog: unused(),
      providerBalance: unused(),
      credentialProbe: { probe: async () => ({ status: "passed" }) },
      providerKeyProbe: { probe: async () => ({ ok: true, unchecked: true }) },
      oauthCallbackUrl: "https://platform.example.com/api/oauth/callback",
      brandName: "Test",
      connectionLock: (_key, fn) => fn(),
      isRestrictedAgent: async () => false,
      isOwnedAgent: async () => true,
      resolveKbShare: unused(),
    });

    const badHost = await svc
      .createFromTemplate({
        templateId: "custom-header",
        name: "bad-host",
        authKind: "header",
        host: "https://host-user:host-secret-pw@api.example.com",
        headerName: "Authorization",
        value: "tok",
      })
      .catch((err: Error) => err);

    expect(badHost).toBeInstanceOf(Error);
    expect((badHost as Error).message).toMatch(/embedded credentials/i);
    expect((badHost as Error).message).not.toContain("host-secret-pw");
    expect(rows.size).toBe(0);
    expect(secrets.size).toBe(0);

    const id = await svc.createFromTemplate({
      templateId: "custom-header",
      name: "norm-host",
      authKind: "header",
      host: "https://api.example.com:8443/some/path?token=1",
      headerName: "Authorization",
      value: "tok",
    });
    expect(rows.get(id)?.inputs["host"]).toBe("api.example.com:8443");
  });
});
