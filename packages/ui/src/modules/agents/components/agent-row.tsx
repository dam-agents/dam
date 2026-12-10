import { Card } from "@/components/ui/card";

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
  updatePending,
  updateBusy,
  onSelect,
  onUpdate,
}: Props) {
  return (
    <Card
      data-testid="agent-row"
      onClick={onSelect}
      className="group flex cursor-pointer items-center justify-between gap-3 border border-border p-4 anim-in transition-colors hover:not-has-[button:not([data-row-main]):hover]:bg-muted/40"
    >
      <AgentSummary
        agent={agent}
        display={display}
        usage={usage}
        working={working}
        title={
          <h2 className="w-full min-w-0 truncate text-base font-medium text-foreground transition-colors md:w-auto [.group:hover:not(:has(button:not([data-row-main]):hover))_&]:text-primary">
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
      />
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
