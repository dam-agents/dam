import { Add } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { FOCUS_RING } from "@/components/ui/focus-ring";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import type { AgentView } from "../../../types.js";
import {
  AgentAvatar,
  avatarMood,
} from "../../agents/components/avatar/agent-avatar.js";
import { OrderDropIndicator } from "../../agents/components/order-drop-indicator.js";
import { RestrictedAgentIcon } from "../../agents/components/restricted-agent-icon.js";
import { SharedAgentIcon } from "../../agents/components/shared-agent-icon.js";
import { useOrderDrag } from "../../agents/hooks/use-order-drag.js";
import {
  editorsOf,
  isOwnAgent,
  isSharedAgent,
} from "../../agents/lib/agent-editors.js";
import type { OrderDrop } from "../../agents/lib/sidebar-order.js";
import {
  ACTION_COLUMN,
  AVATAR_COLUMN,
  FOLD_COLUMN,
  TREE_LINE,
} from "./nav-tree-columns.js";

const TOOLTIP_SIDE = "top";

interface Props {
  agent: AgentView;
  orderScope: string;
  folded: boolean;
  hasRows: boolean;
  alert: boolean;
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
 * action. A folded group with an unread or failed Session marks its header for
 * the tree's unread pills. The + starts a new session with the Agent, where
 * the person may, and the ⋮ holds the Agent's own actions. Only an own Agent
 * shared with editors shows the people icon, which opens its People settings.
 * The header's hints open above it, so none covers the header's controls or
 * the group's rows. The header sticks to the top while its group scrolls, and
 * an own Agent's header carries the drag and Alt+Up and Alt+Down of the
 * Agents' manual order, taking a drop only from a header of its own level
 * (`orderScope`); a Shared Agent's takes no drop from it.
 */
export function NavTreeGroupHeader({
  agent,
  orderScope,
  folded,
  hasRows,
  alert,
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
    scope: orderScope,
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
      data-nav-tree-alert={alert ? "header" : undefined}
      className={cn(
        "group sticky top-0 z-raised py-1.5",
        stickyHeaderClassName,
        TREE_LINE,
        "mx-0",
      )}
    >
      {hasRows ? (
        <Tooltip content={folded ? "Unfold" : "Fold"} side={TOOLTIP_SIDE}>
          <button
            type="button"
            onClick={onToggleFold}
            aria-label={foldLabel}
            aria-expanded={!folded}
            data-testid="nav-tree-fold"
            className={cn(
              FOLD_COLUMN,
              "h-5 rounded text-muted-foreground hover:text-foreground",
              FOCUS_RING,
            )}
          >
            <DisclosureChevron open={!folded} size={14} />
          </button>
        </Tooltip>
      ) : (
        <span aria-hidden className={FOLD_COLUMN} />
      )}
      <span className={AVATAR_COLUMN}>
        <AgentAvatar
          name={agent.name}
          avatar={agent.avatar}
          mood={avatarMood(undefined, agent)}
          size={24}
        />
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
              "line-clamp-2 min-w-0 rounded text-left text-sm font-semibold break-words text-foreground",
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
              "line-clamp-2 min-w-0 rounded text-left text-sm font-semibold break-words text-foreground",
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
            className="line-clamp-2 min-w-0 text-sm font-semibold break-words text-foreground"
          >
            {agent.name}
          </span>
        )}
        {agent.restricted && <RestrictedAgentIcon />}
        {isOwnAgent(agent) && isSharedAgent(agent) && (
          <SharedAgentIcon
            editors={editorsOf(agent.access)}
            onOpen={onOpenPeople}
          />
        )}
      </span>
      {stopped !== null && (
        <Tooltip content={stopped} side={TOOLTIP_SIDE}>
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
        <Tooltip content="New session" side={TOOLTIP_SIDE}>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onNew}
            aria-label={`New session with ${agent.name}`}
            data-testid="nav-tree-new-session"
            className="shrink-0 text-muted-foreground"
          >
            <Add size={16} />
          </Button>
        </Tooltip>
      )}
      <div className={ACTION_COLUMN}>{actions}</div>
      <OrderDropIndicator at={drag.indicator} />
    </div>
  );
}
