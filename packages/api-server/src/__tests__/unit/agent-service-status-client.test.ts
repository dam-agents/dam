// TEST_OVERVIEW: the api-server probes an Agent runtime's `/api/status` to read its idle state and background work. The client sends Accept-Encoding: identity, refuses redirects, accepts only a 200 with no Content-Encoding header, bounds the response body to 1 MiB during reading, decodes UTF-8 with TextDecoder, and fails on invalid, oversized, or stalled answers so the image updater treats them as not idle.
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

  // TEST_SCENARIO: a runtime replies with any non-200 status (including 205 with valid-looking JSON, 500, or a 307 redirect). The client rejects without following redirects.
  it.each([205, 500])(
    "rejects non-200 status %d even with an idle JSON body",
    async (status) => {
      await serve((_req, res) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end('{"idle":true}');
      });

      await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow(
        new RegExp(`returned ${status}`),
      );
    },
  );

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

  // TEST_SCENARIO: a runtime sends malformed JSON with a 200 status. The client rejects so the updater treats the agent as not idle.
  it("rejects malformed JSON", async () => {
    await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"idle":');
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });

  // TEST_SCENARIO: a runtime stalls without completing the response. The client times out at its deadline so the updater treats the agent as not idle.
  it("times out when the runtime stalls", async () => {
    await serve((_req, _res) => {
      // UNIT_BOUNDARY_DESCRIPTION: intentionally hold the connection open until the client's 3s deadline aborts it.
    });

    await expect(agentServiceIsIdle("agent-1", "agents")).rejects.toThrow();
  });
});
