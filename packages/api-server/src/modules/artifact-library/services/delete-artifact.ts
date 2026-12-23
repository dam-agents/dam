import type { ArtifactService } from "../../artifacts/services/artifact-service.js";
import type {
  ArtifactLibraryRepository,
  ArtifactRow,
} from "../infrastructure/artifact-library-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: deletes one artifact for good: its record with every version, its page data and its snapshot in one step, which ends its share link, and then their stored bytes. The bytes go best-effort, since nothing points to them any more. Null when the artifact is already gone. */
export async function deleteArtifactForGood(
  deps: { repo: ArtifactLibraryRepository; artifacts: ArtifactService },
  id: string,
  owner: string,
): Promise<ArtifactRow | null> {
  const deleted = await deps.repo.deleteArtifactWithVersions(id, owner);
  if (!deleted) return null;
  await Promise.allSettled(
    [
      ...new Set([
        deleted.artifact.storageRef,
        ...deleted.versions.map((v) => v.storageRef),
        ...deleted.dataRefs,
      ]),
    ].map((ref) => deps.artifacts.delete(ref)),
  );
  return deleted.artifact;
}
