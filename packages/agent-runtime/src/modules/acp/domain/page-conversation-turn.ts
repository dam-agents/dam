import { parsePageConversationKey } from "api-server-api";

const plain = (text: string): string =>
  text.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the agent is told on each turn of a Page
 * Conversation. It names the page by the artifact id and the conversation's
 * name in the Session's key, which nobody renames, and by the Session's title
 * only as an extra, with every angle bracket and line break taken out so a
 * title cannot close the block. It says that the owner reads the Session from
 * the page, which shows them all the agent writes and each tool call's title
 * but never its thinking or a tool's result, that a tool call waiting for
 * approval is answered in the app, and that the page itself changes only with
 * its page data or a new version. A blind prompt from a page says the
 * opposite, that nobody reads the reply, so this block exists for this
 * Session type alone.
 */
export function pageConversationContract(session: {
  threadTs?: string;
  customTitle?: string;
}): string {
  const page =
    session.threadTs === undefined
      ? null
      : parsePageConversationKey(session.threadTs);
  const title =
    session.customTitle === undefined ? "" : plain(session.customTitle);
  return [
    "<page-conversation>",
    page === null
      ? "This Session is a conversation of an interactive page you published."
      : `This Session is the conversation "${page.name}" of an interactive page you published, the artifact with id ${page.artifactId}.`,
    ...(title === "" ? [] : [`The Session is titled "${title}".`]),
    "Your owner reads this Session from that page, which shows them " +
      "everything you write, as you write it, and the title of each tool " +
      "call you make, but never your thinking or what a tool returned. They " +
      "may also open this Session in the app.",
    "So put what they need to know in the text of your reply; the page " +
      "shows no chat forms.",
    "A tool call that needs their approval waits until they answer it in " +
      "the app.",
    "To change what the page itself shows, change its page data or publish " +
      "a new version of the artifact.",
    "</page-conversation>",
  ].join("\n");
}
