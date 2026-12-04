import { emitToast } from "../../../lib/toast.js";
import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import {
  useDeleteAgent,
  useLeaveAgent,
  useSetAgentDisabled,
} from "../../agents/api/mutations.js";
import { useConfirmDeleteAgent } from "../../agents/hooks/use-confirm-delete-agent.js";
import { useRestartAgent } from "../../agents/hooks/use-restart-agent.js";
import { isOwnAgent } from "../../agents/lib/agent-editors.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the management tasks of an Agent, each behind
 * the confirmation it has wherever it is offered: restart, disable and enable,
 * delete, and leave for an Agent Editor. A disable is confirmed and can be
 * undone from the toast that reports it; an enable needs no confirmation. The agent's General and People sections, the command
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
  const setAgentDisabled = useSetAgentDisabled();
  const { restart } = useRestartAgent();

  return {
    deleting: deleteAgent.isPending,
    leaving: leaveAgent.isPending,
    togglingDisabled: setAgentDisabled.isPending,
    disable: async (agent: AgentView) => {
      if (
        !(await showConfirm(
          <>
            It stops replying and running schedules until you enable it. Its
            sessions, files and settings are kept, and it{" "}
            {isOwnAgent(agent) ? (
              <>
                moves to{" "}
                <strong className="font-semibold text-foreground">
                  Disabled
                </strong>{" "}
                on Home.
              </>
            ) : (
              <>
                stays under{" "}
                <strong className="font-semibold text-foreground">
                  Shared with me
                </strong>{" "}
                in the sidebar.
              </>
            )}
          </>,
          `Disable “${agent.name}”?`,
          { confirmLabel: "Disable" },
        ))
      )
        return;
      /* UNIT_BOUNDARY_DESCRIPTION: the toast follows the awaited write rather than a per-call callback, because the menu that asked is often gone by then: the row leaves the sidebar, or moves under Disabled on Home. The dialog and the toast say where it goes: an owner's Agent moves to Disabled on Home, and a shared one stays under Shared with me, since Home lists only the person's own Agents. A failed write already shows its own error toast. */
      const done = await setAgentDisabled
        .mutateAsync({ id: agent.id, disabled: true })
        .then(
          () => true,
          () => false,
        );
      if (!done) return;
      emitToast({
        kind: "info",
        message: isOwnAgent(agent)
          ? `${agent.name} is disabled. Find it under Disabled on Home.`
          : `${agent.name} is disabled. It stays under Shared with me in the sidebar.`,
        ttl: 10_000,
        action: {
          label: "Undo",
          onClick: () =>
            setAgentDisabled.mutate({ id: agent.id, disabled: false }),
        },
      });
    },
    enable: (agent: AgentView) => {
      setAgentDisabled.mutate({ id: agent.id, disabled: false });
    },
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
