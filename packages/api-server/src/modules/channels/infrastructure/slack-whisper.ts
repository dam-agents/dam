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
 * `whisper` is the platform's own whisper post, read whole. `ordinary` is a
 * person's own message, which is what a request in a DM thread needs. Everything
 * else is `unknown`: no root at all, a bot identity Slack did not give (so a
 * platform post cannot be told from a person's), or a platform post whose
 * payload is not what this release writes. Unknown is never treated as trust.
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
  /* UNIT_BOUNDARY_DESCRIPTION: a root whose author Slack did not give, or one a
   * bot posted, cannot be told from a platform post of another install, so it is
   * unknown and never treated as a person's own message. */
  if (typeof root.user !== "string" || root.botId !== undefined)
    return { state: "unknown" };
  if (root.user !== botUserId) return { state: "ordinary" };
  if (root.metadata?.eventType !== WHISPER_SESSION_METADATA)
    return { state: "unknown" };
  const session = parseWhisperSession(root, botUserId);
  return session ? { state: "whisper", session } : { state: "unknown" };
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
