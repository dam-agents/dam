import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useAgents } from "../api/queries.js";
import { AgentNames } from "../components/agent-names.js";
import { subAgentsOf } from "../lib/sub-agents.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the confirmation before an Agent is deleted. It
 * names the sub-agents the viewer lists that go with it, since deleting an
 * Agent deletes its sub-agents; an Agent with none is asked about as before.
 */
export function useConfirmDeleteAgent() {
  const showConfirm = useStore((s) => s.showConfirm);
  const { data } = useAgents();
  return (agent: AgentView): Promise<boolean> => {
    const subAgents = subAgentsOf(agent.id, [
      ...(data?.list ?? []),
      ...(data?.shared ?? []),
    ]);
    return showConfirm(
      <>
        This also deletes <strong>its workspace and sessions</strong>
        {subAgents.length > 0 && (
          <>
            , and {subAgents.length === 1 ? "its sub-agent" : "its sub-agents"}{" "}
            <strong>
              <AgentNames agents={subAgents} />
            </strong>
          </>
        )}
        . There is no going back.
      </>,
      `Delete agent “${agent.name}”?`,
      { kind: "destructive", confirmLabel: "Delete agent" },
    );
  };
}
