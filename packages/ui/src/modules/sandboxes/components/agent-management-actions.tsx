import { Cloud, Power, Restart, TrashCan } from "@carbon/icons-react";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useSubAgents } from "../../agents/hooks/use-sub-agents.js";
import { holds, ownerName } from "../../agents/lib/agent-permissions.js";
import { deleteDescription } from "../../agents/lib/sub-agents.js";
import type { AgentDisplay } from "../../agents/utils/agent-resolver.js";
import {
  useEnvironments,
  useEnvironmentsEnabled,
} from "../../environments/api/queries.js";
import { useAgentManagement } from "../hooks/use-agent-management.js";
import { type Action, ActionList } from "./action-list.js";

export function AgentManagementActions({
  agent,
  display,
}: {
  agent: AgentView;
  display: AgentDisplay;
}) {
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const management = useAgentManagement();
  const environmentsEnabled = useEnvironmentsEnabled();
  const environments = useEnvironments(environmentsEnabled ? agent.id : null);
  const accessListReach =
    environments.data?.length === 0 && agent.restricted !== true;
  const subAgents = useSubAgents(agent.id);

  const lifecycle: Action[] = [
    {
      kind: "button",
      icon: <Restart />,
      title: "Restart agent",
      description:
        display.powerAction === "restart"
          ? "Interrupt in-flight work and start the agent fresh."
          : agent.disabled
            ? "The agent is disabled. Enable it to restart it."
            : display.powerAction === "start"
              ? "The agent is not running. It starts fresh the next time it is used."
              : "The agent is starting. You can restart it once it runs.",
      button: {
        label: "Restart",
        disabled: display.powerAction !== "restart",
        onClick: () => void management.restart(agent),
      },
    },
  ];
  const availability: Action[] = [
    {
      kind: "button",
      icon: <Power />,
      title: agent.disabled ? "Enable agent" : "Disable agent",
      description: agent.disabled
        ? "The agent is disabled: it doesn't reply or run schedules. Enable it to bring it back as it was."
        : "Stop the agent from replying and running schedules until you enable it. Nothing is deleted.",
      button: {
        label: agent.disabled ? "Enable" : "Disable",
        disabled: management.togglingDisabled,
        onClick: () =>
          agent.disabled
            ? management.enable(agent)
            : void management.disable(agent),
        testId: "agent-toggle-disabled",
      },
    },
  ];
  const environmentAccess: Action[] = accessListReach
    ? [
        {
          kind: "link",
          icon: <Cloud />,
          title: "Choose who may open Apps",
          description:
            "This agent has none yet and creates them itself. Name the people who may open the ones it creates.",
          onClick: () => openAgentSettings(agent.id, "apps"),
        },
      ]
    : [];
  const removal: Action[] = [
    {
      kind: "button",
      icon: <TrashCan />,
      title: "Delete agent",
      description: deleteDescription(subAgents),
      button: {
        label: "Delete",
        disabled: management.deleting,
        onClick: () => void management.remove(agent),
        danger: true,
      },
    },
  ];

  const canDelete = holds(agent.access, "agents:manage");
  const actions = [
    ...(holds(agent.access, "lifecycle:manage") ? lifecycle : []),
    ...(holds(agent.access, "availability:manage") ? availability : []),
    ...(holds(agent.access, "apps:manage") ? environmentAccess : []),
    ...(canDelete ? removal : []),
  ];

  return (
    <>
      {actions.length > 0 && <ActionList label="Manage" actions={actions} />}
      {!canDelete && (
        <p
          className="mt-3 text-sm text-muted-foreground"
          data-testid="agent-delete-owner-only"
        >
          Only its owner, {ownerName(agent.access)}, can delete this agent.
        </p>
      )}
    </>
  );
}
