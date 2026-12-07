// TEST_OVERVIEW: the api-server probes an Agent runtime's `/api/status` to read its idle state and background work. Because the runtime answers from inside the guest, the client reads a raw HTTP response with identity encoding, rejects redirects, unexpected Content-Encoding and oversized bodies before reading or decompressing them, strips a UTF-8 BOM like JSON decoding expects, and fails on over-bound or unreadable answers so the image updater treats them as not idle.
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
): Promise<number> {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  address.port = port;
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return port;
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

  // TEST_SCENARIO: a runtime answers with a leading UTF-8 BOM before a small valid JSON status, which fetch's res.json() previously stripped. TextDecoder preserves that behaviour so an idle agent is still read as idle.
  it("strips a leading UTF-8 BOM before parsing JSON", async () => {
    const body = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('{"idle":true}'),
    ]);
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).resolves.toBe(true);
  });

  // TEST_SCENARIO: a runtime streams one valid JSON document far larger than the 1 MiB status limit without declaring Content-Length. The client stops reading past the limit and rejects with the size error rather than parsing or draining the whole stream.
  it("rejects a streamed valid JSON body past the limit without reading it whole", async () => {
    const prefix = Buffer.from('{"idle":true,"pad":"');
    const padChunk = Buffer.from("a".repeat(32 << 10));
    const suffix = Buffer.from('"}');
    let written = 0;
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const totalChunks = Math.floor((64 << 20) / padChunk.byteLength);
      let i = -1;
      const push = () => {
        while (i < totalChunks && !res.destroyed) {
          const piece = i === -1 ? prefix : padChunk;
          i++;
          written += piece.byteLength;
          if (!res.write(piece)) {
            res.once("drain", push);
            return;
          }
        }
        if (!res.destroyed) {
          written += suffix.byteLength;
          res.end(suffix);
        }
      };
      push();
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /exceeded 1048576 bytes/,
    );
    expect(written).toBeLessThan(8 << 20);
  });

  // TEST_SCENARIO: a runtime flushes headers declaring a Content-Length above the 1 MiB limit and withholds the body. The header guard rejects immediately with the size error rather than waiting for the body or the 3s deadline.
  it("rejects oversized Content-Length headers without waiting for the body", async () => {
    await serve((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(STATUS_BODY_LIMIT + 1024),
      });
      res.flushHeaders();
    });

    const start = Date.now();
    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /exceeded 1048576 bytes/,
    );
    expect(Date.now() - start).toBeLessThan(1_000);
  });

  // TEST_SCENARIO: a runtime answers with Content-Encoding: gzip (including a response whose headers flush and whose body is withheld, or a gzip-compressed idle:true). The client asks for identity encoding and destroys the raw response on headers without reading or decompressing it.
  it("requests identity encoding and rejects a gzip-encoded status on headers", async () => {
    let seenAcceptEncoding: string | undefined;
    await serve((req, res) => {
      seenAcceptEncoding = req.headers["accept-encoding"];
      res.writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "gzip",
      });
      res.flushHeaders();
    });

    const start = Date.now();
    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /content-encoding/,
    );
    expect(Date.now() - start).toBeLessThan(1_000);
    expect(seenAcceptEncoding).toBe("identity");

    const compressed = gzipSync(Buffer.from('{"idle":true}'));
    await serve((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "gzip",
      });
      res.end(compressed);
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /content-encoding/,
    );
  });

  // TEST_SCENARIO: a runtime answers with a 205 status and a streamed body larger than the 1 MiB limit. Raw wire-byte counting rejects it past the limit instead of silently discarding the body.
  it("bounds raw wire bytes even on a 205 response", async () => {
    const chunk = Buffer.from("a".repeat(32 << 10));
    let written = 0;
    await serve((_req, res) => {
      res.writeHead(205, { "transfer-encoding": "chunked" });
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
        if (!res.destroyed) res.end();
      };
      push();
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /exceeded 1048576 bytes/,
    );
    expect(written).toBeLessThan(8 << 20);
  });

  // TEST_SCENARIO: a runtime answers with a redirect to another address. The raw client refuses redirects and never calls the target address.
  it("does not follow a redirect from the runtime", async () => {
    let targetHit = false;
    const targetPort = await serve((_req, res) => {
      targetHit = true;
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"idle":true}');
    });
    await serve((_req, res) => {
      res.writeHead(307, {
        location: `http://127.0.0.1:${targetPort}/api/status`,
      });
      res.end();
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /returned 307/,
    );
    expect(targetHit).toBe(false);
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
