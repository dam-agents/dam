// TEST_OVERVIEW: A token request goes to the endpoint the Connection names and nowhere else: a redirect is refused, not followed, so a token endpoint cannot send the client secret, the code or the refresh token to another origin. An endpoint's refusal reaches the log as its status and its OAuth error code, never as the endpoint's own text, which can echo a token. The endpoints here are on loopback, which the setup fetch refuses, so the engine is handed the platform fetch: its own behaviour is what these tests hold.
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { createOAuthEngine } from "../../modules/connections/infrastructure/oauth-engine.js";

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

function engineFor(tokenEndpoint: string) {
  const made = createOAuthEngine({
    fetchImpl: fetch,
    pendingStore: createMemoryTtlStore(600_000),
  });
  return {
    made,
    provider: {
      id: "conn-test",
      authorizationUrl: "https://provider.example/authorize",
      tokenEndpoint,
      clientId: "client-1",
      clientSecret: "shh",
      scopes: [],
    },
  };
}

describe("a token request", () => {
  // TEST_SCENARIO: the token endpoint answers with a redirect to a second address. The exchange fails, and the address the redirect names is never called.
  it("is not sent on to the address a redirect names", async () => {
    const asked: string[] = [];
    const elsewhere = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.end("{}");
    });
    const posted: string[] = [];
    const port = await listen((req, res) => {
      posted.push(`${req.method} ${req.url}`);
      res.writeHead(307, { location: `http://127.0.0.1:${elsewhere}/token` });
      res.end();
    });
    const { made, provider } = engineFor(`http://127.0.0.1:${port}/token`);

    await expect(
      made.clientCredentials({ provider, audience: "a" }),
    ).rejects.toThrow();
    expect(posted).toEqual(["POST /token"]);
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the token endpoint refuses and echoes a token in its text. What reaches the caller is the status and the OAuth error code, never that text.
  it("keeps the endpoint's own text out of the refusal", async () => {
    const port = await listen((_req, res) => {
      res.writeHead(400, {
        "content-type": "application/x-www-form-urlencoded",
      });
      res.end(
        "error=invalid_grant&error_description=refresh_token%3Dsecret-rt",
      );
    });
    const { made, provider } = engineFor(`http://127.0.0.1:${port}/token`);

    const failure = await made
      .clientCredentials({ provider, audience: "a" })
      .catch((err: Error) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("400");
    expect((failure as Error).message).toContain("invalid_grant");
    expect((failure as Error).message).not.toContain("secret-rt");
  });

  // TEST_SCENARIO: the token endpoint answers 400 with a lowercase code-shaped error that is not a recognized OAuth error code; that value is dropped from the thrown error message so arbitrary lowercase text cannot leak.
  it("keeps unrecognized lowercase error codes out of the thrown error", async () => {
    const marker = "secret_custom_code_91";
    const port = await listen((_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: marker }));
    });
    const { made, provider } = engineFor(`http://127.0.0.1:${port}/token`);

    const failure = await made
      .clientCredentials({ provider, audience: "a" })
      .catch((err: Error) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      "OAuth token endpoint conn-test: 400",
    );
    expect((failure as Error).message).not.toContain(marker);
  });

  // TEST_SCENARIO: actionable provider-specific diagnostic codes (GitHub redirect_uri_mismatch, incorrect_client_credentials, Keycloak invalid_target) are displayed in the thrown error message.
  it.each([
    "redirect_uri_mismatch",
    "incorrect_client_credentials",
    "invalid_target",
  ])(
    "displays recognized diagnostic code %s in the thrown error",
    async (code) => {
      const port = await listen((_req, res) => {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: code }));
      });
      const { made, provider } = engineFor(`http://127.0.0.1:${port}/token`);

      const failure = await made
        .clientCredentials({ provider, audience: "a" })
        .catch((err: Error) => err);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(
        `OAuth token endpoint conn-test: 400 (${code})`,
      );
    },
  );

  // TEST_SCENARIO: the token endpoint answers 200 with Content-Type application/json and malformed JSON containing provider text; the parser error never escapes with that text.
  it("keeps malformed JSON response text out of the thrown error", async () => {
    const marker = "S3CR3T01";
    const port = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(`${marker} not json`);
    });
    const { made, provider } = engineFor(`http://127.0.0.1:${port}/token`);

    const failure = await made
      .clientCredentials({ provider, audience: "a" })
      .catch((err: Error) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).name).not.toBe("SyntaxError");
    expect((failure as Error).message).not.toContain(marker);
  });
});
