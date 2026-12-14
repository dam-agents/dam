import { Information } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { Callout } from "@/components/ui/callout";
import { cn } from "@/lib/utils";

import type { AgentView } from "../../../types.js";
import {
  useIsSubAgent,
  useParentAgent,
  useSubAgents,
} from "../hooks/use-sub-agents.js";
import { AgentNames } from "./agent-names.js";

type ReachSection = "setup" | "connections" | "network";

const SUB_AGENT_REACH =
  "Its parent can use everything this agent can reach, its connections and network rules included, and so can anyone who can steer its parent.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a sub-agent's General page says about its
 * parent: which Agent it is, with a link to the parent's own General page,
 * what the parent may do with it, that it is deleted with its parent, and
 * that the parent, and whoever steers it, can use all it reaches. A parent
 * the viewer does not list is "another agent", with no link. An Agent with
 * no parent shows, on an Agent with sub-agents, what it reaches through them,
 * and nothing otherwise.
 */
export function SubAgentParentNotice({ agent }: { agent: AgentView }) {
  const parent = useParentAgent(agent.id);
  if (!agent.parentId && !parent)
    return (
      <SubAgentReachNotice
        agentId={agent.id}
        section="setup"
        className="mb-6"
      />
    );
  return (
    <NoticeCallout className="mb-6" testId="sub-agent-parent-notice">
      This agent is a sub-agent of{" "}
      {parent ? (
        <AgentNames agents={[parent]} section="setup" />
      ) : (
        "another agent"
      )}
      . Its parent can run work in it, enter its terminal, give it connections
      the parent holds, copy the parent&apos;s network hosts to it, and delete
      it. It is deleted when its parent is deleted. {SUB_AGENT_REACH}
    </NoticeCallout>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the standing reminder, where an owner grants
 * Connections and network rules, that a parent can use everything its
 * sub-agents reach, and so can anyone who can steer the parent. On a
 * sub-agent it says so of its parent; on an Agent with sub-agents, an
 * Environment included, it names them, each a link to the same section of
 * its own settings. An Agent with neither shows nothing. It informs and
 * never blocks.
 */
export function SubAgentReachNotice({
  agentId,
  section,
  className,
}: {
  agentId: string;
  section: ReachSection;
  className?: string;
}) {
  const isSubAgent = useIsSubAgent(agentId);
  const parent = useParentAgent(agentId);
  const subAgents = useSubAgents(agentId);
  if (isSubAgent || parent)
    return (
      <NoticeCallout className={className} testId="sub-agent-reach-notice">
        {SUB_AGENT_REACH}
      </NoticeCallout>
    );
  if (subAgents.length === 0) return null;
  return (
    <NoticeCallout className={className} testId="sub-agent-reach-notice">
      This agent can use everything its sub-agents can reach, their connections
      and network rules included:{" "}
      <AgentNames agents={subAgents} section={section} />. So can anyone who can
      steer this agent.
    </NoticeCallout>
  );
}

function NoticeCallout({
  children,
  className,
  testId,
}: {
  children: ReactNode;
  className?: string;
  testId: string;
}) {
  return (
    <Callout
      role="status"
      tone="muted"
      size="sm"
      className={cn("flex items-start gap-2.5 text-sm", className)}
      data-testid={testId}
    >
      <Information
        size={16}
        className="mt-0.5 shrink-0 text-muted-foreground"
      />
      <p className="min-w-0 flex-1 text-muted-foreground">{children}</p>
    </Callout>
  );
}
