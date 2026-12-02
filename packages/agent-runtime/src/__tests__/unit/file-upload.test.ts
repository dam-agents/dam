import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HomeVolume } from "agent-runtime-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileUploadHandler } from "../../modules/file-upload.js";

// TEST_OVERVIEW: A raw file upload writes the request body, as it is, to one path in the agent's home. It refuses a bad path, a missing length, a file over the cap, a file larger than the free disk and an existing file without overwrite, all before it reads the body, and a body cut short writes nothing.
describe("raw file upload", () => {
  let home: string;
  let server: http.Server;
  let base: string;
  let freeBytes: number | null;
  let isBusy: () => boolean;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "file-upload-"));
    freeBytes = null;
    const handler = createFileUploadHandler(home, () => {}, {
      maxBytes: 1024,
      volume: async (): Promise<HomeVolume | null> =>
        freeBytes === null
          ? null
          : { freeBytes, totalBytes: freeBytes * 2, full: false },
    });
    isBusy = handler.isBusy;
    server = http.createServer(
      (req, res) => void handler.handleFileUpload(req, res),
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/files/upload`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    await rm(home, { recursive: true, force: true });
  });

  async function put(
    path: string,
    body: Uint8Array<ArrayBuffer>,
    overwrite = false,
  ) {
    const query = new URLSearchParams({ path });
    if (overwrite) query.set("overwrite", "1");
    const res = await fetch(`${base}?${query}`, { method: "PUT", body });
    return { status: res.status, body: await res.json() };
  }

  function stagingLeft(): string[] {
    return readdirSync(home).filter((n) => n.startsWith(".import-staging-"));
  }

  // TEST_SCENARIO: a binary file arrives byte for byte at its path, its folders made on the way, and the answer names the absolute path the agent is told about; no staging stays behind.
  it("writes the body to the path, making its folders", async () => {
    const bytes = new Uint8Array([0, 1, 2, 255, 0, 10]);
    const res = await put(".uploads/s1/abc-clip.mp4", bytes);
    expect(res.status).toBe(200);
    const abs = join(home, ".uploads", "s1", "abc-clip.mp4");
    expect(res.body.absolutePath).toBe(abs);
    expect(new Uint8Array(await readFile(abs))).toEqual(bytes);
    expect(stagingLeft()).toEqual([]);
  });

  // TEST_SCENARIO: an existing file is kept unless the caller asks to overwrite it, so the Files panel can ask the person first.
  it("refuses an existing file without overwrite and replaces it with", async () => {
    writeFileSync(join(home, "notes.txt"), "old");
    const refused = await put("notes.txt", new TextEncoder().encode("new"));
    expect(refused.status).toBe(409);
    expect(await readFile(join(home, "notes.txt"), "utf8")).toBe("old");
    const replaced = await put(
      "notes.txt",
      new TextEncoder().encode("new"),
      true,
    );
    expect(replaced.status).toBe(200);
    expect(await readFile(join(home, "notes.txt"), "utf8")).toBe("new");
  });

  // TEST_SCENARIO: a file over the cap is refused with the limit in the message, and nothing is written.
  it("refuses a file over the cap", async () => {
    const res = await put("big.bin", new Uint8Array(1025));
    expect(res.status).toBe(413);
    expect(res.body.error).toContain("1024 bytes");
    expect(existsSync(join(home, "big.bin"))).toBe(false);
  });

  // TEST_SCENARIO: a file larger than the home volume has free is refused before any byte is written, so a large upload never fills the agent's disk.
  it("refuses a file larger than the free disk", async () => {
    freeBytes = 10;
    const res = await put("clip.mp4", new Uint8Array(11));
    expect(res.status).toBe(507);
    expect(res.body.error).toContain("10 bytes free");
    expect(existsSync(join(home, "clip.mp4"))).toBe(false);
    expect(stagingLeft()).toEqual([]);
  });

  // TEST_SCENARIO: a path that leaves the home, names a reserved entry or is empty is refused, the same paths the tRPC upload refuses.
  it.each(["../outside.txt", ".triggers/x", "a//b", ""])(
    "refuses the path %j",
    async (path) => {
      const res = await put(path, new Uint8Array(1));
      expect(res.status).toBe(403);
    },
  );

  // TEST_SCENARIO: a body that ends before its Content-Length — the browser tab closed mid-upload — leaves no file at the path and no staging behind.
  it("writes nothing when the body is cut short", async () => {
    mkdirSync(join(home, "work"));
    const url = new URL(`${base}?path=work/clip.mp4`);
    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          host: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: "PUT",
          headers: { "Content-Length": "100" },
        },
        () => {},
      );
      req.on("error", () => resolve());
      req.write(new Uint8Array(10), () => {
        setTimeout(() => {
          req.destroy();
          resolve();
        }, 50);
      });
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(join(home, "work", "clip.mp4"))).toBe(false);
    expect(stagingLeft()).toEqual([]);
  });

  // TEST_SCENARIO: while a body is still arriving the runtime reports itself busy, so the idle checker does not hibernate the Agent in the middle of a long upload; once the file is written it is idle again.
  it("is busy while a body arrives", async () => {
    const url = new URL(`${base}?path=clip.mp4`);
    expect(isBusy()).toBe(false);
    const done = new Promise<number>((resolve) => {
      const req = http.request(
        {
          host: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: "PUT",
          headers: { "Content-Length": "20" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.write(new Uint8Array(10), () => {
        setTimeout(() => {
          expect(isBusy()).toBe(true);
          req.end(new Uint8Array(10));
        }, 50);
      });
    });
    expect(await done).toBe(200);
    expect(isBusy()).toBe(false);
  });
});
