import type { ArtifactVisibility, LibraryArtifact } from "api-server-api";

import { useAgent } from "../../agents/api/queries.js";
import { isSharedAgent } from "../../agents/lib/agent-editors.js";

/* UNIT_BOUNDARY_DESCRIPTION: who can open an artifact at each visibility, in words. A Shared Agent's private artifact is open to its owner and its editors, so it never says "Only you". */
export function useAudience(
  artifact: Pick<LibraryArtifact, "agentId">,
): Record<ArtifactVisibility, string> {
  const agent = useAgent(artifact.agentId);
  return {
    private:
      agent !== null && isSharedAgent(agent)
        ? "Only the agent's owner and editors"
        : "Only you",
    restricted: "Only invited people and agents",
    public: "Anyone with the link, no sign-in",
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the hover of a control that opens the Share dialog: who can open the artifact now, and what the dialog is for, which for a shared artifact includes its link. */
export function useShareHint(
  artifact: Pick<LibraryArtifact, "agentId" | "visibility" | "shareUrl">,
): string {
  const audience = useAudience(artifact)[artifact.visibility];
  return artifact.shareUrl === null
    ? `${audience}. Click to share it`
    : `${audience}. Click to get the share link or change who can open it`;
}
