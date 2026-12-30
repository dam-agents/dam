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
