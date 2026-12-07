import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as tar from "tar";
import { hashSkillDir, parseFrontmatter } from "agent-runtime-api/skill-tree";
import {
  PublicArchiveNotFoundError,
  PublicArchiveTooLargeError,
  readPublicGithubSkillFile,
  scanPublicGithubArchive,
} from "../../modules/skills/infrastructure/public-archive-scanner.js";

vi.mock("tar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("tar")>();
  return { ...actual, x: vi.fn(actual.x) };
});

describe("parseFrontmatter", () => {
  it("reads plain scalars", () => {
    expect(
      parseFrontmatter("---\nname: adr\ndescription: ADRs\n---\nbody"),
    ).toEqual({
      name: "adr",
      description: "ADRs",
    });
  });

  it("joins folded (>) block scalars with spaces", () => {
    const content = [
      "---",
      "description: >",
      "  line one",
      "  line two",
      "name: x",
      "---",
    ].join("\n");
    expect(parseFrontmatter(content)).toEqual({
      name: "x",
      description: "line one line two",
    });
  });
});

describe("hashSkillDir", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "apiserver-hash-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("produces stable hex digest depending on contents", async () => {
    await fs.writeFile(path.join(dir, "SKILL.md"), "v1");
    const a = await hashSkillDir(dir);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    await fs.writeFile(path.join(dir, "SKILL.md"), "v1");
    expect(await hashSkillDir(dir)).toBe(a);
    await fs.writeFile(path.join(dir, "SKILL.md"), "v2");
    expect(await hashSkillDir(dir)).not.toBe(a);
  });
});

