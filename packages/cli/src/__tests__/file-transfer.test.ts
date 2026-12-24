// TEST_OVERVIEW: The CLI moves a file as the bytes themselves. A download whose connection breaks goes on from where it stopped, and stops when the file changed meanwhile. A server or agent from before raw transfers makes both directions answer false, so the command can use the old way.
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createFileTransfer } from "../modules/file/infrastructure/transfer.js";
import { createServerFetch } from "../modules/shared/trpc/trpc-client.js";

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

async function transferWith(server: RequestListener) {
  const http = createServer(server);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  closers.push(() => {
    http.closeAllConnections();
    http.close();
  });
  return createFileTransfer({
    agentId: "a1",
    resumeDelayMs: 1,
    request: createServerFetch({
      host: `http://127.0.0.1:${String((http.address() as AddressInfo).port)}`,
      tokenProvider: {
        getValidAccessToken: async () => ({ ok: true, value: "t" }),
      } as never,
    }),
  });
}

function memorySink() {
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _enc, done) {
      chunks.push(chunk);
      done();
    },
  });
  return { sink, text: () => Buffer.concat(chunks).toString() };
}

const cutAfter =
  (first: string, rest: RequestListener): RequestListener =>
  (req, res) => {
    if (req.headers.range) return rest(req, res);
    res.writeHead(200, { "content-length": 10, etag: '"v1"' });
    res.write(first, () => setTimeout(() => res.destroy(), 20));
  };

describe("CLI file transfer", () => {
  it("resumes a download whose connection broke", async () => {
    const transfer = await transferWith(
      cutAfter("0123", (req, res) => {
        expect(req.headers["if-range"]).toBe('"v1"');
        expect(req.headers.range).toBe("bytes=4-");
        res.writeHead(206).end("456789");
      }),
    );
    const { sink, text } = memorySink();
    expect(await transfer.download("a.bin", () => sink)).toBe(true);
    expect(text()).toBe("0123456789");
  });

  it("stops when the file changed while it was downloading", async () => {
    const transfer = await transferWith(
      cutAfter("0123", (_req, res) => void res.writeHead(200).end("other")),
    );
    await expect(
      transfer.download("a.bin", () => memorySink().sink),
    ).rejects.toThrow("changed on the agent");
  });

  it("answers false when the other side predates raw transfers", async () => {
    const transfer = await transferWith((_req, res) =>
      res.writeHead(404).end(),
    );
    expect(await transfer.download("a.bin", () => memorySink().sink)).toBe(
      false,
    );
    expect(await transfer.upload("a.bin", new Blob(["x"]), false)).toBe(false);
  });
});
