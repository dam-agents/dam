import { Button } from "@/components/ui/button";

import type { AgentView } from "../../../types.js";
import { useAgentManagement } from "../../sandboxes/hooks/use-agent-management.js";
import { ChatColumn } from "../../sessions/components/chat-column.js";
import { holds } from "../lib/agent-permissions.js";
import { disabledHeadline } from "../lib/disabled-headline.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the notice above the composer of a disabled
 * Agent: it says who disabled it and when, that it does not reply or run
 * schedules, and offers Enable to a viewer who may turn it back on; anyone
 * else reads who can.
 */
export function AgentDisabledNotice({ agent }: { agent: AgentView }) {
  const management = useAgentManagement();
  const mayEnable = holds(agent.access, "availability:manage");
  return (
    <div
      className="px-2 @xs/chat:px-4 @xl/chat:px-8"
      data-testid="agent-disabled-notice"
    >
      <ChatColumn>
        <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/50 py-3 pr-3 pl-5">
          <p className="min-w-0 text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">
              {disabledHeadline(agent)}
            </span>{" "}
            {mayEnable
              ? "It won't reply or run schedules."
              : "It won't reply or run schedules until its owner enables it."}
          </p>
          {mayEnable && (
            <Button
              size="sm"
              className="shrink-0"
              disabled={management.togglingDisabled}
              onClick={() => management.enable(agent)}
            >
              Enable
            </Button>
          )}
        </div>
      </ChatColumn>
    </div>
  );
}
