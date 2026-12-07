import type { SessionView } from "api-server-api";
import { type ReactNode, useRef } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { HOVER_ACTION } from "@/components/ui/hover-action";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { getUser } from "../../../auth.js";
import { useSessionRowActions } from "../../sessions/hooks/use-session-row-actions.js";
import { sessionTitleLabel } from "../../sessions/lib/session-title.js";
import type { TreeRow } from "../lib/group-rows.js";
import { rowStateLabel } from "../lib/row-mark.js";
import { treeRowSession } from "../lib/tree-row-session.js";
import { NavTreeMark } from "./nav-tree-mark.js";
import { NavTreeRowMenuItems } from "./nav-tree-row-menu-items.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Session in the tree, on one line: its mark,
 * its title and its ⋯ menu. Hovering the title tells the state and the time.
 * The menu and the right-click menu are the same: Pin or Unpin, Rename,
 * Export telemetry where the install has telemetry, and Delete. Rename and
 * Delete run after the menu has closed, so the dialog they open keeps focus.
 */
export function NavTreeRow({
  row,
  onOpen,
  onTogglePin,
  onRename,
  aside,
  className,
}: {
  row: TreeRow;
  onOpen: () => void;
  onTogglePin: () => void;
  onRename: (session: SessionView) => void;
  aside?: ReactNode;
  className?: string;
}) {
  const mainRef = useRef<HTMLButtonElement>(null);
  const afterMenu = useRef<(() => void) | null>(null);
  const actions = useSessionRowActions(row.agentId, onRename);
  const session = treeRowSession(row, getUser()?.profile.sub ?? "");
  const title = row.item?.title ?? null;
  const exportTimeline = actions.exportTimeline;

  const menu = {
    pinned: row.pinned,
    onTogglePin,
    onRename: () => {
      afterMenu.current = () => actions.rename(session);
    },
    onExportTimeline: exportTimeline && (() => exportTimeline(session)),
    onDelete: () => {
      afterMenu.current = () => void actions.delete(session);
    },
  };
  const runAfterMenu = (event: Event) => {
    const act = afterMenu.current;
    if (!act) return;
    afterMenu.current = null;
    event.preventDefault();
    mainRef.current?.focus();
    act();
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid="nav-tree-row"
          data-session-id={row.sessionId}
          data-active={row.open ? "true" : "false"}
          data-nav-tree-alert={
            row.mark === "unread" || row.mark === "failed" ? "row" : undefined
          }
          onClick={onOpen}
          className={cn(
            "group relative flex h-8 cursor-pointer items-center gap-2.5 rounded-lg pr-1 pl-[35px] transition-colors select-none",
            "has-[[data-row-main]:focus-visible]:outline-2 has-[[data-row-main]:focus-visible]:-outline-offset-2 has-[[data-row-main]:focus-visible]:outline-accent",
            row.open ? "bg-muted" : "hover:bg-muted/60",
            className,
          )}
        >
          <NavTreeMark mark={row.mark} />
          <Tooltip content={rowStateLabel(row.mark, row.item)} side="right">
            <button
              ref={mainRef}
              type="button"
              data-row-main
              aria-current={row.open ? "page" : undefined}
              aria-keyshortcuts={
                row.pinned ? "Alt+ArrowUp Alt+ArrowDown" : undefined
              }
              className={cn(
                "min-w-0 flex-1 truncate text-left text-sm font-normal outline-none",
                title ? "text-foreground" : "text-muted-foreground italic",
              )}
            >
              {sessionTitleLabel({ title, sessionId: row.sessionId })}
            </button>
          </Tooltip>
          {aside}
          <div className={cn("flex shrink-0 items-center", HOVER_ACTION)}>
            <RowActionsMenu
              label="More actions"
              testId="nav-tree-row-menu"
              dense
              stopPropagation
              contentProps={{
                onClick: (event) => event.stopPropagation(),
                onCloseAutoFocus: runAfterMenu,
              }}
            >
              <NavTreeRowMenuItems menu="dropdown" {...menu} />
            </RowActionsMenu>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={runAfterMenu}>
        <NavTreeRowMenuItems menu="context" {...menu} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
