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
    restricted: "Only invited people",
    public: "Anyone with the link, no sign-in",
  };
}
