import type { ConversationServer } from "./page-conversation-host.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a page may chat follows how the document
 * on screen was rendered, never a flag read later. A document rendered
 * without the seal can send what it reads to any server, so each of its
 * conversation calls is refused `not-sealed` before the server is asked,
 * whatever the owner's flags say by then.
 */
export function forShownDocument(
  server: ConversationServer,
  sealed: boolean,
): ConversationServer {
  if (sealed) return server;
  const refused = () =>
    Promise.resolve({ ok: false as const, reason: "not-sealed" as const });
  return { open: refused, list: refused };
}
