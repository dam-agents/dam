import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as tar from "tar";
import { dedupeByName, parseGithubRepo } from "agent-runtime-api";
import {
  findSkillDirs,
  hashSkillDir,
  parseFrontmatter,
  subPathEscapes,
} from "agent-runtime-api/skill-tree";
import type { SourcePathReason } from "agent-runtime-api";
import type { Skill } from "api-server-api";
import { getLogger } from "../../../core/logger.js";

export class PublicArchiveNotFoundError extends Error {
  constructor(gitUrl: string) {
    super(`${gitUrl} is not a public GitHub repo`);
    this.name = "PublicArchiveNotFoundError";
  }
}

export class PublicArchiveTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicArchiveTooLargeError";
  }
}

export class PublicArchiveLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicArchiveLinkError";
  }
}

export class SkillSourcePathError extends Error {
  constructor(
    readonly reason: SourcePathReason,
    readonly subPath: string,
    readonly version: string,
  ) {
    super(`skill source path ${reason}: ${subPath}`);
    this.name = "SkillSourcePathError";
  }
}

const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 4 * MAX_TARBALL_BYTES;
export const MAX_TARBALL_ENTRIES = 20_000;
const MAX_DECOMPRESSION_RATIO = 100;
const MAX_ARCHIVE_READ_BYTES = 1024 * 1024;
const MAX_SKILL_MD_BYTES = 1024 * 1024;

// UNIT_BOUNDARY_DESCRIPTION: a response body read chunk by chunk and refused once it passes `maxBytes`, so a body of any size costs at most the cap: the read stops, the connection is cancelled, and the caller reads the message that names the limit.
async function* boundedChunks(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  tooLarge: string,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let total = 0;
  let readToEnd = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        readToEnd = true;
        return;
      }
      total += value.byteLength;
      if (total > maxBytes) throw new PublicArchiveTooLargeError(tooLarge);
      yield value;
    }
  } finally {
    reader.releaseLock();
    if (!readToEnd) await body.cancel().catch(() => {});
  }
}

