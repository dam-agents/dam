import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileDownloadHandler } from "../../modules/file-download.js";

// TEST_OVERVIEW: A raw file download answers one file of the agent's home as the response body itself. A client that lost its connection gets the rest by range, and the whole file when it changed. A path that is no file, or that `files.read` refuses, is a 404 with a JSON body.
describe("raw file download", () => {
  let home: string;
  let server: http.Server;
  let base: string;
  let isBusy: () => boolean;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "file-download-"));
    const handler = createFileDownloadHandler(home, () => {});
    isBusy = handler.isBusy;
    server = http.createServer(
      (req, res) => void handler.handleFileDownload(req, res),
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/files/download`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(home, { recursive: true, force: true });
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}?${new URLSearchParams({ path })}`, { headers });

  it("sends the file whole, its rest by range, and whole again once it changed", async () => {
    writeFileSync(join(home, "data.bin"), "0123456789");
    const whole = await get("data.bin");
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-length")).toBe("10");
    expect(await whole.text()).toBe("0123456789");

    const etag = whole.headers.get("etag")!;
    const resume = { Range: "bytes=4-", "If-Range": etag };
    const rest = await get("data.bin", resume);
    expect(rest.status).toBe(206);
    expect(rest.headers.get("content-range")).toBe("bytes 4-9/10");
    expect(await rest.text()).toBe("456789");

    writeFileSync(join(home, "data.bin"), "changed since");
    const changed = await get("data.bin", resume);
    expect(changed.status).toBe(200);
    expect(await changed.text()).toBe("changed since");
  });

  it.each(["missing.txt", "folder", "../outside.txt", ".triggers/x", ""])(
    "answers 404 with a JSON body for %j",
    async (path) => {
      mkdirSync(join(home, "folder"));
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "file not found" });
    },
  );

  // TEST_SCENARIO: the idle checker must not hibernate the Agent while a client is still reading a large file, and must again once the client is gone.
  it("is busy until the client has the file or leaves", async () => {
    writeFileSync(join(home, "big.bin"), Buffer.alloc(32 * 1024 * 1024));
    const res = await get("big.bin");
    expect(isBusy()).toBe(true);
    await res.body!.cancel();
    await expect.poll(isBusy).toBe(false);
  });
});
