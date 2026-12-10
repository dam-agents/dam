import { Information } from "@carbon/icons-react";

import { Callout } from "@/components/ui/callout";

import type { AgentView } from "../../../types.js";
import { useParentAgent } from "../hooks/use-sub-agents.js";
import { AgentNames } from "./agent-names.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a sub-agent's General page says about its
 * parent: which Agent it is, with a link to the parent's own General page,
 * what the parent may do with it, and that it is deleted with its parent. A
 * parent the viewer does not list is "another agent", with no link. An
 * Agent with no parent shows nothing.
 */
export function SubAgentParentNotice({ agent }: { agent: AgentView }) {
  const parent = useParentAgent(agent.id);
  if (!agent.parentId && !parent) return null;
  return (
    <Callout
      role="status"
      tone="muted"
      size="sm"
      className="mb-6 flex items-start gap-2.5 text-sm"
      data-testid="sub-agent-parent-notice"
    >
      <Information
        size={16}
        className="mt-0.5 shrink-0 text-muted-foreground"
      />
      <p className="min-w-0 flex-1 text-muted-foreground">
        This agent is a sub-agent of{" "}
        {parent ? (
          <AgentNames agents={[parent]} section="setup" />
        ) : (
          "another agent"
        )}
        . Its parent can run work in it, enter its terminal, give it connections
        the parent holds, copy the parent&apos;s network hosts to it, and delete
        it. It is deleted when its parent is deleted.
      </p>
    </Callout>
  );
}
