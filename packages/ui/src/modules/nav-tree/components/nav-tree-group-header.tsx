import { Add } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { FOCUS_RING } from "@/components/ui/focus-ring";
import { HOVER_ACTION } from "@/components/ui/hover-action";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import type { AgentView } from "../../../types.js";
import {
  AgentAvatar,
  avatarMood,
} from "../../agents/components/avatar/agent-avatar.js";
import { OrderDropIndicator } from "../../agents/components/order-drop-indicator.js";
import { SharedAgentIcon } from "../../agents/components/shared-agent-icon.js";
import { useOrderDrag } from "../../agents/hooks/use-order-drag.js";
import { isOwnAgent, isSharedAgent } from "../../agents/lib/agent-editors.js";
import type { OrderDrop } from "../../agents/lib/sidebar-order.js";
import type { GroupBadge } from "../lib/group-alerts.js";
import { NavTreeBadge } from "./nav-tree-badge.js";

interface Props {
  agent: AgentView;
  folded: boolean;
  hasRows: boolean;
  badge: GroupBadge | null;
  stopped: string | null;
  orderReady: boolean;
  stickyHeaderClassName: string;
  onToggleFold: () => void;
  onOpenName?: () => void;
  onNew: (() => void) | null;
  onMove: (agentId: string, drop: OrderDrop) => void;
  onStep: (agentId: string, step: -1 | 1) => void;
  onOpenPeople: () => void;
  actions: ReactNode;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the header of one Agent's group in the tree. A
 * click on the name or the arrow folds or unfolds the group, and an Agent with
 * no rows shows no arrow; a group that cannot unfold may give its name its own
 * action. A folded group's avatar carries its badge. The + starts a new
 * session with the Agent, where the person may, and the ⋮ holds the Agent's
 * own actions. The header sticks to the top while its group scrolls, and an
 * own Agent's header carries the drag and Alt+Up and Alt+Down of the Agents'
 * manual order; a Shared Agent's takes no drop from it.
 */
export function NavTreeGroupHeader({
  agent,
  folded,
  hasRows,
  badge,
  stopped,
  orderReady,
  stickyHeaderClassName,
  onToggleFold,
  onOpenName,
  onNew,
  onMove,
  onStep,
  onOpenPeople,
  actions,
}: Props) {
  const drag = useOrderDrag({
    scope: isOwnAgent(agent) ? "agents" : "shared-agents",
    id: agent.id,
    ready: orderReady,
    onMove,
    onStep,
  });
  const foldLabel = `${folded ? "Unfold" : "Fold"} ${agent.name}`;
  return (
    <div
      {...drag.dragProps}
      data-testid="nav-tree-group-header"
      data-agent-id={agent.id}
      data-nav-tree-alert={badge?.kind === "count" ? "header" : undefined}
      className={cn(
        "group sticky top-0 z-raised flex items-center gap-1.5 py-1.5",
        stickyHeaderClassName,
        "pr-2 pl-3",
      )}
    >
      {hasRows ? (
        <button
          type="button"
          onClick={onToggleFold}
          aria-label={foldLabel}
          aria-expanded={!folded}
          data-testid="nav-tree-fold"
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground",
            FOCUS_RING,
          )}
        >
          <DisclosureChevron open={!folded} size={14} />
        </button>
      ) : (
        <span aria-hidden className="size-5 shrink-0" />
      )}
      <span className="relative flex shrink-0">
        <AgentAvatar
          name={agent.name}
          avatar={agent.avatar}
          mood={avatarMood(undefined, agent)}
          size={24}
        />
        {badge && <NavTreeBadge badge={badge} />}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        {hasRows ? (
          <button
            type="button"
            onClick={onToggleFold}
            aria-expanded={!folded}
            aria-keyshortcuts={
              orderReady ? "Alt+ArrowUp Alt+ArrowDown" : undefined
            }
            title={agent.name}
            data-testid="nav-tree-group-name"
            className={cn(
              "line-clamp-2 min-w-0 rounded text-left text-sm font-medium break-words text-foreground",
              FOCUS_RING,
            )}
          >
            {agent.name}
          </button>
        ) : onOpenName ? (
          <button
            type="button"
            onClick={onOpenName}
            title={agent.name}
            data-testid="nav-tree-group-name"
            className={cn(
              "line-clamp-2 min-w-0 rounded text-left text-sm font-medium break-words text-foreground",
              FOCUS_RING,
            )}
          >
            {agent.name}
            {agent.disabled && <span className="sr-only"> (disabled)</span>}
          </button>
        ) : (
          <span
            title={agent.name}
            data-testid="nav-tree-group-name"
            className="line-clamp-2 min-w-0 text-sm font-medium break-words text-foreground"
          >
            {agent.name}
          </span>
        )}
        {isSharedAgent(agent) && (
          <SharedAgentIcon
            editors={agent.access.editors}
            onOpen={onOpenPeople}
          />
        )}
      </span>
      {stopped !== null && (
        <Tooltip content={stopped}>
          <span
            role="img"
            aria-label={stopped}
            data-testid="nav-tree-agent-stopped"
            className="flex size-4 shrink-0 items-center justify-center"
          >
            <span className="size-2 rounded-full bg-danger" />
          </span>
        </Tooltip>
      )}
      {onNew && (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onNew}
          aria-label={`New session with ${agent.name}`}
          title="New session"
          data-testid="nav-tree-new-session"
          className="shrink-0 text-muted-foreground"
        >
          <Add size={16} />
        </Button>
      )}
      <div className={cn("flex shrink-0 items-center", HOVER_ACTION)}>
        {actions}
      </div>
      <OrderDropIndicator at={drag.indicator} />
    </div>
  );
}