export async function scanPublicGithubArchive(
  gitUrl: string,
  subPath?: string,
  ref = "HEAD",
  maxEntries = MAX_TARBALL_ENTRIES,
  maxReadBytes = MAX_UNPACKED_BYTES,
): Promise<Skill[]> {
  const host = parseGithubRepo(gitUrl);
  if (!host)
    throw new Error(`only GitHub URLs supported for public scan: ${gitUrl}`);

  const archiveUrl = `https://github.com/${host.owner}/${host.repo}/archive/${encodeURIComponent(ref)}.tar.gz`;
  const res = await fetch(archiveUrl, { redirect: "follow" });
  if (res.status === 404) throw new PublicArchiveNotFoundError(gitUrl);
  if (!res.ok) throw new Error(`github archive ${res.status} for ${gitUrl}`);

  const shaMatch = res.url.match(/\/([0-9a-f]{40})(?:\?.*)?$/);
  if (!shaMatch && !/^[0-9a-f]{40}$/.test(ref)) {
    if ((res.headers.get("content-type") ?? "").includes("text/html"))
      return [];
    throw new Error(`unexpected archive redirect: ${res.url}`);
  }
  const version = shaMatch ? shaMatch[1] : ref;

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "platform-public-scan-"));
  try {
    const body = res.body;
    if (!body) throw new Error(`github archive had no body for ${gitUrl}`);
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_TARBALL_BYTES) {
      await body.cancel().catch(() => {});
      throw new PublicArchiveTooLargeError(
        `tarball too large: more than ${MAX_TARBALL_BYTES} bytes`,
      );
    }
    const tgz = path.join(tmp, "src.tgz");
    const file = await fs.open(tgz, "w");
    try {
      for await (const chunk of boundedChunks(
        body,
        MAX_TARBALL_BYTES,
        `tarball too large: more than ${MAX_TARBALL_BYTES} bytes`,
      )) {
        let written = 0;
        while (written < chunk.byteLength) {
          const { bytesWritten } = await file.write(
            chunk,
            written,
            chunk.byteLength - written,
          );
          if (bytesWritten === 0) throw new Error("wrote no bytes");
          written += bytesWritten;
        }
      }
    } finally {
      await file.close();
    }
    let entries = 0;
    let unpacked = 0;
    let overLimit: PublicArchiveTooLargeError | null = null;
    let linked: PublicArchiveLinkError | null = null;
    try {
      await tar.x({
        file: tgz,
        cwd: tmp,
        maxDecompressionRatio: MAX_DECOMPRESSION_RATIO,
        maxReadSize: MAX_ARCHIVE_READ_BYTES,
        filter: (entryPath, entry) => {
          if (linked !== null || overLimit !== null) return false;
          if ("type" in entry && entry.type === "Link") {
            linked = new PublicArchiveLinkError(
              `tarball has a hard link: ${entryPath}`,
            );
            return false;
          }
          entries += 1;
          unpacked += entry.size;
          if (entries > maxEntries)
            overLimit = new PublicArchiveTooLargeError(
              `tarball has more than ${maxEntries} entries`,
            );
          else if (unpacked > MAX_UNPACKED_BYTES)
            overLimit = new PublicArchiveTooLargeError(
              `tarball expands to more than ${MAX_UNPACKED_BYTES} bytes`,
            );
          return overLimit === null;
        },
      });
    } catch (err) {
      if (linked !== null) throw linked;
      if (overLimit !== null) throw overLimit;
      if (err instanceof Error && /decompression ratio/i.test(err.message))
        throw new PublicArchiveTooLargeError(
          "tarball expands far past its compressed size",
        );
      throw err;
    }
    if (linked !== null) throw linked;
    if (overLimit !== null) throw overLimit;
    await fs.rm(tgz);

    const extracted = (await fs.readdir(tmp, { withFileTypes: true })).filter(
      (e) => e.isDirectory(),
    );
    if (extracted.length === 0)
      throw new Error("tarball contained no directories");
    const repoDir = path.join(tmp, extracted[0].name);

    const found = await findSkillDirs(repoDir, subPath, {
      anyManifestEntry: true,
    });
    if (found.kind !== "found") {
      throw new SkillSourcePathError(found.kind, found.subPath, version);
    }
    const skillDirs = found.dirs;
    let readBytes = 0;
    const charge = (bytes: number): void => {
      readBytes += bytes;
      if (readBytes > maxReadBytes)
        throw new PublicArchiveTooLargeError(
          `scan reads more than ${maxReadBytes} bytes`,
        );
    };
    for (const rel of skillDirs) {
      const manifest = path.join(repoDir, rel, "SKILL.md");
      const stat = await fs.lstat(manifest);
      if (stat.isSymbolicLink())
        throw new PublicArchiveLinkError(`SKILL.md is a symbolic link: ${rel}`);
      if (!stat.isFile())
        throw new Error(`SKILL.md is not a regular file: ${rel}`);
      if (stat.size > MAX_SKILL_MD_BYTES)
        throw new PublicArchiveTooLargeError(
          `SKILL.md too large: more than ${MAX_SKILL_MD_BYTES} bytes`,
        );
      charge(stat.size);
    }
    const scanned: Skill[] = [];
    for (const rel of skillDirs) {
      const absDir = path.join(repoDir, rel);
      const content = await fs.readFile(path.join(absDir, "SKILL.md"), "utf8");
      const fm = parseFrontmatter(content);
      const contentHash = await hashSkillDir(absDir, charge);
      scanned.push({
        source: gitUrl,
        name: fm.name?.trim() || path.basename(rel),
        description: fm.description?.trim() || "",
        version,
        contentHash,
        dir: rel,
      });
    }
    const { kept, dropped } = dedupeByName(scanned);
    for (const d of dropped) {
      getLogger().warn(
        { source: gitUrl, name: d.name },
        "skills scan: dropped same-name skill from a later source root",
      );
    }
    return kept.sort((a, b) => a.name.localeCompare(b.name));
  } finally {
    await fs.rm(tmp, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 20,
    });
  }
}

export async function readPublicGithubSkillFile(
  gitUrl: string,
  version: string,
  dir: string,
): Promise<string> {
  const host = parseGithubRepo(gitUrl);
  if (!host)
    throw new Error(`only GitHub URLs supported for public read: ${gitUrl}`);
  if (subPathEscapes(dir)) throw new Error(`skill dir rejected: ${dir}`);

  const rawUrl = `https://raw.githubusercontent.com/${host.owner}/${host.repo}/${version}/${dir}/SKILL.md`;
  const res = await fetch(rawUrl);
  if (res.status === 404) throw new PublicArchiveNotFoundError(gitUrl);
  if (!res.ok) throw new Error(`github raw ${res.status} for ${gitUrl}`);

  const body = res.body;
  if (!body) return "";
  const chunks: Uint8Array[] = [];
  for await (const chunk of boundedChunks(
    body,
    MAX_SKILL_MD_BYTES,
    `SKILL.md too large: more than ${MAX_SKILL_MD_BYTES} bytes`,
  ))
    chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
