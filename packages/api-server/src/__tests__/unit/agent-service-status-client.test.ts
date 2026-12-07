// TEST_OVERVIEW: the api-server probes an Agent runtime's `/api/status` to read its idle state and background work. Because the runtime answers from inside the guest, the client requests identity encoding, rejects unexpected Content-Encoding, bounds the response body to 1 MiB, and fails on over-bound or unreadable answers so the image updater treats them as not idle.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

const address = vi.hoisted(() => ({ port: 0 }));
vi.mock("../../modules/agents/infrastructure/k8s.js", () => ({
  agentServiceAddress: () => `127.0.0.1:${address.port}`,
}));

const { agentServiceIsIdle } =
  await import("../../modules/agents/infrastructure/agent-service-status-client.js");

const STATUS_BODY_LIMIT = 1 << 20;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function serve(
  handle: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<void> {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address.port = (server.address() as AddressInfo).port;
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
}

describe("agent service status client", () => {
  // TEST_SCENARIO: a runtime answers within the 1 MiB limit, carrying large background work alongside idle:true; the probe reads the whole answer and returns true.
  it("reads a valid status carrying background work within the body limit", async () => {
    const body = JSON.stringify({
      idle: true,
      backgroundWork: [
        {
          sessionId: "sess-1",
          items: [{ id: "1", command: "x".repeat(256 << 10) }],
        },
      ],
    });
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).resolves.toBe(true);
  });

  // TEST_SCENARIO: a runtime streams a response far larger than the 1 MiB status limit without declaring Content-Length. The client stops reading past the limit and rejects so the updater treats the agent as not idle.
  it("rejects a streamed body past the limit without reading it whole", async () => {
    const chunk = Buffer.from(`{"idle":true,"pad":"` + " ".repeat(32 << 10));
    let written = 0;
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const totalChunks = Math.floor((64 << 20) / chunk.byteLength);
      let i = 0;
      const push = () => {
        while (i < totalChunks && !res.destroyed) {
          i++;
          written += chunk.byteLength;
          if (!res.write(chunk)) {
            res.once("drain", push);
            return;
          }
        }
        if (!res.destroyed) res.end(`"}`);
      };
      push();
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
    expect(written).toBeLessThan(8 << 20);
  });

  // TEST_SCENARIO: a runtime declares a Content-Length above the 1 MiB limit even with idle:true inside. The client rejects without reading the body.
  it("rejects a response whose declared Content-Length exceeds the limit", async () => {
    const payload = `{"idle":true,"pad":"${"x".repeat(STATUS_BODY_LIMIT + 1024)}"}`;
    await serve((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
      });
      res.end(payload);
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });

  // TEST_SCENARIO: a runtime answers with gzip-encoded idle:true. The client asks for identity encoding and rejects unexpected Content-Encoding instead of decompressing it.
  it("requests identity encoding and rejects a gzip-encoded status", async () => {
    let seenAcceptEncoding: string | undefined;
    const compressed = gzipSync(Buffer.from('{"idle":true}'));
    await serve((req, res) => {
      seenAcceptEncoding = req.headers["accept-encoding"];
      res.writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "gzip",
      });
      res.end(compressed);
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
    expect(seenAcceptEncoding).toBe("identity");
  });

  // TEST_SCENARIO: a runtime sends truncated JSON. The client rejects so the updater treats the unreadable answer as not idle.
  it("rejects an unreadable body", async () => {
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"idle":');
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });
});
