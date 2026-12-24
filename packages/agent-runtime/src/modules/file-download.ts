import { type FileHandle, open } from "node:fs/promises";
import type http from "node:http";
import { pipeline } from "node:stream/promises";

import { safePath, touchesReserved } from "./workspace-path.js";

const DOWNLOAD_INACTIVITY_MS = 5 * 60_000;

interface ByteRange {
  start: number;
  end: number;
}

function rangeOf(
  header: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const last = size - 1;
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), last) : last;
  return start > end ? "unsatisfiable" : { start, end };
}

// UNIT_BOUNDARY_DESCRIPTION: the agent end of a raw file download — one file of the agent's home as the response body itself, read from disk as it is sent, so its size is bounded by nothing here. It serves the paths `files.read` serves. An ETag of the file's size and change time lets a client that lost its connection ask for the rest, and get the whole file again when it changed. While one is being sent the runtime reports itself busy, so the Agent is not hibernated in the middle of it. Every refusal carries a JSON body, which tells it from the bare 404 of a runtime without this route.
export function createFileDownloadHandler(
  homeDir: string,
  log: (msg: string) => void,
) {
  let sending = 0;

  function refuse(res: http.ServerResponse, status: number, error: string) {
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error }));
  }

  async function openFile(rel: string): Promise<FileHandle | null> {
    const abs = rel && !touchesReserved(rel) ? safePath(homeDir, rel) : null;
    return abs ? open(abs, "r").catch(() => null) : null;
  }

  async function send(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    file: FileHandle,
  ): Promise<void> {
    const stat = await file.stat();
    if (!stat.isFile()) return refuse(res, 404, "file not found");
    const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
    const ifRange = req.headers["if-range"];
    const range =
      ifRange === undefined || ifRange === etag
        ? rangeOf(req.headers.range, stat.size)
        : null;
    if (range === "unsatisfiable") {
      res.setHeader("Content-Range", `bytes */${stat.size}`);
      return refuse(res, 416, "range not satisfiable");
    }
    const { start, end } = range ?? { start: 0, end: stat.size - 1 };
    const length = end - start + 1;
    res.writeHead(range ? 206 : 200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": length,
      "Accept-Ranges": "bytes",
      ETag: etag,
      ...(range
        ? { "Content-Range": `bytes ${start}-${end}/${stat.size}` }
        : {}),
    });
    if (req.method === "HEAD" || length === 0) {
      res.end();
      return;
    }
    res.setTimeout(DOWNLOAD_INACTIVITY_MS, () => res.destroy());
    const source = file.createReadStream({ start, end, autoClose: false });
    await pipeline(source, res, { end: false });
    if (source.bytesRead < length) {
      throw new Error(
        `file ended after ${source.bytesRead} of ${length} bytes`,
      );
    }
    res.end();
  }

  async function handleFileDownload(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const rel =
      new URL(req.url ?? "", "http://localhost").searchParams.get("path") ?? "";
    sending++;
    let file: FileHandle | null = null;
    try {
      file = await openFile(rel);
      if (file) await send(req, res, file);
      else refuse(res, 404, "file not found");
    } catch (e) {
      log(`download failed path=${rel}: ${String(e)}`);
      if (res.headersSent) res.destroy();
      else refuse(res, 500, (e as Error).message);
    } finally {
      sending--;
      await file?.close().catch(() => {});
    }
  }

  return { handleFileDownload, isBusy: () => sending > 0 };
}
