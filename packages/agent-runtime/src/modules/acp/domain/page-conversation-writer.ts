import { parsePageConversationKey, SessionType } from "api-server-api";

export const PAGE_CONVERSATION_WRITE_REFUSED = {
  code: -32602,
  message: "Only the owner of this page's chat can write in it.",
} as const;

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a Session takes a prompt, a steer, a
 * queue edit or a change of its settings from the Sender that the chat relay
 * stamped on it. Every Session but a Page Conversation takes it from anyone
 * who may write in the Session. A Page Conversation's page shows every
 * message in it as the owner's, and its mode is the owner's tool approval, so
 * it takes one only from the owner that its key names. An Agent Editor, a
 * parent Agent or a schedule may still reach the Session, so a frame with no
 * stamped Sender is refused too, as is a Session whose key names nobody.
 */
export function takesSender(
  session: { type?: string; threadTs?: string } | undefined,
  sender: { sub: string } | null,
): boolean {
  if (session?.type !== SessionType.PageConversation) return true;
  const key =
    session.threadTs === undefined
      ? null
      : parsePageConversationKey(session.threadTs);
  return key !== null && sender !== null && sender.sub === key.ownerSub;
}
