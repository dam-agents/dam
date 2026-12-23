import { emit, EventType } from "../../../events.js";
import type { ArtifactService } from "../../artifacts/services/artifact-service.js";
import type { ArtifactLibraryRepository } from "../infrastructure/artifact-library-repository.js";
import { deleteArtifactForGood } from "./delete-artifact.js";

export interface RestrictedArtifactsCleanup {
  listAgentIds(): Promise<string[]>;
  cleanup(agentId: string): Promise<void>;
}

/* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's artifacts go with the Agent. The Agent's record is gone when this runs, so it reads the mark each artifact kept, and an ordinary Agent's artifacts are never touched. It runs right after the delete and again from the periodic sweep, which finishes what an interrupted delete left. */
export function createRestrictedArtifactsCleanup(deps: {
  repo: ArtifactLibraryRepository;
  artifacts: ArtifactService;
}): RestrictedArtifactsCleanup {
  return {
    listAgentIds: () => deps.repo.listRestrictedAgentIds(),
    async cleanup(agentId) {
      for (const row of await deps.repo.listOfRestrictedAgent(agentId)) {
        const deleted = await deleteArtifactForGood(deps, row.id, row.owner);
        if (deleted)
          emit({
            type: EventType.ArtifactDeleted,
            artifactId: row.id,
            ownerSub: row.owner,
            agentId,
          });
      }
    },
  };
}
