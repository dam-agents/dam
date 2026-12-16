import { Locked } from "@carbon/icons-react";

import { Badge } from "@/components/ui/badge";
import { CardButton } from "@/components/ui/card-button";

import type { AgentView } from "../../../../types.js";
import type { AgentDisplay } from "../../utils/agent-resolver.js";
import type { AgentUsage } from "../../utils/sandbox-subtitle.js";
import { AgentSummary } from "../agent-summary.js";

interface Props {
  agent: AgentView;
  display: AgentDisplay;
  usage: AgentUsage | null;
  selected: boolean;
  activeSchedules: number;
  /* UNIT_BOUNDARY_DESCRIPTION: why this agent cannot be connected here, said on its card, which then cannot be picked; null for one that can. */
  unavailable?: string | null;
  onSelect: () => void;
}

export function AgentPickerCard({
  agent,
  display,
  usage,
  selected,
  activeSchedules,
  unavailable = null,
  onSelect,
}: Props) {
  return (
    <CardButton
      selected={selected}
      disabled={unavailable !== null}
      onClick={onSelect}
      data-testid="agent-picker-card"
      className="flex w-full items-center gap-3 p-4"
    >
      <AgentSummary
        agent={agent}
        display={display}
        usage={usage}
        inButton
        title={
          agent.restricted ? (
            <span className="flex min-w-0 items-center gap-1.5 md:w-auto">
              <span className="min-w-0 truncate text-base font-medium text-foreground">
                {agent.name}
              </span>
              <Badge
                variant="muted"
                className="shrink-0 gap-1"
                data-testid="agent-picker-restricted"
              >
                <Locked size={12} aria-hidden />
                Restricted
              </Badge>
            </span>
          ) : undefined
        }
        chips={
          activeSchedules > 0 && (
            <Badge variant="muted">
              {activeSchedules} active schedule
              {activeSchedules === 1 ? "" : "s"}
            </Badge>
          )
        }
      />
    </CardButton>
  );
}