describe("scanPublicGithubArchive", () => {
  const fetchMock = vi.fn();
  let fixtureRoot: string;

  beforeEach(async () => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "apiserver-scan-"));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(fixtureRoot, { recursive: true, force: true });
  });

  async function makeTarball(
    rootName: string,
    files: Record<string, string>,
  ): Promise<Buffer> {
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(root, { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
    }
    const tgz = path.join(fixtureRoot, `${rootName}.tgz`);
    const res = spawnSync("tar", ["-czf", tgz, "-C", fixtureRoot, rootName]);
    if (res.status !== 0) throw new Error(res.stderr?.toString());
    return fs.readFile(tgz);
  }

  function makeResponse(
    body: Buffer,
    finalUrl: string,
    status = 200,
  ): Response {
    const res = new Response(new Uint8Array(body), { status });
    Object.defineProperty(res, "url", { value: finalUrl });
    return res;
  }

  it("walks tarball, parses frontmatter, extracts HEAD SHA from redirect URL, computes contentHash", async () => {
    const sha = "e94e714a8c27b0196448e018935dabbb38c3bdf8";
    const tarball = await makeTarball("acme-tools-e94e714", {
      "skills/pdf/SKILL.md":
        "---\nname: pdf\ndescription: Work with PDFs\n---\nbody",
      "skills/docx/SKILL.md":
        "---\nname: docx\ndescription: Word docs\n---\nbody",
      "README.md": "# ignored",
    });

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        tarball,
        `https://codeload.github.com/acme/tools/tar.gz/${sha}`,
      ),
    );

    const skills = await scanPublicGithubArchive(
      "https://github.com/acme/tools",
    );

    expect(
      skills.map((s) => ({
        name: s.name,
        description: s.description,
        version: s.version,
      })),
    ).toEqual([
      { name: "docx", description: "Word docs", version: sha },
      { name: "pdf", description: "Work with PDFs", version: sha },
    ]);
    expect(skills[0].contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(skills[1].contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(skills[0].contentHash).not.toBe(skills[1].contentHash);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://github.com/acme/tools/archive/HEAD.tar.gz",
    );
  });

  it("throws PublicArchiveNotFoundError on 404 so the caller can fall back to authenticated path", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Not Found", { status: 404 }));
    await expect(
      scanPublicGithubArchive("https://github.com/acme/private"),
    ).rejects.toBeInstanceOf(PublicArchiveNotFoundError);
  });

  it("returns empty list for empty repos (200 HTML, no SHA redirect)", async () => {
    const archiveUrl = "https://github.com/acme/empty/archive/HEAD.tar.gz";
    const htmlRes = new Response("<html>empty repo</html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    Object.defineProperty(htmlRes, "url", { value: archiveUrl });
    fetchMock.mockResolvedValueOnce(htmlRes);
    await expect(
      scanPublicGithubArchive("https://github.com/acme/empty"),
    ).resolves.toEqual([]);
  });

  it("rejects non-GitHub URLs without fetching", async () => {
    await expect(
      scanPublicGithubArchive("https://gitlab.com/foo/bar"),
    ).rejects.toThrow(/only GitHub/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("scans an explicit subPath exclusively, ignoring the standard source roots", async () => {
    const sha = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0";
    const tarball = await makeTarball("acme-mono-a1b2c3d", {
      "skills/root-skill/SKILL.md": "---\nname: root-skill\n---\nbody",
      "packages/tools/skills/sub-skill/SKILL.md":
        "---\nname: sub-skill\ndescription: From a subdir\n---\nbody",
    });
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        tarball,
        `https://codeload.github.com/acme/mono/tar.gz/${sha}`,
      ),
    );

    const skills = await scanPublicGithubArchive(
      "https://github.com/acme/mono",
      "packages/tools/skills",
    );

    expect(skills.map((s) => s.name)).toEqual(["sub-skill"]);
  });

  // TEST_SCENARIO: the source path names a skill's own directory — what a shared link to a skill folder resolves to. The directory is the skill itself, not a parent of skills.
  it("scans a subPath that is itself a skill directory", async () => {
    const sha = "c1c2c3c4c5c6c7c8c9c0d1d2d3d4d5d6d7d8d9d0";
    const tarball = await makeTarball("acme-mono-c1c2c3c", {
      "skills/html-deck/SKILL.md":
        "---\nname: html-deck\ndescription: Decks\n---\nbody",
      "skills/other/SKILL.md": "---\nname: other\n---\nbody",
    });
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        tarball,
        `https://codeload.github.com/acme/mono/tar.gz/${sha}`,
      ),
    );

    const skills = await scanPublicGithubArchive(
      "https://github.com/acme/mono",
      "skills/html-deck",
    );

    expect(skills.map((s) => ({ name: s.name, dir: s.dir }))).toEqual([
      { name: "html-deck", dir: "skills/html-deck" },
    ]);
  });

  // TEST_SCENARIO: the same path is a skill and a parent of skills — both were reachable before the path could name a skill, so neither may be lost.
  it("scans a subPath that is a skill and a parent of skills", async () => {
    const sha = "d1d2d3d4d5d6d7d8d9d0e1e2e3e4e5e6e7e8e9e0";
    const tarball = await makeTarball("acme-mono-d1d2d3d", {
      "skills/bundle/SKILL.md": "---\nname: bundle\n---\nbody",
      "skills/bundle/inner/SKILL.md": "---\nname: inner\n---\nbody",
    });
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        tarball,
        `https://codeload.github.com/acme/mono/tar.gz/${sha}`,
      ),
    );

    const skills = await scanPublicGithubArchive(
      "https://github.com/acme/mono",
      "skills/bundle",
    );

    expect(skills.map((s) => s.dir).sort()).toEqual([
      "skills/bundle",
      "skills/bundle/inner",
    ]);
  });

  it("rejects a traversal subPath", async () => {
    const sha = "b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1";
    const tarball = await makeTarball("acme-mono-b0a9f8e", {
      "skills/ok/SKILL.md": "---\nname: ok\n---\nbody",
    });
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        tarball,
        `https://codeload.github.com/acme/mono/tar.gz/${sha}`,
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/mono", "../../etc"),
    ).rejects.toThrow(/path rejected/);
  });

  // TEST_SCENARIO: the archive download is read as it arrives and refused past the cap, so a body of any size costs the cap and no more; the read stops instead of buffering the whole answer.
  it("stops an archive download that passes the size cap", async () => {
    const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
    const chunk = new Uint8Array(1024 * 1024);
    let produced = 0;
    for (const declared of [5 * MAX_TARBALL_BYTES, undefined]) {
      produced = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          produced += chunk.byteLength;
          if (produced > 4 * MAX_TARBALL_BYTES) controller.close();
          else controller.enqueue(chunk);
        },
      });
      const res = new Response(body, {
        headers:
          declared === undefined ? {} : { "content-length": String(declared) },
      });
      Object.defineProperty(res, "url", {
        value:
          "https://codeload.github.com/acme/big/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      });
      fetchMock.mockResolvedValueOnce(res);

      const err = await scanPublicGithubArchive(
        "https://github.com/acme/big",
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PublicArchiveTooLargeError);
      expect((err as Error).message).toMatch(
        /tarball too large: more than 52428800 bytes/,
      );
      expect(produced).toBeLessThan(4 * MAX_TARBALL_BYTES);
    }
  });

  // TEST_SCENARIO: an archive with more entries than the cap is refused before it unpacks them, so one small tarball cannot fill the disk with files.
  it("refuses an archive with more entries than the cap", async () => {
    const cap = 5;
    const tarball = await gunzipTar(
      Array.from({ length: cap + 1 }, (_, i) => tarEntry(`f${i}`, 0)),
    );
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        tarball,
        "https://codeload.github.com/acme/many/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive(
        "https://github.com/acme/many",
        undefined,
        "HEAD",
        cap,
      ),
    ).rejects.toThrow(/more than 5 entries/);
  });

  // TEST_SCENARIO: with no cap passed, the entry filter admits the 20,000th entry and refuses the 20,001st, so the production default is 20,000 (the unpack is stubbed to keep the test fast).
  it("caps entries at 20,000 by default", async () => {
    let admitted = 0;
    vi.mocked(tar.x).mockImplementationOnce((async (opts: {
      filter: (path: string, entry: { size: number }) => boolean;
    }) => {
      for (let i = 0; i < 20_001; i++)
        if (opts.filter(`f${i}`, { size: 0 })) admitted += 1;
    }) as never);
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await gunzipTar([tarEntry("f0", 0)]),
        "https://codeload.github.com/acme/many/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );
    await expect(
      scanPublicGithubArchive("https://github.com/acme/many"),
    ).rejects.toThrow(/more than 20000 entries/);
    expect(admitted).toBe(20_000);
  });

  // TEST_SCENARIO: a SKILL.md that is a symlink or a hardlink reads bytes of another file, so a bounded archive could name the same bytes as many times as it has manifests; such a manifest is refused instead.
  it("refuses a SKILL.md that is a link", async () => {
    const rootName = "acme-link-e94e714";
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(path.join(root, "skills/linked"), { recursive: true });
    await fs.writeFile(
      path.join(root, "shared.md"),
      "---\nname: shared\n---\nbody",
    );
    await fs.symlink(
      "../../shared.md",
      path.join(root, "skills/linked/SKILL.md"),
    );
    const tgz = path.join(fixtureRoot, `${rootName}.tgz`);
    const tarred = spawnSync("tar", ["-czf", tgz, "-C", fixtureRoot, rootName]);
    if (tarred.status !== 0) throw new Error(tarred.stderr?.toString());

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await fs.readFile(tgz),
        "https://codeload.github.com/acme/link/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/link"),
    ).rejects.toThrow(/SKILL.md is not a file of its own: skills\/linked/);
  });

  // TEST_SCENARIO: a manifest is read whole to report its name, so an archive of many largest-allowed manifests would make the scan hold more bytes than it unpacked; their declared sizes are counted and the source is refused past the total.
  it("refuses manifests whose total passes the read budget", async () => {
    vi.mocked(tar.x).mockImplementationOnce((async (opts: { cwd: string }) => {
      const root = path.join(opts.cwd, "acme-many-manifests-e94e714");
      for (let i = 0; i < 65; i++) {
        const dir = path.join(root, "skills", `s${i}`);
        await fs.mkdir(dir, { recursive: true });
        const manifest = path.join(dir, "SKILL.md");
        await fs.writeFile(manifest, `---\nname: s${i}\n---\n`);
        await fs.truncate(manifest, 1024 * 1024);
      }
    }) as never);
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await gunzipTar([tarEntry("f0", 0)]),
        "https://codeload.github.com/acme/many-manifests/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/many-manifests"),
    ).rejects.toThrow(/SKILL.md files too large in total: more than 67108864/);
  });

  // TEST_SCENARIO: an archive whose entries add up to more than the unpacked cap is refused from their declared sizes, before the bytes are written.
  it("refuses an archive that unpacks past the size cap", async () => {
    const rootName = "acme-blob-e94e714";
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(root, { recursive: true });
    const big = path.join(root, "big.bin");
    await fs.writeFile(big, "");
    await fs.truncate(big, 4 * 50 * 1024 * 1024 + 1);
    const tgz = path.join(fixtureRoot, `${rootName}.tgz`);
    const tarred = spawnSync("tar", ["-czf", tgz, "-C", fixtureRoot, rootName]);
    if (tarred.status !== 0) throw new Error(tarred.stderr?.toString());

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await fs.readFile(tgz),
        "https://codeload.github.com/acme/blob/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/blob"),
    ).rejects.toThrow(/expands to more than 209715200 bytes/);
  });
});

describe("readPublicGithubSkillFile", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  // TEST_SCENARIO: a file read is capped as it arrives, so a large SKILL.md cannot be buffered whole before it is refused.
  it("stops a SKILL.md that passes the size cap", async () => {
    const chunk = new Uint8Array(512 * 1024);
    let produced = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        produced += chunk.byteLength;
        if (produced > 4 * 1024 * 1024) controller.close();
        else controller.enqueue(chunk);
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body));

    await expect(
      readPublicGithubSkillFile(
        "https://github.com/acme/tools",
        "e94e714a8c27b0196448e018935dabbb38c3bdf8",
        "skills/pdf",
      ),
    ).rejects.toThrow(/SKILL.md too large: more than 1048576 bytes/);
    expect(produced).toBeLessThan(4 * 1024 * 1024);
  });
});

function tarEntry(name: string, size: number): Buffer {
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

async function gunzipTar(entries: Buffer[]): Promise<Buffer> {
  const { gzipSync } = await import("node:zlib");
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}
