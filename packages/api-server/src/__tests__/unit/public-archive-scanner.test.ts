import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as tar from "tar";
import { hashSkillDir, parseFrontmatter } from "agent-runtime-api/skill-tree";
import {
  PublicArchiveLinkError,
  PublicArchiveNotFoundError,
  PublicArchiveTooLargeError,
  readPublicGithubSkillFile,
  scanPublicGithubArchive,
} from "../../modules/skills/infrastructure/public-archive-scanner.js";

vi.mock("tar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("tar")>();
  return { ...actual, x: vi.fn(actual.x) };
});

vi.mock("agent-runtime-api/skill-tree", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("agent-runtime-api/skill-tree")>();
  return { ...actual, hashSkillDir: vi.fn(actual.hashSkillDir) };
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

  // TEST_SCENARIO: a skill's content hash is stored on every installed ref and compared against drift, so the digest of a directory must not change when the hash reads each file in chunks instead of whole; the expected value comes from the whole-file hash.
  it("keeps the whole-file digest", async () => {
    await fs.writeFile(path.join(dir, "empty.txt"), "");
    await fs.writeFile(path.join(dir, "big.bin"), "x".repeat(70 * 1024));

    expect(await hashSkillDir(dir)).toBe(
      "729e0e2b47b996f8614927dc43c6c951f5271613cd45e1aac105453937c425de",
    );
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
    return tarballOf(rootName);
  }

  async function tarballOf(rootName: string): Promise<Buffer> {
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

  // TEST_SCENARIO: a SKILL.md that is a symbolic link reads bytes of another file; such a manifest is refused instead of read.
  it("refuses a SKILL.md that is a symbolic link", async () => {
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

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await tarballOf(rootName),
        "https://codeload.github.com/acme/link/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/link"),
    ).rejects.toThrow(/SKILL.md is a symbolic link: skills\/linked/);
  });

  // TEST_SCENARIO: a symbolic link whose target is not in the archive resolves to nothing, so a discovery that reads through links would find no skill and import nothing from the source; the scanner reads the entry itself and refuses the source.
  it("refuses a SKILL.md that is a dangling symbolic link", async () => {
    const rootName = "acme-dangling-e94e714";
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(path.join(root, "skills/linked"), { recursive: true });
    await fs.symlink(
      "../../gone.md",
      path.join(root, "skills/linked/SKILL.md"),
    );

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await tarballOf(rootName),
        "https://codeload.github.com/acme/dangling/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/dangling"),
    ).rejects.toThrow(/SKILL.md is a symbolic link: skills\/linked/);
  });

  // TEST_SCENARIO: a directory named SKILL.md is no link, and reading it as a manifest fails; the scanner names that as a repository it cannot read rather than blaming a link.
  it("refuses a directory named SKILL.md", async () => {
    const rootName = "acme-dir-manifest-e94e714";
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(path.join(root, "skills/bad/SKILL.md"), {
      recursive: true,
    });

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await tarballOf(rootName),
        "https://codeload.github.com/acme/dir-manifest/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    const err = await scanPublicGithubArchive(
      "https://github.com/acme/dir-manifest",
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(
      /SKILL.md is not a regular file: skills\/bad/,
    );
    expect(err).not.toBeInstanceOf(PublicArchiveLinkError);
  });

  // TEST_SCENARIO: after the first hard link refuses the archive, later entries of the same archive are not unpacked either, so nothing is written for a source that is refused.
  it("unpacks nothing after a refused hard link", async () => {
    const admitted: string[] = [];
    vi.mocked(tar.x).mockImplementationOnce((async (opts: {
      filter: (
        entryPath: string,
        entry: { type: string; size: number },
      ) => boolean;
    }) => {
      for (const [entryPath, type] of [
        ["acme/linked.md", "Link"],
        ["acme/skills/a/SKILL.md", "File"],
      ] as const)
        if (opts.filter(entryPath, { type, size: 10 }))
          admitted.push(entryPath);
    }) as never);
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await gunzipTar([tarEntry("f0", 0)]),
        "https://codeload.github.com/acme/after-link/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/after-link"),
    ).rejects.toThrow(/tarball has a hard link: acme\/linked.md/);
    expect(admitted).toEqual([]);
  });

  // TEST_SCENARIO: a hard-linked manifest names the bytes of another file, so reading it costs no unpacked bytes of its own; the extractor is told to write no hard link at all.
  it("refuses an archive whose SKILL.md is a hard link", async () => {
    const rootName = "acme-hardlink-e94e714";
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(path.join(root, "skills/linked"), { recursive: true });
    const shared = path.join(root, "shared.md");
    await fs.writeFile(shared, "---\nname: shared\n---\nbody");
    await fs.link(shared, path.join(root, "skills/linked/SKILL.md"));

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await tarballOf(rootName),
        "https://codeload.github.com/acme/hardlink/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/hardlink"),
    ).rejects.toThrow(/tarball has a hard link/);
  });

  // TEST_SCENARIO: any hard link in the archive costs one write and reads twice, wherever it sits, so one anywhere in the tree refuses the source.
  it("refuses a hard link outside the skills", async () => {
    const rootName = "acme-hardlink-tree-e94e714";
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(path.join(root, "skills/ok"), { recursive: true });
    await fs.mkdir(path.join(root, "data"), { recursive: true });
    await fs.writeFile(
      path.join(root, "skills/ok/SKILL.md"),
      "---\nname: ok\n---\nbody",
    );
    const first = path.join(root, "data/a.bin");
    await fs.writeFile(first, "x".repeat(64));
    await fs.link(first, path.join(root, "data/b.bin"));

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await tarballOf(rootName),
        "https://codeload.github.com/acme/hardlink-tree/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive("https://github.com/acme/hardlink-tree"),
    ).rejects.toThrow(/tarball has a hard link/);
  });

  // TEST_SCENARIO: every manifest is checked before the first hash, so a linked manifest is named even when an earlier skill's files would have spent the whole read budget.
  it("refuses a linked manifest before it hashes a skill", async () => {
    const rootName = "acme-linked-late-e94e714";
    const root = path.join(fixtureRoot, rootName);
    await fs.mkdir(path.join(root, "skills/a-big"), { recursive: true });
    await fs.mkdir(path.join(root, "skills/z-linked"), { recursive: true });
    await fs.writeFile(
      path.join(root, "skills/a-big/SKILL.md"),
      "---\nname: a-big\n---\nbody",
    );
    await fs.writeFile(
      path.join(root, "skills/a-big/blob.bin"),
      "x".repeat(400),
    );
    await fs.writeFile(path.join(root, "shared.md"), "---\nname: shared\n");
    await fs.symlink(
      "../../shared.md",
      path.join(root, "skills/z-linked/SKILL.md"),
    );

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await tarballOf(rootName),
        "https://codeload.github.com/acme/linked-late/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive(
        "https://github.com/acme/linked-late",
        undefined,
        "HEAD",
        20_000,
        300,
      ),
    ).rejects.toThrow(/SKILL.md is a symbolic link: skills\/z-linked/);
  });

  // TEST_SCENARIO: a source path that is both a skill and a parent of skills hashes the child's files twice; every byte the hash pass reads is charged, so a second pass over the same files refuses the source.
  it("charges the hash pass against the read budget", async () => {
    const rootName = "acme-nested-e94e714";
    const root = path.join(fixtureRoot, rootName);
    for (const dir of ["skills/bundle", "skills/bundle/inner"])
      await fs.mkdir(path.join(root, dir), { recursive: true });
    await fs.writeFile(
      path.join(root, "skills/bundle/SKILL.md"),
      "---\nname: bundle\n---\nbody",
    );
    await fs.writeFile(
      path.join(root, "skills/bundle/blob.bin"),
      "x".repeat(500),
    );
    await fs.writeFile(
      path.join(root, "skills/bundle/inner/SKILL.md"),
      "---\nname: inner\n---\nbody",
    );
    await fs.writeFile(
      path.join(root, "skills/bundle/inner/data.bin"),
      "x".repeat(400),
    );

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await tarballOf(rootName),
        "https://codeload.github.com/acme/nested/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    await expect(
      scanPublicGithubArchive(
        "https://github.com/acme/nested",
        "skills/bundle",
        "HEAD",
        20_000,
        1000,
      ),
    ).rejects.toThrow(/scan reads more than 1000 bytes/);
  });

  // TEST_SCENARIO: the scan holds one skill's files at a time, so a source of many skills costs no more memory on the server than its largest one; the second skill's hash waits for the first to finish.
  it("hashes one skill at a time", async () => {
    const tarball = await makeTarball("acme-two-e94e714", {
      "skills/a/SKILL.md": "---\nname: a\n---\nbody",
      "skills/b/SKILL.md": "---\nname: b\n---\nbody",
    });
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        tarball,
        "https://codeload.github.com/acme/two/tar.gz/e94e714a8c27b0196448e018935dabbb38c3bdf8",
      ),
    );

    let releaseFirst!: () => void;
    const firstHolds = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let started = 0;
    vi.mocked(hashSkillDir)
      .mockImplementationOnce(async () => {
        started += 1;
        await firstHolds;
        return "hash-a";
      })
      .mockImplementationOnce(async () => {
        started += 1;
        return "hash-b";
      });

    const scan = scanPublicGithubArchive("https://github.com/acme/two");
    let whileFirstHeld = 0;
    try {
      for (let i = 0; i < 200 && started === 0; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      await new Promise((resolve) => setTimeout(resolve, 50));
      whileFirstHeld = started;
    } finally {
      releaseFirst();
    }
    const skills = await scan;

    expect(whileFirstHeld).toBe(1);
    expect(skills.map((s) => s.name)).toEqual(["a", "b"]);
  });

  // TEST_SCENARIO: an archive whose entries add up to more than the unpacked cap is refused from their declared sizes, before the bytes are written; the entry declares its size in the header alone.
  it("refuses an archive that unpacks past the size cap", async () => {
    fetchMock.mockResolvedValueOnce(
      makeResponse(
        await gunzipTar([tarEntry("f0", 4 * 50 * 1024 * 1024 + 1)]),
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
