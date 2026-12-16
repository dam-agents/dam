import { Locked } from "@carbon/icons-react";
import type { SyntheticEvent } from "react";

import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

import {
  RESTRICTED_AGENT_INSIDE,
  RESTRICTED_AGENT_POINTS,
} from "../lib/restricted-agent-copy.js";
import { RestrictedAgentPoints } from "./restricted-agent-points.js";

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * UNIT_BOUNDARY_DESCRIPTION: The mark beside a Restricted Agent's name, in its
 * chat, in its settings and on its card. It opens the same summary the person confirmed at creation, and says
 * the choice cannot be undone. A click on it stays with it, so on a card that opens the Agent it
 * opens the summary alone.
 */
export function RestrictedAgentBadge() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Badge
          asChild
          variant="muted"
          className="shrink-0 cursor-pointer gap-1"
        >
          <button
            type="button"
            data-testid="restricted-agent-badge"
            onClick={stop}
          >
            <Locked size={12} aria-hidden />
            Restricted
          </button>
        </Badge>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        tail={false}
        data-testid="restricted-agent-summary"
        onClick={stop}
        className="w-80 p-4 text-sm"
      >
        <p className="font-medium text-foreground">Restricted agent</p>
        <div className="mt-1 text-muted-foreground">
          <p>Its data stays {RESTRICTED_AGENT_INSIDE}. It:</p>
          <RestrictedAgentPoints points={RESTRICTED_AGENT_POINTS} />
          <p className="mt-3">
            Set when the agent was created. It can&apos;t be turned off.
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
