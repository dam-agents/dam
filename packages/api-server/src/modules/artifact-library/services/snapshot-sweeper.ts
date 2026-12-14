import type { ArtifactService } from "../../artifacts/services/artifact-service.js";
import { snapshotWindow } from "../domain/page-data.js";
import type { PageDataRepository } from "../infrastructure/page-data-repository.js";

export interface ArtifactSnapshotSweeper {
  tick(): Promise<number>;
}

export function createArtifactSnapshotSweeper(deps: {
  repo: PageDataRepository;
  artifacts: ArtifactService;
  batchSize: number;
  now?: () => Date;
}): ArtifactSnapshotSweeper {
  const now = deps.now ?? (() => new Date());
  return {
    async tick() {
      const { quietBefore, waitedBefore } = snapshotWindow(now());
      const due = await deps.repo.listDue(
        quietBefore,
        waitedBefore,
        deps.batchSize,
      );
      let taken = 0;
      for (const { artifactId, lastChangeAt } of due) {
        const outcome = await deps.repo.takeSnapshot(
          artifactId,
          lastChangeAt,
          now(),
        );
        if (!outcome) continue;
        taken += 1;
        await Promise.allSettled(
          outcome.unreferenced.map((ref) => deps.artifacts.delete(ref)),
        );
      }
      return taken;
    },
  };
}
