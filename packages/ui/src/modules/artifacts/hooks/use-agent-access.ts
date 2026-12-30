import type { ArtifactAgentViewer, ArtifactSharingInput } from "api-server-api";
import { useState } from "react";

export type SharedAgent = Pick<
  ArtifactAgentViewer,
  "agentId" | "name" | "ownerName" | "canEdit"
> &
  Partial<Pick<ArtifactAgentViewer, "actsAsOwner" | "lastReadAt">>;

interface Edits {
  set: readonly SharedAgent[];
  removed: readonly string[];
}

const NO_EDITS: Edits = { set: [], removed: [] };

/**
 * UNIT_BOUNDARY_DESCRIPTION: The owner's unsaved edits to the Agents an
 * artifact is shared with, held as Agents set and removed over the list the
 * server last gave. A save sends only these, so an Agent someone else added
 * meanwhile stays on the list.
 */
export function useAgentAccess(saved: readonly SharedAgent[]) {
  const [edits, setEdits] = useState<Edits>(NO_EDITS);
  const agents: SharedAgent[] = [
    ...saved
      .filter((a) => !edits.removed.includes(a.agentId))
      .map((a) => edits.set.find((s) => s.agentId === a.agentId) ?? a),
    ...edits.set.filter((s) => !saved.some((a) => a.agentId === s.agentId)),
  ];
  const changed = agents.filter(
    (a) => saved.find((s) => s.agentId === a.agentId)?.canEdit !== a.canEdit,
  );
  const removed = edits.removed.filter((id) =>
    saved.some((s) => s.agentId === id),
  );

  const setAgent = (agent: SharedAgent) =>
    setEdits((e) => ({
      set: [...e.set.filter((a) => a.agentId !== agent.agentId), agent],
      removed: e.removed.filter((id) => id !== agent.agentId),
    }));
  const removeAgent = (agentId: string) =>
    setEdits((e) => ({
      set: e.set.filter((a) => a.agentId !== agentId),
      removed: [...e.removed.filter((id) => id !== agentId), agentId],
    }));

  const change: Pick<ArtifactSharingInput, "addAgents" | "removeAgents"> = {
    ...(changed.length > 0
      ? {
          addAgents: changed.map(({ agentId, canEdit }) => ({
            agentId,
            canEdit,
          })),
        }
      : {}),
    ...(removed.length > 0 ? { removeAgents: [...removed] } : {}),
  };

  return {
    agents,
    change,
    dirty: changed.length > 0 || removed.length > 0,
    setAgent,
    removeAgent,
    reset: () => setEdits(NO_EDITS),
  };
}

export type AgentAccess = ReturnType<typeof useAgentAccess>;
