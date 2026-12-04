// TEST_OVERVIEW: The api-server's HTTP hop to an Agent's runtime is never steered by the runtime's answer. An answer that redirects is refused, not followed, so the runtime behind an Agent cannot make the api-server call another address. Only the headers the runtime reads cross in either direction: the caller's cookies and credential never reach the runtime, and the runtime's cookies and headers that were not asked for never reach the caller.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Hono } from "hono";
import type { ApiVariables } from "../../apps/api-server/deps.js";
import { createAgentTrpcProxy } from "../../apps/api-server/agent-proxies/trpc-proxy.js";
import { agentServiceClient } from "../../core/agent-service-client.js";
import { createImportProxy } from "../../apps/api-server/agent-proxies/import-proxy.js";

const runtimeAddress = vi.hoisted(() => ({ value: "" }));
vi.mock("../../modules/agents/infrastructure/k8s.js", async (actual) => ({
  ...(await actual<object>()),
  agentServiceAddress: () => runtimeAddress.value,
}));

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(
  handle: (
    req: IncomingMessage,
    body: string,
    res: import("node:http").ServerResponse,
  ) => void,
): Promise<number> {
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString()));
    req.on("end", () => handle(req, body, res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return (server.address() as AddressInfo).port;
}

function proxyApp(port: number) {
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", async (c, next) => {
    c.set("user", {
      sub: "owner",
      preferredUsername: "owner",
      scopes: ["agents:operate"],
      agentIds: "*",
    });
    await next();
  });
  app.all(
    "/api/agents/:id/trpc/*",
    createAgentTrpcProxy({
      namespace: "ns",
      verifyOwner: async () => true,
      editorRuntime: async () => false,
      ensureReady: async () => undefined,
      upstreamBase: () => `http://127.0.0.1:${port}`,
    }),
  );
  return app;
}

const get = (app: Hono<{ Variables: ApiVariables }>, headers = {}) =>
  app.request("/api/agents/a1/trpc/sessions.list", { headers });

describe("the hop to an agent runtime", () => {
  // TEST_SCENARIO: the runtime answers a query with a redirect to a second address. The proxy refuses the answer and the second address is never called, so a runtime cannot make the api-server call anywhere it names.
  it("does not follow a redirect from the runtime", async () => {
    const elsewhere: string[] = [];
    const target = await listen((req, _body, res) => {
      elsewhere.push(req.url ?? "");
      res.end("{}");
    });
    const asked: string[] = [];
    const port = await listen((req, _body, res) => {
      asked.push(req.url ?? "");
      res.writeHead(307, { location: `http://127.0.0.1:${target}/api/trpc` });
      res.end();
    });
    const res = await get(proxyApp(port));
    expect(res.status).toBe(502);
    expect(asked).toHaveLength(1);
    expect(elsewhere).toEqual([]);
  });

  // TEST_SCENARIO: the caller's browser sends its session cookie, a forwarded-user header and an Authorization header with the query. Only the content type the runtime parses crosses, so nothing of the caller's session reaches code inside the Agent.
  it("forwards only the request headers the runtime reads", async () => {
    const seen: (IncomingMessage["headers"] | undefined)[] = [];
    const port = await listen((req, _body, res) => {
      seen.push(req.headers);
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"result":{"data":[]}}');
    });
    await get(proxyApp(port), {
      cookie: "platform_session=abc",
      authorization: "Bearer token",
      "x-forwarded-user": "someone",
      "content-type": "application/json",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.cookie).toBeUndefined();
    expect(seen[0]!.authorization).toBeUndefined();
    expect(seen[0]!["x-forwarded-user"]).toBeUndefined();
    expect(seen[0]!["content-type"]).toBe("application/json");
  });

  // TEST_SCENARIO: the runtime answers with its own cookie and a header the client never asked for. Only the content type reaches the caller, so the runtime cannot set a cookie on the api-server's origin.
  it("returns only the response headers the client reads", async () => {
    const port = await listen((_req, _body, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "runtime=1",
        "x-runtime-internal": "secret",
      });
      res.end('{"result":{"data":[]}}');
    });
    const res = await get(proxyApp(port));
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-runtime-internal")).toBeNull();
  });

  // TEST_SCENARIO: the api-server's own tRPC client to a runtime is answered with a redirect. The call fails instead of being sent on to the address the redirect names.
  it("does not follow a redirect from the runtime on its own tRPC client", async () => {
    const elsewhere: string[] = [];
    const target = await listen((req, _body, res) => {
      elsewhere.push(req.url ?? "");
      res.end("{}");
    });
    const asked: string[] = [];
    const port = await listen((req, _body, res) => {
      asked.push(req.url ?? "");
      res.writeHead(307, { location: `http://127.0.0.1:${target}/api/trpc` });
      res.end();
    });
    const client = agentServiceClient("a1", "ns", {
      batch: false,
      fetch: ((_input: unknown, init: RequestInit) =>
        fetch(`http://127.0.0.1:${port}/api/trpc`, init)) as never,
    });
    await expect(client.sessions.list.query()).rejects.toThrow();
    expect(asked).toHaveLength(1);
    expect(elsewhere).toEqual([]);
  });
});

function importApp(port: number) {
  runtimeAddress.value = `127.0.0.1:${port}`;
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", async (c, next) => {
    c.set("user", {
      sub: "owner",
      preferredUsername: "owner",
      scopes: ["agents:operate"],
      agentIds: "*",
    });
    await next();
  });
  app.post(
    "/api/agents/:id/import",
    createImportProxy({
      namespace: "ns",
      maxImportBundleBytes: 1024,
      verifyOwner: async () => true,
      ensureReady: async () => undefined,
    }),
  );
  return app;
}

const postImport = (app: Hono<{ Variables: ApiVariables }>, headers = {}) =>
  app.request("/api/agents/a1/import", {
    method: "POST",
    headers: { "content-length": "1", ...headers },
    body: new Uint8Array(1),
  });

describe("the import hop to an agent runtime", () => {
  // TEST_SCENARIO: the caller sends its session cookie and an Authorization header with an import. Only the content type and length cross to the runtime.
  it("sends only the content type and length to the runtime", async () => {
    const received: IncomingMessage["headers"][] = [];
    const port = await listen((req, _body, res) => {
      received.push(req.headers);
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    const res = await postImport(importApp(port), {
      "content-type": "application/octet-stream",
      cookie: "platform_session=abc",
      authorization: "Bearer token",
    });
    expect(res.status).toBe(200);
    expect(received[0]!.cookie).toBeUndefined();
    expect(received[0]!.authorization).toBeUndefined();
    expect(received[0]!["content-type"]).toBe("application/octet-stream");
    expect(received[0]!["content-length"]).toBe("1");
  });

  // TEST_SCENARIO: the runtime answers an import with a redirect. The caller gets an error instead of the redirect.
  it("refuses a redirect from the runtime", async () => {
    const port = await listen((_req, _body, res) => {
      res.writeHead(307, { location: "http://elsewhere.test/import" });
      res.end();
    });
    const res = await postImport(importApp(port));
    expect(res.status).toBe(502);
    expect(res.headers.get("location")).toBeNull();
  });
});
