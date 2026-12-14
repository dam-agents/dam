// TEST_OVERVIEW: the api-server probes an Agent runtime's `/api/status` to read its idle state and background work. The client sends Accept-Encoding: identity, refuses redirects, accepts only a 200 with no Content-Encoding header, bounds the response body to 1 MiB during reading, decodes UTF-8 with TextDecoder, and fails on invalid, oversized, or stalled answers so the image updater treats them as not idle.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

const address = vi.hoisted(() => ({ port: 0 }));
vi.mock("../../modules/agents/infrastructure/k8s.js", () => ({
  agentServiceAddress: () => `127.0.0.1:${address.port}`,
}));

const { agentServiceIsIdle } =
  await import("../../modules/agents/infrastructure/agent-service-status-client.js");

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
  // TEST_SCENARIO: a runtime answers 200 with no Content-Encoding and a small idle JSON body (including with a leading UTF-8 BOM). The probe returns true.
  it("returns idle for a 200 identity status body", async () => {
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from('{"idle":true}'),
        ]),
      );
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).resolves.toBe(true);
  });

  // TEST_SCENARIO: a runtime ignores Accept-Encoding: identity and replies with Content-Encoding: gzip. The client cancels the body and rejects so the updater treats the agent as not idle.
  it("rejects a gzip-encoded status", async () => {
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

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /content-encoding/,
    );
    expect(seenAcceptEncoding).toBe("identity");
  });

  // TEST_SCENARIO: a runtime streams a valid JSON document past the 1 MiB limit. The client stops reading, cancels the stream, and rejects so the updater treats the agent as not idle.
  it("rejects a body larger than 1 MiB without reading it whole", async () => {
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

  // TEST_SCENARIO: a runtime replies with an unfinished 205 transfer carrying idle JSON. The client rejects on status and aborts so the peer sees the socket close before test teardown runs closeAllConnections().
  it("rejects an unfinished 205 and closes the peer connection", async () => {
    let resolvePeerClosed!: () => void;
    const peerClosed = new Promise<"closed">((resolve) => {
      resolvePeerClosed = () => resolve("closed");
    });
    await serve((_req, res) => {
      res.socket?.on("close", resolvePeerClosed);
      res.writeHead(205, { "transfer-encoding": "chunked" });
      res.flushHeaders();
      res.write('{"idle":true}');
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /returned 205/,
    );
    const closedBeforeTeardown = await Promise.race([
      peerClosed,
      new Promise<"still-open">((resolve) =>
        setTimeout(() => resolve("still-open"), 1_000),
      ),
    ]);
    expect(closedBeforeTeardown).toBe("closed");
  });

  // TEST_SCENARIO: a runtime replies with a 500 status even with an idle JSON body. The client rejects so the updater treats the agent as not idle.
  it("rejects non-200 status 500 even with an idle JSON body", async () => {
    await serve((_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end('{"idle":true}');
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
      /returned 500/,
    );
  });

  // TEST_SCENARIO: a runtime answers with a 307 redirect. The client refuses the redirect and never calls the target.
  it("refuses a redirect response", async () => {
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

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
    expect(targetHit).toBe(false);
  });

  // TEST_SCENARIO: a runtime answers 200 with an invalid UTF-8 byte inside another string alongside "idle":true. Fatal UTF-8 decoding rejects it so the updater treats the agent as not idle.
  it("rejects invalid UTF-8 bytes even alongside idle:true", async () => {
    const body = Buffer.concat([
      Buffer.from('{"idle":true,"note":"'),
      Buffer.from([0xff]),
      Buffer.from('"}'),
    ]);
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });

  // TEST_SCENARIO: a runtime sends a close-delimited 200 response with {"idle":true} (no Content-Length and not chunked) and then resets/closes the socket. The probe rejects close-delimited responses so a connection reset never reads as idle.
  it("rejects a close-delimited 200 response that closes or resets after idle JSON", async () => {
    const server = createNetServer((socket) => {
      socket.once("data", () => {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"idle":true}',
          () => {
            socket.resetAndDestroy();
          },
        );
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    address.port = (server.address() as AddressInfo).port;
    closers.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });

  // TEST_SCENARIO: a runtime sends malformed JSON with a 200 status. The client rejects so the updater treats the agent as not idle.
  it("rejects malformed JSON", async () => {
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"idle":');
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });

  // TEST_SCENARIO: a runtime stalls without sending headers. The client times out at its deadline so the updater treats the agent as not idle.
  it("times out when the runtime stalls before headers", async () => {
    await serve((_req, _res) => {
      // UNIT_BOUNDARY_DESCRIPTION: intentionally hold the connection open until the client's 3s deadline aborts it.
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });

  // TEST_SCENARIO: a runtime sends 200 headers and {"idle":true} bytes but never ends the body. The deadline covers the body read as well, so the probe rejects rather than hanging or returning idle.
  it("times out when the runtime stalls mid-body after 200 and idle JSON", async () => {
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.flushHeaders();
      res.write('{"idle":true}');
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });
});
