import type { PageDataService } from "../../modules/artifact-library/services/page-data-service.js";

export function pageDataStub(): PageDataService {
  return {
    write: async () => [],
    prepare: async (artifactId) => ({
      artifactId,
      put: [],
      stored: [],
      deleteNames: [],
      deletePrefixes: [],
    }),
    commit: async () => [],
    discard: async () => {},
    list: async () => [],
    read: async () => ({ ok: false, reason: "not-found" }),
    listNames: async () => ({ ok: true, names: [] }),
    published: async () => {},
    snapshotNow: async () => null,
    snapshot: async () => null,
    readSnapshotPiece: async () => ({ ok: false, reason: "not-found" }),
    listSnapshotNames: () => ({ ok: true, names: [] }),
    snapshotPieceBytes: async () => null,
  };
}
