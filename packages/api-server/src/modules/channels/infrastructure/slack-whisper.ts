import type {
  SlackBlock,
  SlackMessage,
  SlackMessageMetadata,
  SlackWorkspace,
} from "./slack-gateway.js";

const WHISPER_SESSION_METADATA = "agent_whisper_session";

const WHISPER_OPEN_ACTION = "whisper:open";

export interface WhisperSession {
  agentId: string;
  origin: string;
  originWorkspace: SlackWorkspace | null;
  user: string;
  checksMembership: boolean;
}

export function whisperSessionMetadata(
  session: WhisperSession,
): SlackMessageMetadata {
  return {
    eventType: WHISPER_SESSION_METADATA,
    payload: {
      agent_id: session.agentId,
      origin: session.origin,
      ...(session.originWorkspace !== null
        ? { origin_workspace: session.originWorkspace }
        : {}),
      user: session.user,
      checks_membership: session.checksMembership,
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: what the root of a thread is, in three states.
 * `whisper` is this app's own whisper post, recognized by its metadata first:
 * Slack re-sends a history read with `bot_id` set even on the app's own posts,
 * so a bot marker is no reason to stop looking. `ordinary` is a person's own
 * message, which is what routing always took a conversation's own reply for.
 * Everything else is `unknown`: no root at all, a bot identity Slack did not give
 * (so a platform post cannot be told from a stranger's), or a post whose payload
 * this release cannot read.
 */
export type WhisperRootState =
  | { state: "whisper"; session: WhisperSession }
  | { state: "ordinary" }
  | { state: "unknown" };

export function whisperRootState(
  root: SlackMessage | null,
  botUserId: string | null,
): WhisperRootState {
  if (!root || !botUserId) return { state: "unknown" };
  /* UNIT_BOUNDARY_DESCRIPTION: anything a bot posted is read as this app's own
   * whisper when its payload says so and is unreadable otherwise; it is never
   * somebody's ordinary message, whatever the bot marker says. */
  if (root.botId !== undefined || root.user === botUserId) {
    const session = parseWhisperSession(root, botUserId);
    return session ? { state: "whisper", session } : { state: "unknown" };
  }
  return typeof root.user === "string"
    ? { state: "ordinary" }
    : { state: "unknown" };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a thread's root is positively a person's own
 * ordinary message, which is the only kind a DM change may be proposed in. The
 * app's own posts, another bot's posts, a message whose author Slack did not give
 * and one whose metadata this release cannot read are all refused, because a
 * conservative reading here costs only an offer.
 */
export function ordinaryRootForBroker(
  root: SlackMessage | null,
  botUserId: string | null,
): boolean {
  return (
    root !== null &&
    botUserId !== null &&
    typeof root.user === "string" &&
    root.user !== botUserId &&
    root.botId === undefined &&
    root.metadata?.eventType !== WHISPER_SESSION_METADATA
  );
}

export function parseWhisperSession(
  root: SlackMessage,
  botUserId: string | null,
): WhisperSession | null {
  if (!botUserId || root.user !== botUserId) return null;
  if (root.metadata?.eventType !== WHISPER_SESSION_METADATA) return null;
  const {
    agent_id: agentId,
    origin,
    origin_workspace: originWorkspace,
    user,
    checks_membership: checksMembership,
  } = root.metadata.payload;
  if (
    typeof agentId !== "string" ||
    typeof origin !== "string" ||
    typeof user !== "string"
  )
    return null;
  return {
    agentId,
    origin,
    originWorkspace:
      typeof originWorkspace === "string" ? originWorkspace : null,
    user,
    checksMembership: checksMembership === true,
  };
}

export function whisperQuestionText(message: string): string {
  const quoted = message
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `Your question:\n${quoted}`;
}

export function whisperOpenedReply(
  agentName: string,
  link: string | null,
  note = "",
): { text: string; blocks?: SlackBlock[] } {
  const text = `Whisper with \`${agentName}\` opened in your DMs.${note}`;
  if (!link) return { text };
  return {
    text,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text },
        accessory: {
          type: "button",
          action_id: WHISPER_OPEN_ACTION,
          text: { type: "plain_text", text: "Open" },
          url: link,
        },
      },
    ],
  };
}
