import { resolve } from "node:path";
import { Readable, type Transform } from "node:stream";
import { finished } from "node:stream/promises";
import { createGunzip, createZstdDecompress } from "node:zlib";
import { extract, type ReadEntry } from "tar";
import { err, ok, type Result } from "agent-runtime-api";

export type ImportDomainError =
  | { kind: "InvalidEntry"; path: string; reason: string }
  | { kind: "TarParseError"; detail: string };

type ExtractResult = {
  filesWritten: number;
  bytes: number;
};

const MAX_DECOMPRESSION_RATIO = 1000;
const MAX_HEADER_BYTES = 4;

const isGzip = (b: Uint8Array) => b[0] === 0x1f && b[1] === 0x8b;

const isZstd = (b: Uint8Array) =>
  b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd;

export async function extractBundle(
  stream: Readable,
  stagingDir: string,
): Promise<Result<ExtractResult, ImportDomainError>> {
  const root = resolve(stagingDir);
  let filesWritten = 0;
  let bytes = 0;
  let firstError: ImportDomainError | undefined;

  const source = stream[Symbol.asyncIterator]();
  const head: Uint8Array[] = [];
  let headSize = 0;
  while (headSize < MAX_HEADER_BYTES) {
    const res = await source.next();
    if (res.done) break;
    head.push(res.value);
    headSize += res.value.byteLength;
  }
  const first = Buffer.concat(head);
  let compressed = first.byteLength;
  let decompressed = 0;

  const upload = Readable.from(
    (async function* () {
      if (first.byteLength > 0) yield first;
      for (
        let res = await source.next();
        !res.done;
        res = await source.next()
      ) {
        compressed += res.value.byteLength;
        yield res.value;
      }
    })(),
    { objectMode: false },
  );
  const inflate: Transform | null = isGzip(first)
    ? createGunzip()
    : isZstd(first)
      ? createZstdDecompress()
      : null;
  if (inflate !== null) upload.on("error", (er) => inflate.destroy(er));
  const archive: Readable = inflate === null ? upload : upload.pipe(inflate);
  const decoded = archive[Symbol.asyncIterator]();

  const read = async (): Promise<IteratorResult<Uint8Array>> => {
    const res = await decoded.next();
    if (res.done || inflate === null) return res;
    decompressed += res.value.byteLength;
    const ratio = decompressed / compressed;
    if (ratio > MAX_DECOMPRESSION_RATIO)
      throw new Error(
        `max decompression ratio exceeded: ${ratio.toFixed(2)} > ${MAX_DECOMPRESSION_RATIO}`,
      );
    return res;
  };
  let pending: Uint8Array | null = null;
  const nextChunk = async (): Promise<IteratorResult<Uint8Array>> => {
    const held = pending;
    pending = null;
    return held === null ? read() : { done: false, value: held };
  };
  const drainArchive = async () => {
    let rest = await nextChunk();
    while (!rest.done) rest = await nextChunk();
  };
  const drainUpload = async () => {
    if (inflate === null) {
      await drainArchive().catch(() => {});
      return;
    }
    upload.unpipe(inflate);
    inflate.destroy();
    upload.resume();
    await finished(upload).catch(() => {});
  };
  const refuse = async (
    detail: string,
  ): Promise<Result<ExtractResult, ImportDomainError>> => {
    await drainUpload();
    return err({ kind: "TarParseError", detail });
  };

  try {
    const start: Uint8Array[] = [];
    let startSize = 0;
    while (startSize < MAX_HEADER_BYTES) {
      const res = await read();
      if (res.done) break;
      start.push(res.value);
      startSize += res.value.byteLength;
    }
    const startBytes = Buffer.concat(start);
    if (isGzip(startBytes) || isZstd(startBytes))
      throw new Error("bundle is compressed more than once");
    if (startBytes.byteLength > 0) pending = startBytes;

    await extract({
      input: { [Symbol.asyncIterator]: () => ({ next: nextChunk }) },
      cwd: root,
      onEntry: (entry) => {
        bytes += entry.size;
        if (entry.type === "File") filesWritten += 1;
      },
      filter: (path: string, entry: ReadEntry) => {
        const error = validateEntry(path, entry, root);
        if (error) {
          if (!firstError) firstError = error;
          return false;
        }
        return true;
      },
      strict: true,
      preservePaths: false,
      chmod: true,
      fmode: 0o666,
      dmode: 0o777,
    });
  } catch (e) {
    return refuse((e as Error).message);
  }
  if (firstError) {
    await drainUpload();
    return err(firstError);
  }
  try {
    await drainArchive();
    upload.unpipe();
    upload.resume();
    await finished(upload);
  } catch (e) {
    return refuse((e as Error).message);
  }
  return ok({ filesWritten, bytes });
}

const WINDOWS_ABS_RE = /^([A-Za-z]:[\\/]|\\\\)/;

function validateEntry(
  path: string,
  entry: ReadEntry,
  root: string,
): ImportDomainError | null {
  if (entry.type !== "File" && entry.type !== "Directory") {
    return {
      kind: "InvalidEntry",
      path,
      reason: `unsupported tar entry type ${entry.type}`,
    };
  }
  if (path.startsWith("/") || WINDOWS_ABS_RE.test(path)) {
    return { kind: "InvalidEntry", path, reason: "absolute path" };
  }
  const segments = path.split(/[\\/]/);
  if (segments.some((seg) => seg === "..")) {
    return { kind: "InvalidEntry", path, reason: "path traversal" };
  }
  const final = resolve(root, path);
  if (final !== root && !final.startsWith(root + "/")) {
    return { kind: "InvalidEntry", path, reason: "escapes staging dir" };
  }
  return null;
}
