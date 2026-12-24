import { TRPCError } from "@trpc/server";

import type { ArtifactStore } from "../domain/artifact-store.js";

export function createUnconfiguredArtifactStore(): ArtifactStore {
  const unavailable = () =>
    new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "no object store is configured on this deployment; candidate artifacts are unavailable",
    });
  return {
    put: () => Promise.reject(unavailable()),
    putStream: () => Promise.reject(unavailable()),
    get: () => Promise.resolve(null),
    getStream: () => Promise.resolve(null),
    getRange: () => Promise.resolve(null),
    exists: () => Promise.resolve(false),
    head: () => Promise.resolve(null),
    delete: () => Promise.resolve(),
    presignUpload: () => Promise.resolve(null),
    presignDownload: () => Promise.resolve(null),
  };
}
