/* UNIT_BOUNDARY_DESCRIPTION: moves one file's bytes to or from a short-lived link the platform signed: a PUT of the bytes named with their media type, or a GET of them. A link that answers anything but success is an error that names its status. */
export interface ArtifactTransfer {
  put(url: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(url: string): Promise<Uint8Array>;
}

export function createFetchTransfer(
  fetchImpl: typeof fetch = fetch,
): ArtifactTransfer {
  return {
    async put(url, bytes, contentType) {
      const res = await fetchImpl(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: new Blob([new Uint8Array(bytes)]),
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
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
