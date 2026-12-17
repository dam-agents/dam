import type { PageConversationName } from "api-server-api";
import { match } from "ts-pattern";

import type { PageAgentState } from "./page-data.js";
import { shortenedSessionTitle } from "./viewer-bridge.js";

export type PageConversationRefusal =
  "past-version" | "agent-gone" | "invalid-request";

export type PageConversationAccess =
  | { allowed: true; agentId: string }
  | { allowed: false; reason: PageConversationRefusal };

/**
 * UNIT_BOUNDARY_DESCRIPTION: a Page Conversation's title names the page,
 * then says it is the page's chat and which one, so the session list never
 * shows it with the same title as the Session a page's prompt with the same
 * conversation name opens.
 */
export function pageConversationTitle(
  artifactTitle: string,
  name: PageConversationName,
): string {
  return shortenedSessionTitle(artifactTitle, ` · chat · ${name}`);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a page's conversation may open, decided
 * by owner scoping alone. Only the owner of an interactive HTML page that an
 * Agent published may open one, on the latest version, while the Agent is
 * live. A caller who is not the owner gets the refusal of a page that cannot
 * chat, so they learn nothing about the page. It reads no feature flag: a flag
 * never gates an endpoint, so the app, not the server, refuses a page whose
 * owner has the feature off or that was not shown sealed.
 */
export function pageConversationAccess(input: {
  kind: string;
  interactive: boolean;
  agentId: string | null;
  latestVersion: boolean;
  callerIsOwner: boolean;
  pageAgent: PageAgentState;
}): PageConversationAccess {
  const { agentId } = input;
  if (
    input.kind !== "html" ||
    !input.interactive ||
    agentId === null ||
    !input.callerIsOwner
  )
    return { allowed: false, reason: "invalid-request" };
  if (!input.latestVersion) return { allowed: false, reason: "past-version" };
  return match(input.pageAgent)
    .with("live", (): PageConversationAccess => ({ allowed: true, agentId }))
    .with("disabled", "deleted", (): PageConversationAccess => ({
      allowed: false,
      reason: "agent-gone",
    }))
    .exhaustive();
}
