import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { create } from "tar";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractBundle } from "../../modules/import/extract.js";
import { createImportHandlers } from "../../modules/import/index.js";

// TEST_OVERVIEW: A bundled file import merges each top-level bundle entry into work/. Folders are merged recursively: files are added or replaced, existing files not in the bundle are kept.
describe("import finalize", () => {
  let root: string;
  let workDir: string;
  let server: http.Server;
  let url: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "import-finalize-"));
    workDir = join(root, "work");
    mkdirSync(join(workDir, "données", "sub dir"), { recursive: true });
    writeFileSync(join(workDir, "données", "sub dir", "old.txt"), "old");
    writeFileSync(join(workDir, "notes.txt"), "old notes");
    const { handleImport } = createImportHandlers(root, workDir, () => {});
    server = http.createServer((req, res) => void handleImport(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    await rm(root, { recursive: true, force: true });
  });

  async function post(files: Record<string, string>) {
    return postBytes(await tarBundle(files), "bundle.tar");
  }

  async function tarBundle(files: Record<string, string>): Promise<Buffer> {
    const src = await mkdtemp(join(root, "src-"));
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(src, path, ".."), { recursive: true });
      writeFileSync(join(src, path), content);
    }
    const tarPath = join(root, "bundle.tar");
    await create({ file: tarPath, cwd: src }, readdirSync(src));
    return readFile(tarPath);
  }

  async function postBytes(bytes: Uint8Array, filename: string) {
    const form = new FormData();
    form.set("bundle", new Blob([new Uint8Array(bytes)]), filename);
    const res = await fetch(url, {
      method: "POST",
      body: form,
    });
    return { status: res.status, body: await res.json() };
  }

  // TEST_SCENARIO: Uploading a folder with the same name merges the contents — new files are added, a same-named file replaces the existing one at any depth, existing files not in the bundle are kept, and a new entry leaves the others alone.
  it("merges folders and replaces same-named files, keeping the rest", async () => {
    writeFileSync(join(workDir, "données", "sub dir", "keep.txt"), "keep");
    const res = await post({
      "données/new.txt": "new",
      "données/sub dir/old.txt": "updated",
      "notes.txt": "new notes",
      "other/a.txt": "a",
    });
    expect(res.status).toBe(200);
    const read = (...p: string[]) => readFile(join(workDir, ...p), "utf8");
    expect(await read("données", "new.txt")).toBe("new");
    expect(await read("données", "sub dir", "old.txt")).toBe("updated");
    expect(await read("données", "sub dir", "keep.txt")).toBe("keep");
    expect(await read("notes.txt")).toBe("new notes");
    expect(await read("other", "a.txt")).toBe("a");
  });

  // TEST_SCENARIO: Directory collisions must reject the whole import before any workspace entry changes.
  it.each(["données", "données/sub dir"])(
    "refuses a file replacing directory %s without changing the workspace",
    async (path) => {
      mkdirSync(join(workDir, "z-empty"));
      const res = await post({
        "a-new.txt": "new",
        "notes.txt": "new notes",
        [path]: "now a file",
        "z-empty": "another collision",
      });
      expect(res.status).toBe(409);
      expect(res.body.error).toContain(path);
      expect(res.body.error).toContain("z-empty");
      expect(
        await readFile(join(workDir, "données", "sub dir", "old.txt"), "utf8"),
      ).toBe("old");
      expect(await readFile(join(workDir, "notes.txt"), "utf8")).toBe(
        "old notes",
      );
      expect(readdirSync(join(workDir, "z-empty"))).toEqual([]);
      expect(existsSync(join(workDir, "a-new.txt"))).toBe(false);
      expect(
        readdirSync(root).some((name) => name.startsWith(".import-")),
      ).toBe(false);
      expect((await post({ "retry.txt": "retry" })).status).toBe(200);
    },
  );

  // TEST_SCENARIO: the CLI and the web app upload the bundle as gzip, so a gzipped bundle imports exactly like a plain one.
  it("imports a gzipped bundle", async () => {
    const res = await postGzip({ "données/new.txt": "new", "top.txt": "top" });
    expect(res.status).toBe(200);
    expect(res.body.filesWritten).toBe(2);
    expect(await readFile(join(workDir, "données", "new.txt"), "utf8")).toBe(
      "new",
    );
    expect(await readFile(join(workDir, "top.txt"), "utf8")).toBe("top");
  });

  // TEST_SCENARIO: the gzip trailer carries the CRC of the whole upload, and tar stops reading at the end of the archive; a trailer that is cut off by a chunk boundary must still be checked, so bytes after the archive end go through the decompressor instead of being discarded.
  it("refuses a bundle whose gzip trailer is corrupt", async () => {
    const tgz = await gzipBundle({ "a.txt": "a" });
    tgz[tgz.length - 5] ^= 0xff;
    const res = await postBytes(tgz, "bundle.tar.gz");
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("tar parse error");
    expect(existsSync(join(workDir, "a.txt"))).toBe(false);
  });

  // TEST_SCENARIO: a gzip stream that ends before its trailer is invalid, and the archive it carried is complete; the check at the end of the upload still refuses the bundle instead of committing it.
  it("refuses a bundle whose gzip trailer never arrives", async () => {
    const tgz = await gzipBundle({ "a.txt": "a" });
    const res = await postBytes(
      tgz.subarray(0, tgz.length - 8),
      "bundle.tar.gz",
    );
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("tar parse error");
    expect(existsSync(join(workDir, "a.txt"))).toBe(false);
  });

  // TEST_SCENARIO: an entry that leaves the staging dir is refused, and the import answers as soon as the upload is consumed; the import slot is held until the multipart part ends, so the rest of the bundle is read rather than left pending.
  it("refuses a traversal entry and answers without holding the import slot", async () => {
    const body = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const tar = Buffer.concat([
      tarHeader("../escape.txt", 1),
      Buffer.from("x"),
      Buffer.alloc(511),
      tarHeader("big.bin", body.length),
      body,
      Buffer.alloc((512 - (body.length % 512)) % 512),
      Buffer.alloc(1024),
    ]);
    const res = await postBytes(tar, "bundle.tar");
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("path traversal");
    expect(existsSync(join(root, "escape.txt"))).toBe(false);
    expect((await post({ "retry.txt": "retry" })).status).toBe(200);
  });

  // TEST_SCENARIO: a bundle that expands far past its compressed size is refused while it is read, so one small upload cannot fill the disk.
  it("refuses a bundle that expands far past its compressed size", async () => {
    const content = Buffer.alloc(8 * 1024 * 1024, 0);
    const tar = Buffer.concat([
      tarHeader("big.bin", content.length),
      content,
      Buffer.alloc(1024),
    ]);
    const res = await postBytes(gzipSync(tar, { level: 9 }), "bundle.tar.gz");
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("max decompression ratio exceeded");
  });

  // TEST_SCENARIO: gzip inside gzip would let one upload expand once per layer, and the archive's second layer is refused before anything is written.
  it("refuses a bundle that is compressed more than once", async () => {
    const res = await postBytes(
      gzipSync(await gzipBundle({ "a.txt": "a" })),
      "bundle.tar.gz",
    );
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("compressed more than once");
    expect(existsSync(join(workDir, "a.txt"))).toBe(false);
  });

  // TEST_SCENARIO: tar 7 read a zstd bundle by its signature, so a zstd upload still imports; the same single decode and the same single layer rule apply.
  it("imports a zstd-compressed bundle", async () => {
    const res = await postBytes(
      zstdCompressSync(await tarBundle({ "données/new.txt": "new" })),
      "bundle.tar.zst",
    );
    expect(res.status).toBe(200);
    expect(await readFile(join(workDir, "données", "new.txt"), "utf8")).toBe(
      "new",
    );
  });

  // TEST_SCENARIO: a zstd frame that ends before its end marker is incomplete, and the archive it carried may be whole; the check at the end of the upload still refuses the bundle.
  it("refuses a bundle whose zstd frame is truncated", async () => {
    const zst = zstdCompressSync(await tarBundle({ "a.txt": "a" }));
    const res = await postBytes(
      zst.subarray(0, zst.length - 3),
      "bundle.tar.zst",
    );
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("tar parse error");
    expect(existsSync(join(workDir, "a.txt"))).toBe(false);
  });

  // TEST_SCENARIO: a bundle can carry padding after its gzip member, and the archive is whole; the import succeeds, the rest of the part is read to its end, and the next import is not blocked behind it.
  it("imports a gzip bundle with padding after its member", async () => {
    const padded = Buffer.concat([
      await gzipBundle({ "pad.txt": "pad" }),
      Buffer.alloc(8 * 1024 * 1024, 0),
    ]);
    const res = await postBytes(padded, "bundle.tar.gz");
    expect(res.status).toBe(200);
    expect(await readFile(join(workDir, "pad.txt"), "utf8")).toBe("pad");
    expect((await post({ "next.txt": "next" })).status).toBe(200);
  });

  // TEST_SCENARIO: a compressed layer inside a compressed layer expands once per layer, and the decoder can emit the inner signature a byte at a time; the first bytes are held until the signature is complete, so a split signature is still refused before tar sees a byte.
  it("refuses a nested gzip layer that straddles decoded chunks", async () => {
    const staging = await mkdtemp(join(root, "staging-"));
    const nested = gzipSync(gzipSync(await tarBundle({ "a.txt": "a" })));
    const stream = Readable.from(
      (function* () {
        for (const byte of nested) yield Buffer.from([byte]);
      })(),
    );
    const result = await extractBundle(stream, staging);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: "TarParseError",
        detail: "bundle is compressed more than once",
      },
    });
    expect(readdirSync(staging)).toEqual([]);
  });

  async function gzipBundle(files: Record<string, string>): Promise<Buffer> {
    return gzipSync(await tarBundle(files));
  }

  async function postGzip(files: Record<string, string>) {
    return postBytes(await gzipBundle(files), "bundle.tar.gz");
  }
});

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")} `, 124, "ascii");
  header.write(`00000000000 `, 136, "ascii");
  header.write(" ".repeat(8), 148, "ascii");
  header.write("0", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}
