import { Readable } from "node:stream";

/* UNIT_BOUNDARY_DESCRIPTION: moves one file's bytes to or from a short-lived link the platform signed: a PUT of the bytes named with their media type, or a GET of them. The bytes are read and handed on as they move, so a file of any size never sits in memory. A link that answers anything but success is an error that names its status. */
export interface ArtifactTransfer {
  put(url: string, file: Blob, contentType: string): Promise<void>;
  get(url: string): Promise<Readable>;
}

export function createFetchTransfer(
  fetchImpl: typeof fetch = fetch,
): ArtifactTransfer {
  return {
    async put(url, file, contentType) {
      const res = await fetchImpl(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: file,
      });
      if (!res.ok)
        throw new Error(
          `the upload link answered HTTP ${String(res.status)}${res.statusText ? ` ${res.statusText}` : ""}`,
        );
    },
    async get(url) {
      const res = await fetchImpl(url);
      if (!res.ok)
        throw new Error(
          `the download link answered HTTP ${String(res.status)}${res.statusText ? ` ${res.statusText}` : ""}`,
        );
      return res.body
        ? Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0])
        : Readable.from([]);
    },
  };
}
