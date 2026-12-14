import type { SessionView } from "api-server-api";
import { type ReactNode, useRef, useState } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";
import { cn } from "@/lib/utils";

import { getUser } from "../../../auth.js";
import { useSessionRowActions } from "../../sessions/hooks/use-session-row-actions.js";
import { sessionTitleLabel } from "../../sessions/lib/session-title.js";
import type { TreeRow } from "../lib/group-rows.js";
import { rowStateLabel } from "../lib/row-mark.js";
import { treeRowSession } from "../lib/tree-row-session.js";
import {
  ACTION_COLUMN,
  AVATAR_COLUMN,
  FOLD_COLUMN,
  TREE_LINE,
} from "./nav-tree-columns.js";
import { NavTreeMark } from "./nav-tree-mark.js";
import { NavTreeRowMenuItems } from "./nav-tree-row-menu-items.js";
import { NavTreeRowTooltip } from "./nav-tree-row-tooltip.js";

type RowInset = "tree" | "list" | "list-child";

const INSET: Record<RowInset, ReactNode> = {
  tree: <span aria-hidden className={FOLD_COLUMN} />,
  list: null,
  "list-child": <span aria-hidden className={AVATAR_COLUMN} />,
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Session in the tree, on one line: its mark
 * under the Agent's avatar, its title under the Agent's name and its ⋯ menu
 * in the action column. In the "more" list a row has no fold column, and a
 * row inside a folded run starts under its parent's title. Hovering the row
 * tells the state and the time. A row marked as an alert feeds the tree's
 * unread pills, and the row keeps its hover look while one of its menus is
 * open.
 * The menu and the right-click menu are the same: Pin or Unpin, Rename,
 * Export telemetry where the install has telemetry, and Delete. Rename and
 * Delete run after the menu has closed, so the dialog they open keeps focus.
 */
export function NavTreeRow({
  row,
  alert = false,
  onOpen,
  onTogglePin,
  onRename,
  aside,
  inset = "tree",
  className,
}: {
  row: TreeRow;
  alert?: boolean;
  onOpen: () => void;
  onTogglePin: () => void;
  onRename: (session: SessionView) => void;
  aside?: ReactNode;
  inset?: RowInset;
  className?: string;
}) {
  const mainRef = useRef<HTMLButtonElement>(null);
  const afterMenu = useRef<(() => void) | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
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
    <ContextMenu onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>
        <NavTreeRowTooltip content={rowStateLabel(row.mark, row.item)}>
          <div
            data-testid="nav-tree-row"
            data-session-id={row.sessionId}
            data-active={row.open ? "true" : "false"}
            data-nav-tree-alert={alert ? "row" : undefined}
            onClick={onOpen}
            className={cn(
              TREE_LINE,
              "group relative h-8 cursor-pointer transition-colors select-none",
              "has-[[data-row-main]:focus-visible]:outline-2 has-[[data-row-main]:focus-visible]:-outline-offset-2 has-[[data-row-main]:focus-visible]:outline-accent",
              row.open
                ? "bg-muted"
                : menuOpen
                  ? "bg-muted/60"
                  : "hover:bg-muted/60",
              className,
            )}
          >
            {INSET[inset]}
            <span className={AVATAR_COLUMN}>
              <NavTreeMark mark={row.mark} />
            </span>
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
            {aside}
            <div className={ACTION_COLUMN}>
              <RowActionsMenu
                label="More actions"
                testId="nav-tree-row-menu"
                dense
                stopPropagation
                onOpenChange={setMenuOpen}
                contentProps={{
                  onClick: (event) => event.stopPropagation(),
                  onCloseAutoFocus: runAfterMenu,
                }}
              >
                <NavTreeRowMenuItems menu="dropdown" {...menu} />
              </RowActionsMenu>
            </div>
          </div>
        </NavTreeRowTooltip>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={runAfterMenu}>
        <NavTreeRowMenuItems menu="context" {...menu} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
