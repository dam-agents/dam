import { Chemistry } from "@carbon/icons-react";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

import type { AgentView } from "../../../types.js";
import { KitUpdateTag } from "../../starter-kits/components/kit-update-tag.js";
import type { AgentDisplay } from "../utils/agent-resolver.js";
import type { AgentUsage } from "../utils/sandbox-subtitle.js";
import { AgentActionsMenu } from "./agent-actions-menu.js";
import { AgentSummary } from "./agent-summary.js";
import { UpdateAvailableAction } from "./update-available-action.js";

interface Props {
  agent: AgentView;
  display: AgentDisplay;
  working?: boolean;
  usage: AgentUsage | null;
  temporaryCount?: number;
  updatePending: boolean;
  updateBusy: boolean;
  onSelect: () => void;
  onUpdate: () => void;
}

export function AgentRow({
  agent,
  display,
  working,
  usage,
  temporaryCount,
  updatePending,
  updateBusy,
  onSelect,
  onUpdate,
}: Props) {
  return (
    <Card
      data-testid="agent-row"
      onClick={onSelect}
      className={cn(
        "group flex cursor-pointer items-center justify-between gap-3 border border-border p-4 anim-in transition-colors hover:not-has-[button:not([data-row-main]):hover]:bg-muted/40",
        agent.disabled && "bg-muted/30",
      )}
    >
      <AgentSummary
        agent={agent}
        display={display}
        usage={usage}
        working={working}
        title={
          <h2
            className={cn(
              "w-full min-w-0 truncate text-base font-medium text-foreground transition-colors md:w-auto [.group:hover:not(:has(button:not([data-row-main]):hover))_&]:text-primary",
              agent.disabled && "text-muted-foreground",
            )}
          >
            <button
              type="button"
              data-row-main
              className="max-w-full cursor-pointer truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {agent.name}
            </button>
          </h2>
        }
        nameTags={<KitUpdateTag agentId={agent.id} onOpenAgent={onSelect} />}
      >
        {temporaryCount !== undefined && temporaryCount > 0 && (
          <p className="mt-2 flex items-center gap-1.5 border-t border-border pt-2 text-xs text-muted-foreground">
            <Chemistry size={12} className="shrink-0 text-accent" />
            <span className="truncate">
              {temporaryCount} temporary agent
              {temporaryCount === 1 ? "" : "s"} running ·{" "}
              <span className="text-muted-foreground">
                released when the run ends
              </span>
            </span>
          </p>
        )}
      </AgentSummary>
      <div className="flex shrink-0 items-center gap-1">
        <UpdateAvailableAction
          agent={agent}
          pending={updatePending}
          busy={updateBusy}
          onUpdate={onUpdate}
        />
        <AgentActionsMenu agent={agent} />
      </div>
    </Card>
  );
}
