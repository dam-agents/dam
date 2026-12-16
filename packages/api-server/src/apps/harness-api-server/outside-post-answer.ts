import { match } from "ts-pattern";
import {
  OUTSIDE_POST_REQUESTS_PENDING_MAX,
  OUTSIDE_POST_TEXT_MAX,
  type OutsidePostRequested,
} from "../../modules/approvals/services/outside-post-requests.js";

function hoursLeft(expiresAt: Date, now: number): string {
  const hours = Math.max(
    1,
    Math.round((expiresAt.getTime() - now) / 3_600_000),
  );
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what the post tool tells an Agent whose post was
 * meant for a Slack conversation it is not connected to. The post was not
 * made. The text says whether the owner was asked, that the platform posts
 * the message itself if the owner approves, and that the Agent must neither
 * send it again nor send it somewhere else, so an unattended run does not
 * pick another conversation on its own. */
export function outsidePostAnswer(
  target: {
    conversationId: string;
    label?: string | undefined;
    restricted?: true | undefined;
  },
  requested: OutsidePostRequested,
  now: number = Date.now(),
): string {
  const name = target.label ?? target.conversationId;
  const notConnected = target.restricted
    ? `Not posted. You are a restricted agent, and ${name} is not your owner's DM, so your owner has to approve this post.`
    : `Not posted. ${name} is not a conversation you are connected to, so your owner has to approve this post.`;
  return match(requested)
    .with({ kind: "filed" }, ({ joined, expiresAt, approvalId }) =>
      [
        notConnected,
        joined
          ? "This same post already waits for their answer."
          : "The post now waits for their answer.",
        `If they approve it within ${hoursLeft(expiresAt, now)}, the platform posts it there for you, exactly as you wrote it.`,
        "Do not send it again, and do not post it into another conversation instead.",
        `If someone is waiting for the result, tell them the post waits for your owner's approval, and give them the approval id ${approvalId} so they can answer it from the command line.`,
      ].join(" "),
    )
    .with({ kind: "too-many" }, () =>
      [
        notConnected,
        `You already have ${OUTSIDE_POST_REQUESTS_PENDING_MAX} such posts waiting for their answer, so this one was not added.`,
        "Do not post it into another conversation instead.",
      ].join(" "),
    )
    .with({ kind: "too-long" }, () =>
      [
        notConnected,
        `A post that waits for approval holds at most ${OUTSIDE_POST_TEXT_MAX} characters, and this one is longer, so it was not added.`,
        "Shorten it and send it again; do not post it into another conversation instead.",
      ].join(" "),
    )
    .exhaustive();
}
