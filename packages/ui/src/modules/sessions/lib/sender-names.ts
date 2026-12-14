import type { Sender } from "agent-runtime-api";
import type { AgentAccess } from "api-server-api";

export interface SenderNames {
  viewerSub: string | undefined;
  nameOf: (sender: Sender) => string;
  otherName: (sender: Sender | null | undefined) => string | null;
}

/** UNIT_BOUNDARY_DESCRIPTION: the parent of the Agent the session runs in, the one Agent that sends it prompts: its id, and its name when the viewer lists it. */
export interface ParentSender {
  id: string;
  name: string | null;
}

const AN_AGENT = "An agent";

/**
 * UNIT_BOUNDARY_DESCRIPTION: how the chat and the session lists name a
 * Sender: "You" for the viewer, else the email recorded when they acted. A
 * Sender who is an Agent, the parent of the Agent the session runs in, is
 * named by its name, or "An agent" when the viewer does not list it; never by
 * its id. Any other Sender with no email signed in with an API key, which
 * only the owner can use, so an editor sees the owner's email there.
 * `otherName` is null for the viewer and for no one, which is where nothing
 * is shown.
 */
export function senderNames(
  viewerSub: string | undefined,
  access: AgentAccess | undefined,
  parent: ParentSender | null = null,
): SenderNames {
  const fallback =
    access?.role === "editor" ? (access.ownerEmail ?? undefined) : undefined;
  const nameOf = (sender: Sender): string => {
    if (sender.sub === viewerSub) return "You";
    if (sender.email !== undefined) return sender.email;
    if (sender.sub === parent?.id) return parent.name ?? AN_AGENT;
    return fallback ?? "Someone else";
  };
  return {
    viewerSub,
    nameOf,
    otherName: (sender) =>
      sender === null || sender === undefined || sender.sub === viewerSub
        ? null
        : nameOf(sender),
  };
}
