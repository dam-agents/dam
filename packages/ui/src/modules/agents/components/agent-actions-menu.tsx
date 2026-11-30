import {
  Edit,
  Exit,
  Settings,
  TrashCan,
  UserFollow,
} from "@carbon/icons-react";
import { Fragment, type ReactNode, useState } from "react";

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

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Agent actions ⋮ of an Agent wherever a list
 * shows it, a sidebar row or a Home card: Rename and Add to Slack channel or
 * Telegram chat, then Add editors and Agent settings, then Delete, or Leave
 * for an Agent Editor. An item the viewer may not use is hidden, never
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
  const available = useAgents().data?.availableChannels ?? {};
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const management = useAgentManagement();
  const { access } = agent;
  const channels = holds(access, "channels");
  const settings = (section?: "people") => {
    openAgentSettings(agent.id, section);
    onNavigate?.();
  };

  const groups: ReactNode[][] = [
    [
      holds(access, "settings") && (
        <DropdownMenuItem
          key="rename"
          onSelect={() => setDialog({ kind: "rename" })}
        >
          <Edit size={13} /> Rename
        </DropdownMenuItem>
      ),
      channels && available.slack && (
        <DropdownMenuItem
          key="slack"
          onSelect={() => setDialog({ kind: "bind", messenger: "slack" })}
        >
          <ConnectionIcon iconSlug="slack" alt="" size={13} />
          Add to Slack channel
        </DropdownMenuItem>
      ),
      channels && available.telegram && (
        <DropdownMenuItem
          key="telegram"
          onSelect={() => setDialog({ kind: "bind", messenger: "telegram" })}
        >
          <ConnectionIcon iconSlug="telegram" alt="" size={13} />
          Add to Telegram chat
        </DropdownMenuItem>
      ),
    ],
    [
      holds(access, "editors") && (
        <DropdownMenuItem key="editors" onSelect={() => settings("people")}>
          <UserFollow size={13} /> Add editors
        </DropdownMenuItem>
      ),
      <DropdownMenuItem key="settings" onSelect={() => settings()}>
        <Settings size={13} /> Agent settings
      </DropdownMenuItem>,
    ],
    [
      holds(access, "delete") && (
        <DropdownMenuItem
          key="delete"
          tone="danger"
          disabled={management.deleting}
          onSelect={() => void management.remove(agent)}
        >
          <TrashCan size={13} /> Delete
        </DropdownMenuItem>
      ),
      access.role === "editor" && (
        <DropdownMenuItem
          key="leave"
          tone="danger"
          disabled={management.leaving}
          onSelect={() => void management.leave(agent)}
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
        contentProps={{ onClick: (e) => e.stopPropagation() }}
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
        <div className="contents" onClick={(e) => e.stopPropagation()}>
          {dialog.kind === "rename" ? (
            <RenameAgentDialog agent={agent} onClose={() => setDialog(null)} />
          ) : (
            <MessengerBindDialog
              messenger={dialog.messenger}
              onClose={() => setDialog(null)}
            />
          )}
        </div>
      )}
    </>
  );
}
