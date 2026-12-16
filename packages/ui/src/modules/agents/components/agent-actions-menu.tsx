import {
  Edit,
  Exit,
  Power,
  Settings,
  TrashCan,
  UserFollow,
} from "@carbon/icons-react";
import {
  Fragment,
  type ReactNode,
  type SyntheticEvent,
  useRef,
  useState,
} from "react";

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { ConnectionIcon } from "../../connections/components/connection-icon.js";
import { MessengerBindDialog } from "../../sandboxes/components/channels/messenger-bind-dialog.js";
import type { BindMessenger } from "../../sandboxes/components/channels/messenger-instructions.js";
import { useAgentManagement } from "../../sandboxes/hooks/use-agent-management.js";
import { useAgents } from "../api/queries.js";
import { holds } from "../lib/agent-permissions.js";
import { RenameAgentDialog } from "./rename-agent-dialog.js";

type Dialog = { kind: "rename" } | { kind: "bind"; messenger: BindMessenger };

const stop = (e: SyntheticEvent) => e.stopPropagation();

// UNIT_BOUNDARY_DESCRIPTION: every event the menu or a dialog it opens could hand to the row or card behind it: a click opens the Agent, a key or a drag reorders a sidebar row.
const ISOLATE = {
  onClick: stop,
  onKeyDown: stop,
  onPointerDown: stop,
  onMouseDown: stop,
  onDragStart: stop,
} as const;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Agent actions ⋮ of an Agent wherever a list
 * shows it, a sidebar row or a Home card: Rename, Add editors and Add to
 * Slack channel or Telegram chat, then Agent settings, Disable (Enable for a
 * disabled Agent) and Delete, or Leave for an Agent Editor. An item the viewer may not use is hidden, never
 * disabled; Agent settings always shows, so the menu is never empty. A click
 * in the menu or in a dialog it opens never reaches the row or card behind it.
 */
export function AgentActionsMenu({
  agent,
  dense = false,
  onNavigate,
}: {
  agent: AgentView;
  dense?: boolean;
  onNavigate?: () => void;
}) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /* UNIT_BOUNDARY_DESCRIPTION: set while an item opens a dialog, a confirmation or the Agent's settings, so the closing menu does not hand focus back to its button and take it from what opened: a key pressed there would open the menu again. */
  const opening = useRef(false);
  const open = (next: Dialog) => {
    opening.current = true;
    setDialog(next);
  };
  const available = useAgents().data?.availableChannels ?? {};
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const management = useAgentManagement();
  const { access } = agent;
  const channels = holds(access, "channels:manage");
  const settings = (section?: "people") => {
    opening.current = true;
    openAgentSettings(agent.id, section);
    onNavigate?.();
  };

  const groups: ReactNode[][] = [
    [
      holds(access, "agents:manage") && (
        <DropdownMenuItem
          key="rename"
          onSelect={() => open({ kind: "rename" })}
        >
          <Edit size={13} /> Rename
        </DropdownMenuItem>
      ),
      holds(access, "editors:manage") && (
        <DropdownMenuItem key="editors" onSelect={() => settings("people")}>
          <UserFollow size={13} /> Add editors
        </DropdownMenuItem>
      ),
      channels && available.slack && (
        <DropdownMenuItem
          key="slack"
          onSelect={() => open({ kind: "bind", messenger: "slack" })}
        >
          <ConnectionIcon iconSlug="slack" alt="" size={13} />
          {agent.restricted ? "Talk to it in Slack" : "Add to Slack channel"}
        </DropdownMenuItem>
      ),
      channels && available.telegram && !agent.restricted && (
        <DropdownMenuItem
          key="telegram"
          onSelect={() => open({ kind: "bind", messenger: "telegram" })}
        >
          <ConnectionIcon iconSlug="telegram" alt="" size={13} />
          Add to Telegram chat
        </DropdownMenuItem>
      ),
    ],
    [
      <DropdownMenuItem key="settings" onSelect={() => settings()}>
        <Settings size={13} /> Agent settings
      </DropdownMenuItem>,
      holds(access, "availability:manage") && (
        <DropdownMenuItem
          key="disable"
          disabled={management.togglingDisabled}
          onSelect={() => {
            opening.current = true;
            if (agent.disabled) management.enable(agent);
            else void management.disable(agent);
          }}
        >
          <Power size={13} /> {agent.disabled ? "Enable" : "Disable"}
        </DropdownMenuItem>
      ),
      holds(access, "agents:manage") && (
        <DropdownMenuItem
          key="delete"
          tone="danger"
          disabled={management.deleting}
          onSelect={() => {
            opening.current = true;
            void management.remove(agent);
          }}
        >
          <TrashCan size={13} /> Delete
        </DropdownMenuItem>
      ),
      access.role === "editor" && (
        <DropdownMenuItem
          key="leave"
          tone="danger"
          disabled={management.leaving}
          onSelect={() => {
            opening.current = true;
            void management.leave(agent);
          }}
        >
          <Exit size={13} /> Leave
        </DropdownMenuItem>
      ),
    ],
  ].map((group) => group.filter(Boolean));

  return (
    <>
      <RowActionsMenu
        label="Agent actions"
        testId="agent-actions-menu"
        dense={dense}
        stopPropagation
        contentProps={{
          ...ISOLATE,
          onCloseAutoFocus: (e) => {
            if (opening.current) e.preventDefault();
            opening.current = false;
          },
        }}
      >
        {groups
          .filter((group) => group.length > 0)
          .map((group, i) => (
            <Fragment key={i}>
              {i > 0 && <DropdownMenuSeparator />}
              {group}
            </Fragment>
          ))}
      </RowActionsMenu>
      {dialog && (
        <div className="contents" {...ISOLATE}>
          {dialog.kind === "rename" ? (
            <RenameAgentDialog agent={agent} onClose={() => setDialog(null)} />
          ) : (
            <MessengerBindDialog
              messenger={dialog.messenger}
              restricted={agent.restricted}
              onClose={() => setDialog(null)}
            />
          )}
        </div>
      )}
    </>
  );
}
