import type { LibraryArtifact } from "api-server-api";

import { useAgent } from "../../agents/api/queries.js";
import { isOwnAgent } from "../../agents/lib/agent-editors.js";

/* UNIT_BOUNDARY_DESCRIPTION: whether an artifact belongs to an agent someone else owns and the person edits. Its folders and the model its page runs on are the owner's alone, so no control for them shows. */
export function useInSharedAgent(
  artifact: Pick<LibraryArtifact, "agentId"> | undefined,
): boolean {
  const agent = useAgent(artifact?.agentId ?? null);
  return agent !== null && !isOwnAgent(agent);
}
