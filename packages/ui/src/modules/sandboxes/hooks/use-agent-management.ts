import { emitToast } from "../../../lib/toast.js";
import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useDeleteAgent, useLeaveAgent } from "../../agents/api/mutations.js";
import { useConfirmDeleteAgent } from "../../agents/hooks/use-confirm-delete-agent.js";
import { useRestartAgent } from "../../agents/hooks/use-restart-agent.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the management tasks of an Agent, each behind
 * the confirmation it has wherever it is offered: restart, delete, and leave
 * for an Agent Editor. The agent's General and People sections, the command
 * palette and the Agent actions menu run the same tasks. Once a delete is
 * confirmed, or a leave has gone through, the Agent's settings modal closes
 * and its chat gives way to Home; anywhere else the person stays where they
 * are.
 */
export function useAgentManagement() {
  const showConfirm = useStore((s) => s.showConfirm);
  const confirmDelete = useConfirmDeleteAgent();
  const deleteAgent = useDeleteAgent();
  const leaveAgent = useLeaveAgent();
  const { restart } = useRestartAgent();

  return {
    deleting: deleteAgent.isPending,
    leaving: leaveAgent.isPending,
    restart: async (agent: AgentView) => {
      if (
        await showConfirm(
          "In-flight work is interrupted and the agent starts fresh.",
          "Restart agent?",
          { confirmLabel: "Restart" },
        )
      )
        restart(agent.id);
    },
    remove: async (agent: AgentView) => {
      if (!(await confirmDelete(agent))) return;
      deleteAgent.mutate(
        { id: agent.id },
        {
          onSuccess: () =>
            emitToast({
              kind: "success",
              message: `Agent “${agent.name}” deleted`,
            }),
        },
      );
      leaveIfShown(agent.id);
    },
    leave: async (agent: AgentView) => {
      if (
        await showConfirm(
          "You will no longer see this agent. Only its owner can add you back.",
          `Leave “${agent.name}”?`,
          { kind: "destructive", confirmLabel: "Leave" },
        )
      ) {
        leaveAgent.mutate(
          { id: agent.id },
          { onSuccess: () => leaveIfShown(agent.id) },
        );
      }
    },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: moves the person off an Agent that is going away: its settings modal closes over whatever is under it, and its chat gives way to Home; a view of anything else is left as it is.
function leaveIfShown(agentId: string): void {
  const { view, selectedAgent, agentSettings, closeAgentSettings, setView } =
    useStore.getState();
  if (agentSettings?.agentId === agentId) closeAgentSettings();
  if (view === "chat" && selectedAgent === agentId) setView("home");
}
