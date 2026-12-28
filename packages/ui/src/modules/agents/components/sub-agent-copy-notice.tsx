import { Information } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { Callout } from "@/components/ui/callout";
import { cn } from "@/lib/utils";

import { getBrand } from "../../../brand.js";
import { useParentAgent, useSubAgents } from "../hooks/use-sub-agents.js";
import { AgentNames } from "./agent-names.js";

type NoticeOn = "providers" | "connections" | "network";

const SAYS: Record<
  NoticeOn,
  (brand: string) => { onSubAgent: string; ofOne: string; ofMany: string }
> = {
  providers: () => ({
    onSubAgent:
      "It holds only providers its parent holds, and it loses a provider when its parent does.",
    ofOne:
      "holds only providers this agent holds, and loses a provider when this agent does.",
    ofMany:
      "hold only providers this agent holds, and lose a provider when this agent does.",
  }),
  connections: (brand) => ({
    onSubAgent: `It holds each connection as its parent holds it. Change what a connection reaches, or its tool access, on its parent: this agent follows at once. It loses a connection when its parent does. The ${brand} connection is each agent's own.`,
    ofOne: `holds connections only as this agent holds them. A change here reaches it at once, and it loses a connection when this agent does. The ${brand} connection is each agent's own.`,
    ofMany: `hold connections only as this agent holds them. A change here reaches them at once, and they lose a connection when this agent does. The ${brand} connection is each agent's own.`,
  }),
  network: () => ({
    onSubAgent:
      "Its network rules are its own, and it reaches only what its parent's rules allow too: a request its parent is not allowed either asks the owner for both. Web search control holds here while it is on for its parent, and its parent's web search rule holds too.",
    ofOne:
      "has network rules of its own, and reaches only what the rules here allow too. Web search control holds on it while it is on here, and the web search rule here holds on it too.",
    ofMany:
      "each have network rules of their own, and reach only what the rules here allow too. Web search control holds on them while it is on here, and the web search rule here holds on them too.",
  }),
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: The standing reminder of how a sub-agent holds
 * what this page lists. Providers and connections it holds only as its parent
 * holds them: a change on the parent reaches it at once, it loses one when
 * its parent does, and only the platform's own connection is each Agent's
 * own. Its network rules are its own, and it reaches only what its parent's
 * rules allow too, or what the owner allows for both. Web search control holds on it while it holds on its
 * parent, and its parent's web search rule holds too. On a sub-agent it
 * names the parent; on an Agent with sub-agents it names them. It informs and
 * never blocks.
 */
export function SubAgentCopyNotice({
  agentId,
  section,
  className,
}: {
  agentId: string;
  section: NoticeOn;
  className?: string;
}) {
  const parent = useParentAgent(agentId);
  const subAgents = useSubAgents(agentId);
  const says = SAYS[section](getBrand().name);
  if (parent)
    return (
      <CopyCallout className={className}>
        This agent is a sub-agent of{" "}
        <AgentNames agents={[parent]} section={section} />. {says.onSubAgent}
      </CopyCallout>
    );
  if (subAgents.length === 0) return null;
  const one = subAgents.length === 1;
  return (
    <CopyCallout className={className}>
      {one ? "Its sub-agent " : "Its sub-agents "}
      <AgentNames agents={subAgents} section={section} />{" "}
      {one ? says.ofOne : says.ofMany}
    </CopyCallout>
  );
}

function CopyCallout({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Callout
      role="status"
      tone="muted"
      size="sm"
      className={cn("flex items-start gap-2.5 text-sm", className)}
      data-testid="sub-agent-copy-notice"
    >
      <Information
        size={16}
        className="mt-0.5 shrink-0 text-muted-foreground"
      />
      <p className="min-w-0 flex-1 text-muted-foreground">{children}</p>
    </Callout>
  );
}
