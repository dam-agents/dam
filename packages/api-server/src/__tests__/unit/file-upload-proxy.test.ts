// TEST_OVERVIEW: A raw file upload from the Files panel or a chat attachment reaches the Agent's runtime as the request body itself, with only its path and overwrite flag in the query. The owner and an Agent Editor may send one; anyone else gets 404, and the runtime is not called. A file over the cap is refused before the runtime is called, and the runtime's own answer comes back as it is.
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Hono } from "hono";
import type { ApiVariables } from "../../apps/api-server/deps.js";
import type { Authenticated } from "api-server-api";
import { createFileUploadProxy } from "../../apps/api-server/agent-proxies/file-upload-proxy.js";
import { createTransferBudget } from "../../core/transfer-budget.js";
import {
  signedIn,
  signedInRequest,
  type AccessWorld,
} from "../helpers/caller-context.js";

interface Received {
  method: string;
  url: string;
  body: Buffer;
  headers: IncomingMessage["headers"];
}

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function runtime(status = 200): Promise<{
  port: number;
  received: Received[];
}> {
  const received: Received[] = [];
  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      received.push({
        method: req.method ?? "",
        url: req.url ?? "",
        body: Buffer.concat(chunks),
        headers: req.headers,
      });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(
        status === 200
          ? '{"mtimeMs":1,"absolutePath":"/home/agent/clip.mp4"}'
          : '{"error":"path already exists"}',
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return { port: (server.address() as AddressInfo).port, received };
}

function proxyApp(
  port: number,
  caller: Authenticated = signedIn("someone"),
  world: AccessWorld = {},
) {
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", signedInRequest(caller, world));
  app.put(
    "/api/agents/:id/files/upload",
    createFileUploadProxy({
      namespace: "ns",
      ensureReady: async () => undefined,
      budget: createTransferBudget({
        bytesPerSecond: 1024 ** 3,
        maxConcurrent: 4,
        maxPerHolder: 4,
        waitMs: 1_000,
      }),
      maxBytes: 16,
      upstreamBase: () => `http://127.0.0.1:${port}`,
    }),
  );
  return app;
}

const put = (
  app: Hono<{ Variables: ApiVariables }>,
  query: string,
  body: Uint8Array<ArrayBuffer>,
) =>
  app.request(`/api/agents/a1/files/upload?${query}`, {
    method: "PUT",
    headers: { "content-length": String(body.byteLength) },
    body,
  });

describe("raw file upload proxy", () => {
  // TEST_SCENARIO: the owner's file goes to the runtime's upload route byte for byte, with the path and the overwrite flag and nothing else in the query, and the runtime's answer comes back.
  it("streams the body to the runtime's upload route", async () => {
    const rt = await runtime();
    const bytes = new Uint8Array([0, 255, 1, 2]);
    const res = await put(
      proxyApp(rt.port),
      "path=.uploads%2Fs1%2Fa-clip.mp4&overwrite=1&extra=x",
      bytes,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mtimeMs: 1,
      absolutePath: "/home/agent/clip.mp4",
    });
    expect(rt.received).toHaveLength(1);
    expect(rt.received[0]!.method).toBe("PUT");
    expect(rt.received[0]!.url).toBe(
      "/api/files/upload?path=.uploads%2Fs1%2Fa-clip.mp4&overwrite=1",
    );
    expect(new Uint8Array(rt.received[0]!.body)).toEqual(bytes);
  });

  // TEST_SCENARIO: the caller's browser sends its session cookie and an Authorization header with the upload. Only the content type and length cross to the runtime, so nothing of the caller's session reaches code inside the Agent.
  it("sends only the content type and length to the runtime", async () => {
    const rt = await runtime();
    const res = await proxyApp(rt.port).request(
      "/api/agents/a1/files/upload?path=a.txt",
      {
        method: "PUT",
        headers: {
          "content-length": "1",
          "content-type": "application/octet-stream",
          cookie: "platform_session=abc",
          authorization: "Bearer token",
        },
        body: new Uint8Array(1),
      },
    );
    expect(res.status).toBe(200);
    expect(rt.received[0]!.headers.cookie).toBeUndefined();
    expect(rt.received[0]!.headers.authorization).toBeUndefined();
    expect(rt.received[0]!.headers["content-type"]).toBe(
      "application/octet-stream",
    );
    expect(rt.received[0]!.headers["content-length"]).toBe("1");
  });

  // TEST_SCENARIO: the runtime answers the upload with a redirect. The caller gets an error instead of a redirect, whatever address the runtime names.
  it("refuses a redirect from the runtime", async () => {
    const rt = await runtime();
    const redirecting = createServer((_req, res) => {
      res.writeHead(307, { location: "http://elsewhere.test/upload" });
      res.end();
    });
    await new Promise<void>((r) => redirecting.listen(0, "127.0.0.1", r));
    closers.push(() => {
      redirecting.closeAllConnections();
      return new Promise<void>((r) => redirecting.close(() => r()));
    });
    const res = await put(
      proxyApp((redirecting.address() as AddressInfo).port),
      "path=a.txt",
      new Uint8Array(1),
    );
    expect(res.status).toBe(502);
    expect(rt.received).toEqual([]);
  });

  // TEST_SCENARIO: a file over the cap is refused with the limit in the message before the runtime is called, so nothing of it reaches the agent.
  it("refuses a file over the cap without calling the runtime", async () => {
    const rt = await runtime();
    const res = await put(
      proxyApp(rt.port),
      "path=big.bin",
      new Uint8Array(17),
    );
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toContain(
      "16 bytes",
    );
    expect(rt.received).toEqual([]);
  });

  // TEST_SCENARIO: a caller who holds no role on the Agent gets 404, as for any agent they cannot see, and the runtime is not called.
  it("hides the agent from a caller who may not upload", async () => {
    const rt = await runtime();
    const res = await put(
      proxyApp(rt.port, signedIn("someone"), { ownerOf: () => "owner" }),
      "path=a.txt",
      new Uint8Array(1),
    );
    expect(res.status).toBe(404);
    expect(rt.received).toEqual([]);
  });

  // TEST_SCENARIO: an Agent Editor works in the Agent's sessions, which a file upload needs as the tRPC upload does, so their upload reaches the runtime.
  it("lets an Agent Editor upload", async () => {
    const rt = await runtime();
    const res = await put(
      proxyApp(rt.port, signedIn("someone", { email: "someone@example.com" }), {
        ownerOf: () => "owner",
        editors: { a1: ["someone@example.com"] },
      }),
      "path=a.txt",
      new Uint8Array(1),
    );
    expect(res.status).toBe(200);
    expect(rt.received).toHaveLength(1);
  });

  // TEST_SCENARIO: the runtime's refusal — here a file already at the path — reaches the browser with its status and message, so the Files panel can ask to overwrite.
  it("passes the runtime's refusal through", async () => {
    const rt = await runtime(409);
    const res = await put(proxyApp(rt.port), "path=a.txt", new Uint8Array(1));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "path already exists" });
  });

  // TEST_SCENARIO: a request without a path is refused before the runtime is called.
  it("refuses a request without a path", async () => {
    const rt = await runtime();
    const res = await put(proxyApp(rt.port), "", new Uint8Array(1));
    expect(res.status).toBe(400);
    expect(rt.received).toEqual([]);
  });
});
