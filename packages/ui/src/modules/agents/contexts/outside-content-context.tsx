import { createContext, type ReactNode, useContext, useMemo } from "react";

import { useInsideHosts } from "../../egress-rules/api/queries.js";
import { useAgents } from "../api/queries.js";
import {
  type OutsideContent,
  outsideContentOf,
} from "../lib/outside-content.js";

export interface ContentScope {
  outside: OutsideContent;
  insideHosts: readonly string[] | undefined;
}

const HELD: ContentScope = { outside: "held", insideHosts: undefined };
const ALLOWED: ContentScope = { outside: "allowed", insideHosts: undefined };

const ContentScopeContext = createContext<ContentScope>(HELD);

/* UNIT_BOUNDARY_DESCRIPTION: the scope of the content shown here: whether it may load from outside, and the hosts inside the organization its links open without a question. Content that no scope wraps is held, so a new place that shows what an Agent wrote loads nothing from outside until it names the Agent. */
export function useContentScope(): ContentScope {
  return useContext(ContentScopeContext);
}

export function useOutsideContent(): OutsideContent {
  return useContentScope().outside;
}

/* UNIT_BOUNDARY_DESCRIPTION: wraps text the platform itself wrote, such as its terms or a catalog's skill page, which loads what it names. */
export function PlatformContentScope({ children }: { children: ReactNode }) {
  return (
    <ContentScopeContext.Provider value={ALLOWED}>
      {children}
    </ContentScopeContext.Provider>
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope of what one Agent wrote, for code outside the tree that shows it, such as the action of a toast. */
export function useAgentContentScope(agentId: string | null): ContentScope {
  const { data: agents } = useAgents();
  const outside = outsideContentOf(agents, agentId);
  const { data: insideHosts } = useInsideHosts(outside === "held");
  return useMemo(
    () => (outside === "allowed" ? ALLOWED : { outside, insideHosts }),
    [outside, insideHosts],
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: wraps everything one Agent wrote, a chat, a file preview or a skill page, so each image, media file and link inside follows that Agent's mark. */
export function AgentContentScope({
  agentId,
  children,
}: {
  agentId: string | null;
  children: ReactNode;
}) {
  const scope = useAgentContentScope(agentId);
  return (
    <ContentScopeContext.Provider value={scope}>
      {children}
    </ContentScopeContext.Provider>
  );
}
