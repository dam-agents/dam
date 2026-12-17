import type { PromptBlock, QueuedPrompt } from "api-server-api";
import { match } from "ts-pattern";

import type { Message } from "../../../types.js";
import {
  applyUpdate,
  withoutQueuedSends,
} from "../../acp/session-projection.js";
import type { AcpUpdate, FrameMeta } from "../../acp/types.js";
import type { CachedLine } from "./session-cache.js";

export interface FollowedConversation {
  messages: Message[];
  queue: QueuedPrompt[];
  turnRunning: boolean;
  turnFailed: boolean;
}

export const NO_CONVERSATION: FollowedConversation = {
  messages: [],
  queue: [],
  turnRunning: false,
  turnFailed: false,
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: How one live frame of a followed Session changes
 * what a follower holds of it, with the chat's own projection: the turn's
 * start and end, the runtime's queue, which takes the place of the sent
 * messages it holds, and everything else drawn into the messages as the
 * chat's update handler draws it. Who sent or decided what, the Session's
 * commands and settings, and a reset, which the follower answers with a new
 * load, leave it as it is.
 */
export function followUpdate(
  conversation: FollowedConversation,
  update: AcpUpdate,
  frame: FrameMeta,
): FollowedConversation {
  const drawn = (): FollowedConversation => ({
    ...conversation,
    messages: applyUpdate(conversation.messages, update, frame),
  });
  return match(update)
    .with({ sessionUpdate: "platform_turn_started" }, () => ({
      ...conversation,
      turnRunning: true,
      turnFailed: false,
    }))
    .with({ sessionUpdate: "platform_turn_ended" }, (ended) => ({
      ...drawn(),
      turnRunning: false,
      turnFailed: ended.error !== undefined,
    }))
    .with({ sessionUpdate: "platform_prompt_started" }, () => ({
      ...drawn(),
      turnFailed: false,
    }))
    .with({ sessionUpdate: "platform_queue_changed" }, ({ items }) => ({
      ...conversation,
      queue: items,
      messages: withoutQueuedSends(conversation.messages, items),
    }))
    .with(
      { sessionUpdate: "platform_sender_recorded" },
      { sessionUpdate: "platform_verdict_recorded" },
      { sessionUpdate: "platform_session_reset" },
      { sessionUpdate: "config_option_update" },
      { sessionUpdate: "available_commands_update" },
      () => conversation,
    )
    .with(
      { sessionUpdate: "user_message_chunk" },
      { sessionUpdate: "agent_message_chunk" },
      { sessionUpdate: "agent_thought_chunk" },
      { sessionUpdate: "tool_call" },
      { sessionUpdate: "tool_call_update" },
      { sessionUpdate: "platform_prompt_accepted" },
      { sessionUpdate: "platform_clipped_replay" },
      { sessionUpdate: "platform_run_started" },
      { sessionUpdate: "plan" },
      { sessionUpdate: "plan_update" },
      { sessionUpdate: "plan_removed" },
      { sessionUpdate: "current_mode_update" },
      { sessionUpdate: "session_info_update" },
      { sessionUpdate: "usage_update" },
      { sessionUpdate: "notice" },
      { sessionUpdate: "session_message" },
      { sessionUpdate: "session_message_chunk" },
      { sessionUpdate: "subagent_update" },
      { sessionUpdate: "compaction_summary_chunk" },
      { sessionUpdate: "compaction_update" },
      drawn,
    )
    .exhaustive(drawn);
}

function anchorsOf(messages: readonly Message[]): (string | null)[] {
  let lastUser = "";
  let ordinal = 0;
  return messages.map((m) => {
    if (m.notice === true) return null;
    if (m.role === "user") {
      lastUser = m.id;
      ordinal = 0;
      return null;
    }
    const anchor = `${lastUser}\u0000${String(ordinal)}`;
    ordinal += 1;
    return anchor;
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A projection gives every reply a new random id,
 * and a follower projects its lines again after each load, a reconnect's
 * catch-up included. A reply keeps the id it had when it sits in the same
 * place, the same ordinal after the same user message, whose id the runtime
 * gives and never changes; so whoever reads the follower's messages by id
 * sees the reply it already has go on, and never a second copy of it. A
 * platform notice, such as the one for a turn a restart cut off, comes and
 * goes between loads, so it neither takes a reply's place nor counts.
 */
export function keepReplyIds(
  previous: readonly Message[],
  next: Message[],
): Message[] {
  const previousAnchors = anchorsOf(previous);
  const kept = new Map<string, string>();
  previous.forEach((m, i) => {
    const anchor = previousAnchors[i];
    if (anchor) kept.set(anchor, m.id);
  });
  if (kept.size === 0) return next;
  const nextAnchors = anchorsOf(next);
  return next.map((m, i) => {
    const anchor = nextAnchors[i];
    const id = anchor ? kept.get(anchor) : undefined;
    return id === undefined || id === m.id ? m : { ...m, id };
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The echo of the follower's own prompt, as the
 * runtime logs it: one user message chunk per prompt block, under the prompt
 * id. The runtime sends a prompt that starts at once to every viewer but the
 * socket that sent it, unless that socket loaded with its own echoes asked
 * for, and a Session the follower started has had no load. So the follower
 * keeps and draws these lines itself, as the chat keeps the echo it asked
 * for, and a later load replays the runtime's own copy as the same message.
 */
export function ownEchoLines(
  promptId: string,
  prompt: readonly PromptBlock[],
  at: string,
): CachedLine[] {
  return prompt.map((content) => ({
    update: {
      sessionUpdate: "user_message_chunk",
      content,
      messageId: promptId,
    },
    frame: { at },
  }));
}
