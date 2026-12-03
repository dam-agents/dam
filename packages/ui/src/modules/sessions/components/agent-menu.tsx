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
import {
  AgentAvatar,
  avatarMood,
} from "../../agents/components/avatar/agent-avatar.js";
import { RenameAgentDialog } from "../../agents/components/rename-agent-dialog.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { ArtifactIcon } from "../../artifacts/lib/artifact-icon.js";
import type { SandboxSection } from "../../platform/lib/routes.js";
import { useAgentManagement } from "../../sandboxes/hooks/use-agent-management.js";

/** UNIT_BOUNDARY_DESCRIPTION: an item of the agent menu that opens or closes something beside the conversation, with whether it shows now; absent when the Agent has nothing for it. */
export interface AgentMenuToggle {
  open: boolean;
  onToggle: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The agent's avatar, name and state dot at the
 * start of the chat's header, as one button that opens the agent menu, as the
 * design's chat refresh draws it: Rename, set apart by a divider, then
 * Artifacts and File tree (checked while open), Git Changes, Add editors,
 * Agent settings, then Disable (Enable for a disabled Agent) and Delete. The design has no other way to open the browser or the
 * processes, so they are items of the same menu, checked the same way, for an
 * Agent that has them; a disabled Agent has no File tree, Browser, Processes
 * or Git Changes, since each reads its stopped machine. Rename, Add editors, Disable and Delete show only to a
 * viewer whose Agent Permissions allow them, with no divider left over.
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
  const mayRename = holds(agent.access, "settings");
  const mayAddEditors = holds(agent.access, "editors");
  const mayDisable = holds(agent.access, "lifecycle");
  const mayDelete = holds(agent.access, "delete");
  const management = useAgentManagement();
  /* UNIT_BOUNDARY_DESCRIPTION: a menu closed with the keyboard hands focus back to its button, so the next key goes on from there; one closed with the pointer does not, so the button shows no focus ring after a click. */
  const byPointer = useRef(false);
  return (
    <>
      {renaming && (
        <RenameAgentDialog agent={agent} onClose={() => setRenaming(false)} />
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
          {mayRename && (
            <>
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                <Edit size={13} /> Rename
              </DropdownMenuItem>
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
          {mayAddEditors && (
            <>
              <DropdownMenuItem onSelect={() => onOpenSettings("people")}>
                <UserFollow size={13} /> Add editors
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onSelect={() => onOpenSettings("setup")}>
            <Settings size={13} /> Agent settings
          </DropdownMenuItem>
          {(mayDisable || mayDelete) && <DropdownMenuSeparator />}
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
