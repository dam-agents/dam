import { createWriteStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import type http from "node:http";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  type FileUploadResult,
  type HomeVolume,
  MAX_FILE_UPLOAD_BYTES,
} from "agent-runtime-api";

import { readHomeVolume } from "../core/home-volume-full.js";
import { IMPORT_STAGING_PREFIX } from "../core/import-staging.js";
import { isWritablePath, safePath } from "./workspace-path.js";

const UPLOAD_INACTIVITY_MS = 30_000;

interface FileUploadDeps {
  maxBytes?: number;
  volume?: (homeDir: string) => Promise<HomeVolume | null>;
}

class UploadRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function declaredLength(req: http.IncomingMessage): number {
  const header = req.headers["content-length"];
  const length = header === undefined ? Number.NaN : Number(header);
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new UploadRefused(411, "Content-Length required");
  }
  return length;
}

async function exists(abs: string): Promise<boolean> {
  return stat(abs).then(
    () => true,
    () => false,
  );
}

async function moveInto(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    await copyFile(from, to);
  }
}

// UNIT_BOUNDARY_DESCRIPTION: the agent end of a raw file upload — one file, streamed from the request body into a staging directory on the home volume and renamed into its path, so a recording of gigabytes never sits in memory or in one relay message. While one is arriving the runtime reports itself busy, so the Agent is not hibernated in the middle of it. Every refusal it can make before the body — a bad path, no length, over the cap, more than the home volume has free, a file already there — it makes first, and a body cut short leaves nothing behind but staging the boot sweeper reclaims.
export function createFileUploadHandler(
  homeDir: string,
  log: (msg: string) => void,
  deps: FileUploadDeps = {},
) {
  const maxBytes = deps.maxBytes ?? MAX_FILE_UPLOAD_BYTES;
  const volume = deps.volume ?? readHomeVolume;
  let receiving = 0;

  async function admit(req: http.IncomingMessage) {
    const query = new URL(req.url ?? "", "http://localhost").searchParams;
    const rel = query.get("path") ?? "";
    const overwrite = query.get("overwrite") === "1";
    const abs = isWritablePath(rel) ? safePath(homeDir, rel) : null;
    if (!abs) throw new UploadRefused(403, "forbidden path");
    const length = declaredLength(req);
    if (length > maxBytes) {
      throw new UploadRefused(
        413,
        `file is ${length} bytes; the limit is ${maxBytes} bytes`,
      );
    }
    const free = (await volume(homeDir))?.freeBytes;
    if (free !== undefined && length > free) {
      throw new UploadRefused(
        507,
        `file is ${length} bytes; the agent's disk has ${free} bytes free`,
      );
    }
    if (!overwrite && (await exists(abs))) {
      throw new UploadRefused(409, "path already exists");
    }
    return { rel, abs, length };
  }

  async function receive(
    req: http.IncomingMessage,
    abs: string,
    length: number,
  ): Promise<FileUploadResult> {
    receiving++;
    let staging: string | undefined;
    try {
      staging = await mkdtemp(join(homeDir, IMPORT_STAGING_PREFIX));
      const part = join(staging, "file");
      req.setTimeout(UPLOAD_INACTIVITY_MS, () =>
        req.destroy(new Error(`upload stalled for ${UPLOAD_INACTIVITY_MS} ms`)),
      );
      await pipeline(req, createWriteStream(part));
      const received = (await stat(part)).size;
      if (received !== length) {
        throw new UploadRefused(400, `received ${received} of ${length} bytes`);
      }
      await mkdir(dirname(abs), { recursive: true });
      await moveInto(part, abs);
      const written = await stat(abs);
      return { mtimeMs: written.mtimeMs, absolutePath: abs };
    } finally {
      receiving--;
      if (staging)
        await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }

  function answer(res: http.ServerResponse, status: number, body: unknown) {
    if (res.headersSent) return;
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(body));
  }

  async function handleFileUpload(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let admitted;
    try {
      admitted = await admit(req);
    } catch (e) {
      const status = e instanceof UploadRefused ? e.status : 500;
      log(`upload refused (${status}): ${(e as Error).message}`);
      res.setHeader("Connection", "close");
      answer(res, status, { error: (e as Error).message });
      req.resume();
      return;
    }
    try {
      const result = await receive(req, admitted.abs, admitted.length);
      log(`upload ok path=${admitted.rel} bytes=${admitted.length}`);
      answer(res, 200, result);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const status =
        e instanceof UploadRefused ? e.status : code === "ENOSPC" ? 507 : 500;
      log(`upload failed (${status}) path=${admitted.rel}: ${String(e)}`);
      answer(res, status, {
        error:
          status === 507 ? "the agent's disk is full" : (e as Error).message,
      });
    }
  }

  return { handleFileUpload, isBusy: () => receiving > 0 };
}
