import { Information } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { Callout } from "@/components/ui/callout";
import { cn } from "@/lib/utils";

import { getBrand } from "../../../brand.js";
import { useParentAgent, useSubAgents } from "../hooks/use-sub-agents.js";
import { AgentNames } from "./agent-names.js";

type CopiedOn = "providers" | "connections" | "network";

const COPIED: Record<
  CopiedOn,
  {
    fromParent: (brand: string) => string;
    fromThis: (brand: string) => string;
    notCopied: string;
  }
> = {
  providers: {
    fromParent: () => "one of its parent's providers",
    fromThis: () => "one of this agent's providers",
    notCopied: "",
  },
  connections: {
    fromParent: (brand) => `the ${brand} connection (if its parent held it)`,
    fromThis: (brand) => `the ${brand} connection (if this agent held it)`,
    notCopied: " No other connection was copied.",
  },
  network: {
    fromParent: () => "its parent's web search control",
    fromThis: () => "this agent's web search control",
    notCopied: " No network rule was copied.",
  },
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: The standing reminder that what a sub-agent
 * holds from its parent is a copy, taken when it was made, and what part of
 * this page that copy covers. On a sub-agent it names the parent; on an Agent
 * with sub-agents it names them. Either way a change on this page stays on
 * this Agent. It informs and never blocks; a removal that the sub-agents
 * could follow asks on its own.
 */
export function SubAgentCopyNotice({
  agentId,
  section,
  className,
}: {
  agentId: string;
  section: CopiedOn;
  className?: string;
}) {
  const parent = useParentAgent(agentId);
  const subAgents = useSubAgents(agentId);
  const brand = getBrand().name;
  const copied = COPIED[section];
  if (parent)
    return (
      <CopyCallout className={className}>
        This agent is a sub-agent of{" "}
        <AgentNames agents={[parent]} section={section} />. It got a copy of{" "}
        {copied.fromParent(brand)} when it was made, and a change to its parent
        does not reach it.{copied.notCopied}
      </CopyCallout>
    );
  if (subAgents.length === 0) return null;
  const one = subAgents.length === 1;
  return (
    <CopyCallout className={className}>
      {one ? "Its sub-agent " : "Its sub-agents "}
      <AgentNames agents={subAgents} section={section} />
      {one ? " got a copy" : " each got a copy"} of {copied.fromThis(brand)}{" "}
      when {one ? "it was" : "they were"} made. A change here does not reach{" "}
      {one ? "it" : "them"}.{copied.notCopied}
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
