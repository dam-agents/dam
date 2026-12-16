import { useAgent } from "../../agents/api/queries.js";
import type { GrantAgent } from "../components/grant-tool-access-dialog.js";

// UNIT_BOUNDARY_DESCRIPTION: the Agent whose grants the viewer may set a scope on, for the dialogs that do it: the Agent itself when the viewer is its owner, since only a signed-in owner sets a grant's scope, and nothing for anyone else.
export function useGrantScopeAgent(agentId: string): GrantAgent | undefined {
  const agent = useAgent(agentId);
  return agent && agent.access?.role === "owner"
    ? {
        id: agentId,
        name: agent.name,
        ...(agent.description ? { description: agent.description } : {}),
      }
    : undefined;
}
