// TEST_OVERVIEW: A label the platform did not write, such as a GitHub account or repository name from a custom endpoint, can reach a terminal. ESC starts a C0 escape sequence, but so does U+009B, the C1 CSI: a UTF-8 terminal decodes it to the same control and runs the sequence. The filter drops every control up to U+009F and keeps printable text, so neither can spoof the output. Such a label can also have any length, so `displayLabel` caps it at 200 characters, counted in code points: a cap counted in UTF-16 code units could cut a character outside the BMP in half, and PostgreSQL `jsonb` refuses to store the lone surrogate that leaves.
import { afterEach, describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";
import { configureLogger } from "../../core/logger.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type { ConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import {
  displayLabel,
  resolveGitHubIdentity,
  stripControlChars,
} from "../../modules/connections/infrastructure/github-identity.js";
import { createOAuthEngine } from "../../modules/connections/infrastructure/oauth-engine.js";
import { configureOutboundTransport } from "../../modules/connections/infrastructure/outbound-fetch.js";
import { configureOutboundTargets } from "../../modules/connections/infrastructure/refused-target.js";
import { createOAuthFlowService } from "../../modules/connections/services/oauth-flow.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import {
  fakeMcpToolLister,
  keyedMutex,
  unused,
} from "../helpers/connections-service.js";

describe("stripControlChars", () => {
  it("drops C0, DEL and C1 controls and keeps printable text", () => {
    expect(stripControlChars("dam\u001b[31m-bot\u0007")).toBe("dam[31m-bot");
    expect(stripControlChars("a\u007fb")).toBe("ab");
    expect(stripControlChars("x\u009b2J\u009bHy")).toBe("x2JHy");
    expect(stripControlChars("žluťoučký kůň")).toBe("žluťoučký kůň");
  });
});

describe("displayLabel", () => {
  it("strips controls and caps at 200 characters", () => {
    expect(displayLabel(`\u001b[31m${"n".repeat(5000)}`)).toBe(
      `[31m${"n".repeat(196)}`,
    );
  });

  // TEST_SCENARIO: a hostile label puts an emoji, which is two UTF-16 code units, across code-unit positions 199 and 200, where a cap counted in code units would keep the high surrogate and drop the low one, so the stored label would hold a lone surrogate that PostgreSQL jsonb rejects.
  it("keeps a character outside the BMP whole at the boundary", () => {
    const label = displayLabel(`${"a".repeat(199)}😀${"b".repeat(100)}`);
    expect(label).toBe(`${"a".repeat(199)}😀`);
    expect([...label]).toHaveLength(200);
  });

  // TEST_SCENARIO: JSON.parse keeps a lone surrogate that a hostile host sends as `\\ud800`, and iteration hands it on as its own character, so a cap alone would store text PostgreSQL jsonb rejects.
  it("drops an unpaired surrogate", () => {
    expect(displayLabel("a\ud800b\udfffc")).toBe("abc");
    expect(displayLabel("\ud800")).toBe("");
  });
});

describe("resolveGitHubIdentity", () => {
  afterEach(() => {
    configureOutboundTransport();
    configureOutboundTargets({ allowPrivateTargets: false });
  });

  // TEST_SCENARIO: status text or malformed JSON from GitHub /user never escapes into the thrown error.
  it("keeps provider response text out of thrown errors", async () => {
    const marker = "GH_IDENTITY_MARKER_219";
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });

    configureOutboundTransport(
      async () =>
        new Response(`body ${marker}`, {
          status: 500,
          statusText: `status ${marker}`,
        }),
    );
    const statusErr = await resolveGitHubIdentity("ghp_tok").catch(
      (e: Error) => e,
    );
    expect(statusErr).toBeInstanceOf(Error);
    expect((statusErr as Error).message).toContain("500");
    expect((statusErr as Error).message).not.toContain(marker);

    configureOutboundTransport(
      async () => new Response(`${marker} not json`, { status: 200 }),
    );
    const jsonErr = await resolveGitHubIdentity("ghp_tok").catch(
      (e: Error) => e,
    );
    expect(jsonErr).toBeInstanceOf(Error);
    expect((jsonErr as Error).message).not.toContain(marker);
  });

  // TEST_SCENARIO: a malformed bearer token triggers Node's header-validation TypeError carrying the token; resolveGitHubIdentity translates fetch rejections to a fixed message so the oauth.github_identity security log never carries the token.
  it("keeps a malformed bearer out of the oauth.github_identity security log", async () => {
    const marker = "GH_BEARER_SECRET_219";
    const logLines: string[] = [];
    configureLogger({ level: "info", write: (line) => logLines.push(line) });
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });

    const conn: Connection = {
      id: "conn-gh",
      ownerId: "owner-1",
      templateId: "github",
      name: "my-github",
      inputs: {},
      auth: {
        kind: "oauth",
        clientId: "cid",
        refreshTokenRef: { storeId: "test", path: "s", field: "refresh_token" },
        accessTokenRef: { storeId: "test", path: "s", field: "access_token" },
        scopes: [],
        authorizationUrl: "https://github.com/login/oauth/authorize",
        tokenUrl: "https://github.com/login/oauth/access_token",
      },
      contributions: [],
    };
    const engine = createOAuthEngine({
      pendingStore: createMemoryTtlStore(600_000),
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            access_token: `ghu_${marker}\r\nbad`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    });
    const flow = createOAuthFlowService({
      engine,
      ownerId: "owner-1",
      callbackUrl: "https://app.example/callback",
      templates: createConnectionTemplateRegistry(buildCatalog()),
      secretStore: unused<SecretStore>({
        putFields: async () => {},
        getField: async () => null,
      }),
      repo: unused<ConnectionsRepository>({
        get: async () => conn,
        updateAuth: async () => {},
        mergeInputs: async () => {},
      }),
      connectionLock: keyedMutex(),
      githubAppEngine: unused(),
      runtimeMutator: unused(),
      mcpToolLister: fakeMcpToolLister(),
    });

    const { authUrl } = await flow.startOAuth("conn-gh");
    const state = new URL(authUrl).searchParams.get("state")!;
    const { ticket } = await flow.completeOAuth(state, "code-1");
    await flow.finishOAuth(ticket);

    const audit = logLines.filter((l) => l.includes("oauth.github_identity"));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toContain("GitHub GET /user could not be reached");
    expect(audit[0]).not.toContain(marker);
  });
});
