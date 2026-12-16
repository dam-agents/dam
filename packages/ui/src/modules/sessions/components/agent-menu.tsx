import {
  Activity,
  Branch,
  Checkmark,
  ChevronDown,
  Edit,
  Folder,
  Globe,
  Power,
  Settings,
  TrashCan,
  UserFollow,
} from "@carbon/icons-react";
import { type ReactNode, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import type { AgentView } from "../../../types.js";
import { useAgents } from "../../agents/api/queries.js";
import {
  AgentAvatar,
  avatarMood,
} from "../../agents/components/avatar/agent-avatar.js";
import { RenameAgentDialog } from "../../agents/components/rename-agent-dialog.js";
import { RestrictedAgentBadge } from "../../agents/components/restricted-agent-badge.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { ArtifactIcon } from "../../artifacts/lib/artifact-icon.js";
import { ConnectionIcon } from "../../connections/components/connection-icon.js";
import type { SandboxSection } from "../../platform/lib/routes.js";
import { MessengerBindDialog } from "../../sandboxes/components/channels/messenger-bind-dialog.js";
import type { BindMessenger } from "../../sandboxes/components/channels/messenger-instructions.js";
import { useAgentManagement } from "../../sandboxes/hooks/use-agent-management.js";

/** UNIT_BOUNDARY_DESCRIPTION: an item of the agent menu that opens or closes something beside the conversation, with whether it shows now; absent when the Agent has nothing for it. */
export interface AgentMenuToggle {
  open: boolean;
  onToggle: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The agent's avatar and name at the start of the
 * chat's header, as one button that opens the agent menu, the same menu as a
 * sidebar row's with the chat's own group in the middle: Rename, Add editors
 * and Add to Slack channel or Telegram chat; then Artifacts and File tree
 * (checked while open), with Browser, Processes and Git Changes for an Agent
 * that has them — Browser while its browser has a page open or its panel is
 * open — since nothing else always opens those yet; then Agent
 * settings, Disable (Enable for a disabled Agent) and Delete. A disabled Agent
 * has no File tree, Browser, Processes or Git Changes, since each reads its
 * stopped machine. An item
 * the viewer may not use is hidden, with no divider left over.
 */
export function AgentMenu({
  agent,
  artifacts,
  files,
  browser,
  processes,
  changes,
  onOpenSettings,
}: {
  agent: AgentView;
  artifacts: AgentMenuToggle;
  files: AgentMenuToggle | null;
  browser: AgentMenuToggle | null;
  processes: AgentMenuToggle | null;
  changes: (() => void) | null;
  onOpenSettings: (section: SandboxSection) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const mayRename = holds(agent.access, "agents:manage");
  const mayAddEditors = holds(agent.access, "editors:manage");
  const mayDisable = holds(agent.access, "availability:manage");
  const mayDelete = holds(agent.access, "agents:manage");
  const management = useAgentManagement();
  const mayBind = holds(agent.access, "channels:manage");
  const available = useAgents().data?.availableChannels ?? {};
  const [binding, setBinding] = useState<BindMessenger | null>(null);
  const quick =
    mayRename ||
    mayAddEditors ||
    (mayBind && (!!available.slack || !!available.telegram));
  /* UNIT_BOUNDARY_DESCRIPTION: a menu closed with the keyboard hands focus back to its button, so the next key goes on from there; one closed with the pointer does not, so the button shows no focus ring after a click. */
  const byPointer = useRef(false);
  return (
    <>
      {renaming && (
        <RenameAgentDialog agent={agent} onClose={() => setRenaming(false)} />
      )}
      {binding && (
        <MessengerBindDialog
          messenger={binding}
          restricted={agent.restricted}
          onClose={() => setBinding(null)}
        />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`${agent.name} menu`}
            data-testid="chat-agent-identity"
            className="group flex min-w-0 items-center gap-2 rounded-lg py-1 pr-2 pl-1 transition-colors hover:bg-muted md:-ml-1"
          >
            <AgentAvatar
              name={agent.name}
              avatar={agent.avatar}
              size={24}
              mood={avatarMood(undefined, agent)}
              className="shrink-0"
            />
            <span className="min-w-0 truncate text-sm font-semibold text-foreground">
              {agent.name}
            </span>
            <ChevronDown
              size={16}
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          data-testid="agent-menu"
          onPointerDown={() => (byPointer.current = true)}
          onKeyDown={() => (byPointer.current = false)}
          onCloseAutoFocus={(e) => {
            if (byPointer.current) e.preventDefault();
            byPointer.current = false;
          }}
        >
          {quick && (
            <>
              {mayRename && (
                <DropdownMenuItem onSelect={() => setRenaming(true)}>
                  <Edit size={13} /> Rename
                </DropdownMenuItem>
              )}
              {mayAddEditors && (
                <DropdownMenuItem onSelect={() => onOpenSettings("people")}>
                  <UserFollow size={13} /> Add editors
                </DropdownMenuItem>
              )}
              {mayBind && available.slack && (
                <DropdownMenuItem onSelect={() => setBinding("slack")}>
                  <ConnectionIcon iconSlug="slack" alt="" size={13} />
                  {agent.restricted
                    ? "Talk to it in Slack"
                    : "Add to Slack channel"}
                </DropdownMenuItem>
              )}
              {mayBind && available.telegram && !agent.restricted && (
                <DropdownMenuItem onSelect={() => setBinding("telegram")}>
                  <ConnectionIcon iconSlug="telegram" alt="" size={13} />
                  Add to Telegram chat
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
            </>
          )}
          <ToggleItem icon={<ArtifactIcon size={13} />} toggle={artifacts}>
            Artifacts
          </ToggleItem>
          {files && (
            <ToggleItem icon={<Folder size={13} />} toggle={files}>
              File tree
            </ToggleItem>
          )}
          {browser && (
            <ToggleItem icon={<Globe size={13} />} toggle={browser}>
              Browser
            </ToggleItem>
          )}
          {processes && (
            <ToggleItem icon={<Activity size={13} />} toggle={processes}>
              Processes
            </ToggleItem>
          )}
          {changes && (
            <DropdownMenuItem onSelect={changes}>
              <Branch size={13} /> Git Changes
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onOpenSettings("setup")}>
            <Settings size={13} /> Agent settings
          </DropdownMenuItem>
          {mayDisable && (
            <DropdownMenuItem
              disabled={management.togglingDisabled}
              onSelect={() =>
                agent.disabled
                  ? management.enable(agent)
                  : void management.disable(agent)
              }
            >
              <Power size={13} /> {agent.disabled ? "Enable" : "Disable"}
            </DropdownMenuItem>
          )}
          {mayDelete && (
            <DropdownMenuItem
              tone="danger"
              disabled={management.deleting}
              onSelect={() => void management.remove(agent)}
            >
              <TrashCan size={13} /> Delete
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {agent.restricted && <RestrictedAgentBadge />}
    </>
  );
}

function ToggleItem({
  icon,
  toggle,
  children,
}: {
  icon: ReactNode;
  toggle: AgentMenuToggle;
  children: ReactNode;
}) {
  return (
    <DropdownMenuItem onSelect={toggle.onToggle}>
      {icon}
      <span className="flex-1">{children}</span>
      {toggle.open && (
        <Checkmark
          size={16}
          className="text-foreground"
          aria-label="Shown"
          data-testid="agent-menu-check"
        />
      )}
    </DropdownMenuItem>
  );
}
