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
  onSelect: () => void;
}

export function AgentPickerCard({
  agent,
  display,
  usage,
  selected,
  activeSchedules,
  onSelect,
}: Props) {
  return (
    <CardButton
      selected={selected}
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
