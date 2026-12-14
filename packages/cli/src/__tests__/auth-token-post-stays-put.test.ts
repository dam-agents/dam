// TEST_OVERVIEW: CLI token exchange, refresh, refresh-token revocation and OIDC discovery carry device codes or refresh tokens, so each request stays on the endpoint it names: a redirect is refused rather than followed to a second origin, and a discovery document must name the issuer it was fetched for. A refresh asks the issuer saved at sign-in, not the one the host names today.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOidcDiscovery } from "../modules/auth/infrastructure/oidc-discovery.js";
import { createRevokeClient } from "../modules/auth/infrastructure/revoke-client.js";
import { createTokenEndpointClient } from "../modules/auth/infrastructure/token-endpoint-client.js";
import { runDam } from "./run-dam.js";
import { signInEnv, writeSavedSignIns } from "./saved-sign-ins.js";

const closers: (() => Promise<void>)[] = [];

const homedirs: string[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const home of homedirs.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

async function listen(
  handle: (
    req: IncomingMessage,
    res: import("node:http").ServerResponse,
    ctx: { base: string; body: string },
  ) => void,
): Promise<number> {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () =>
      handle(req, res, {
        base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        body: Buffer.concat(chunks).toString("utf-8"),
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return (server.address() as AddressInfo).port;
}

function json(res: import("node:http").ServerResponse, body: unknown): void {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

describe("CLI auth credential POSTs", () => {
  // TEST_SCENARIO: the token endpoint answers a device-code exchange with a redirect; the request fails and the redirect target is never called.
  it("refuses a redirect on device-code exchange", async () => {
    const asked: string[] = [];
    const elsewhere = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: "at",
          refresh_token: "rt",
          expires_in: 60,
          token_type: "Bearer",
        }),
      );
    });
    const port = await listen((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${elsewhere}/token` });
      res.end();
    });

    const result = await createTokenEndpointClient().exchangeDeviceCode({
      tokenEndpoint: `http://127.0.0.1:${port}/token`,
      clientId: "platform-cli",
      deviceCode: "secret-device-code",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("token-transport");
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the token endpoint answers a refresh-token exchange with a redirect; the request fails and the redirect target is never called.
  it("refuses a redirect on refresh-token exchange", async () => {
    const asked: string[] = [];
    const elsewhere = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: "at",
          refresh_token: "rt",
          expires_in: 60,
          token_type: "Bearer",
        }),
      );
    });
    const port = await listen((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${elsewhere}/token` });
      res.end();
    });

    const result = await createTokenEndpointClient().refresh({
      tokenEndpoint: `http://127.0.0.1:${port}/token`,
      clientId: "platform-cli",
      refreshToken: "secret-refresh-token",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("token-transport");
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the revocation endpoint answers a refresh-token revoke POST with a redirect; revocation fails and the redirect target is never called.
  it("refuses a redirect on refresh-token revocation", async () => {
    const asked: string[] = [];
    const elsewhere = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200);
      res.end();
    });
    const port = await listen((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${elsewhere}/revoke` });
      res.end();
    });

    const result = await createRevokeClient().revoke({
      revocationEndpoint: `http://127.0.0.1:${port}/revoke`,
      clientId: "platform-cli",
      refreshToken: "secret-refresh-token",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("revoke-failed");
    expect(asked).toEqual([]);
  });
});

describe("CLI OIDC discovery", () => {
  // TEST_SCENARIO: the issuer's discovery document answers with a redirect; discovery fails and the redirect target is never called.
  it("refuses a redirect on the discovery document", async () => {
    const asked: string[] = [];
    const elsewhere = await listen((req, res, { base }) => {
      asked.push(req.url ?? "");
      json(res, {
        issuer: `${base}/realms/platform`,
        token_endpoint: `${base}/token`,
        revocation_endpoint: `${base}/revoke`,
      });
    });
    const port = await listen((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${elsewhere}/x` });
      res.end();
    });

    const result = await createOidcDiscovery().discover(
      `http://127.0.0.1:${port}/realms/platform`,
    );

    expect(result.ok).toBe(false);
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the discovery document names an issuer other than the one it was fetched for, so its token endpoint belongs to another identity provider; discovery fails instead of returning that endpoint, and the failure does not repeat the document's own claim.
  it("refuses a discovery document that names another issuer", async () => {
    const port = await listen((_req, res, { base }) => {
      json(res, {
        issuer: `${base}/realms/other`,
        token_endpoint: `${base}/token`,
        revocation_endpoint: `${base}/revoke`,
        device_authorization_endpoint: `${base}/device`,
      });
    });

    const result = await createOidcDiscovery().discover(
      `http://127.0.0.1:${port}/realms/platform`,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("issuer-mismatch");
    expect(result.error.message).not.toContain("/realms/other");
  });

  // TEST_SCENARIO: OpenID Connect Discovery compares the issuer exactly, so an issuer the document names with a trailing slash and one it names without are two issuers: the document written without the slash does not belong to the issuer asked for with one, and the matching spelling is accepted.
  it.each([
    ["http://127.0.0.1:PORT/realms/platform", true],
    ["http://127.0.0.1:PORT/realms/platform/", false],
  ])(
    "compares the issuer exactly: %s, accepted: %s",
    async (spelling, accepted) => {
      const port = await listen((_req, res, { base }) => {
        json(res, {
          issuer: `${base}/realms/platform`,
          token_endpoint: `${base}/token`,
          revocation_endpoint: `${base}/revoke`,
          device_authorization_endpoint: `${base}/device`,
        });
      });

      const result = await createOidcDiscovery().discover(
        spelling.replace("PORT", String(port)),
      );

      expect(result.ok).toBe(accepted);
      if (!result.ok) expect(result.error.code).toBe("issuer-mismatch");
    },
  );
});

describe("dam auth status on a host that moved", () => {
  // TEST_SCENARIO: the server the user signed in to now redirects to another install, whose auth config names another issuer. The refresh sends the refresh token saved at sign-in to the issuer saved at sign-in; the install the moved host names is never asked for a token.
  it("refreshes against the issuer saved at sign-in", async () => {
    const movedAsked: string[] = [];
    const moved = await listen((req, res, { base }) => {
      movedAsked.push(req.url ?? "");
      if (req.url === "/api/auth/config") {
        return json(res, {
          issuer: `${base}/realms/platform`,
          clientId: "platform-ui",
          cliClientId: "platform-cli",
        });
      }
      if (req.url === "/realms/platform/.well-known/openid-configuration") {
        return json(res, {
          issuer: `${base}/realms/platform`,
          token_endpoint: `${base}/token`,
          revocation_endpoint: `${base}/revoke`,
          device_authorization_endpoint: `${base}/device`,
        });
      }
      if (req.url === "/token") {
        return json(res, {
          access_token: "at-of-moved",
          refresh_token: "rt-of-moved",
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      res.writeHead(404).end();
    });
    const movedHost = `http://127.0.0.1:${moved}`;

    const refreshed: string[] = [];
    const idp = await listen((req, res, { base, body }) => {
      if (req.url === "/realms/platform/.well-known/openid-configuration") {
        return json(res, {
          issuer: `${base}/realms/platform`,
          token_endpoint: `${base}/token`,
          revocation_endpoint: `${base}/revoke`,
          device_authorization_endpoint: `${base}/device`,
        });
      }
      if (req.url === "/token") {
        refreshed.push(body);
        return json(res, {
          access_token: "at-new",
          refresh_token: "rt-new",
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      res.writeHead(404).end();
    });

    const platform = await listen((_req, res) => {
      res.writeHead(307, { location: `${movedHost}/api/auth/config` });
      res.end();
    });
    const platformHost = `http://127.0.0.1:${platform}`;

    const home = await mkdtemp(join(tmpdir(), "dam-auth-moved-"));
    homedirs.push(home);
    await writeSavedSignIns(
      home,
      [
        {
          host: platformHost,
          issuer: `http://127.0.0.1:${idp}/realms/platform`,
          expiresAt: "2020-01-01T00:00:00.000Z",
        },
      ],
      platformHost,
    );

    const r = await runDam(["auth", "status", "--json"], signInEnv(home));

    expect(r.exitCode, r.stdout + r.stderr).toBe(0);
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]).toContain("saved-refresh");
    expect(movedAsked).toEqual([]);
  });
});
