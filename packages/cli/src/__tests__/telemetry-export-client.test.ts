import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import {
  createExportClient,
  exportPath,
} from "../modules/telemetry/infrastructure/export-client.js";

/**
 * TEST_OVERVIEW: the export is the one timeline read that leaves tRPC, so the
 * request it builds and the failures it reports are its own to get right.
 */

const ok = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers });

describe("exportPath", () => {
  it("carries the scope the server needs", () => {
    const path = exportPath({
      agentId: "agent-1",
      sessionId: "sess-1",
      signal: "logs",
      sinceHours: 24,
    });

    expect(path).toContain("agentId=agent-1");
    expect(path).toContain("sessionId=sess-1");
    expect(path).toContain("signal=logs");
    expect(path).toContain("sinceHours=24");
  });

  it("omits the session when the whole agent is wanted", () => {
    const path = exportPath({
      agentId: "agent-1",
      signal: "spans",
      sinceHours: 1,
    });

    expect(path).not.toContain("sessionId");
  });
});

describe("createExportClient", () => {
  const req = {
    agentId: "agent-1",
    sessionId: "sess-1",
    signal: "logs" as const,
    sinceHours: 24,
  };

  it("sends the bearer token and returns the body", async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const client = createExportClient({
      host: "https://platform.example",
      getToken: async () => "tok-123",
      fetch: async (input, init) => {
        seen = {
          url: String(input),
          auth:
            (init?.headers as Record<string, string> | undefined)
              ?.authorization ?? null,
        };
        return ok('{"a":1}\n');
      },
    });

    const outcome = await client.run(req);

    expect(outcome).toEqual({
      kind: "ok",
      body: '{"a":1}\n',
      truncated: false,
    });
    expect(seen!.url).toContain(
      "https://platform.example/api/telemetry/export",
    );
    expect(seen!.auth).toBe("Bearer tok-123");
  });

  it("reports the cap so the caller knows the file is partial", async () => {
    const client = createExportClient({
      host: "https://platform.example",
      getToken: async () => "tok",
      fetch: async () => ok("{}\n", { "x-platform-truncated": "true" }),
    });

    const outcome = await client.run(req);

    expect(outcome.kind === "ok" && outcome.truncated).toBe(true);
  });

  it("surfaces the reason the server gave, not just its status", async () => {
    /**
     * TEST_SCENARIO: a store with no tables answers 502 with an explanation an
     * operator can act on, and it would be lost if only the status were shown.
     */
    const client = createExportClient({
      host: "https://platform.example",
      getToken: async () => "tok",
      fetch: async () =>
        new Response(JSON.stringify({ error: "no tables yet" }), {
          status: 502,
        }),
    });

    const outcome = await client.run(req);

    expect(outcome).toEqual({
      kind: "failed",
      status: 502,
      reason: "no tables yet",
    });
  });

  it("falls back to the status text when the body is not JSON", async () => {
    const client = createExportClient({
      host: "https://platform.example",
      getToken: async () => "tok",
      fetch: async () => new Response("nope", { status: 500 }),
    });

    const outcome = await client.run(req);

    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" && outcome.status).toBe(500);
  });

  it("does not call the server when there is no token", async () => {
    let called = false;
    const client = createExportClient({
      host: "https://platform.example",
      getToken: async () => null,
      fetch: async () => {
        called = true;
        return ok("");
      },
    });

    const outcome = await client.run(req);

    expect(called).toBe(false);
    expect(outcome.kind === "failed" && outcome.status).toBe(401);
  });
});

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(
  handle: (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server: Server = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => handle(req, res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("createExportClient on a moved server", () => {
  // TEST_SCENARIO: the configured server answers the export with a redirect. The export carries the user's bearer, and the other origin's 200 would be printed as this server's telemetry, so the client reports the move and never contacts the other origin.
  it("reports the move instead of following it", async () => {
    const asked: string[] = [];
    const elsewhere = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}\n");
    });
    const moved = await listen((_req, res) => {
      res.writeHead(307, {
        location: `${elsewhere}/api/telemetry/export?agentId=agent-1`,
      });
      res.end();
    });
    const client = createExportClient({
      host: moved,
      getToken: async () => "tok",
    });

    const outcome = await client.run({
      agentId: "agent-1",
      sessionId: "sess-1",
      signal: "logs",
      sinceHours: 24,
    });

    expect(outcome).toEqual({
      kind: "failed",
      status: 307,
      reason: `${moved} moved to ${elsewhere}/`,
    });
    expect(asked).toEqual([]);
  });
});

describe("createExportClient on a redirect it cannot explain", () => {
  // TEST_SCENARIO: the export is answered with a redirect inside this server's own origin, which is no move the CLI can name. It fails by its status instead of printing a page from another path as this server's telemetry.
  it("refuses a relative redirect by its status", async () => {
    const client = createExportClient({
      host: "https://platform.example",
      getToken: async () => "tok",
      fetch: async () =>
        new Response(null, { status: 307, headers: { location: "/next" } }),
    });

    const outcome = await client.run({
      agentId: "agent-1",
      signal: "logs",
      sinceHours: 24,
    });

    expect(outcome).toEqual({
      kind: "failed",
      status: 307,
      reason: "redirect refused (HTTP 307)",
    });
  });

  // TEST_SCENARIO: the refused redirect's body is never read, so it is cancelled before the export fails, releasing the connection instead of holding it.
  it("cancels the redirect's body", async () => {
    let cancelled = false;
    const client = createExportClient({
      host: "https://platform.example",
      getToken: async () => "tok",
      fetch: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 307, headers: { location: "/next" } },
        ),
    });

    await client.run({ agentId: "agent-1", signal: "logs", sinceHours: 24 });

    expect(cancelled).toBe(true);
  });
});
