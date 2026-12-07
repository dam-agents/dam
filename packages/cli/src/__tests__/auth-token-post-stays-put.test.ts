// TEST_OVERVIEW: CLI token exchange, refresh, and revocation POSTs carry device codes or refresh tokens, so each request stays on the endpoint it names: a redirect is refused rather than followed to a second origin.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createRevokeClient } from "../modules/auth/infrastructure/revoke-client.js";
import { createTokenEndpointClient } from "../modules/auth/infrastructure/token-endpoint-client.js";

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(
  handle: (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => void,
): Promise<number> {
  const server: Server = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => handle(req, res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return (server.address() as AddressInfo).port;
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
