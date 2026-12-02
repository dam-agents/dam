import { createHash } from "node:crypto";
import { createTtlMap } from "../../../core/ttl-map.js";

export const UNDELIVERED_POST_MEMORY_MS = 30 * 60 * 1000;

const PRUNE_ABOVE = 5_000;

export interface UndeliveredPosts {
  note(agentId: string, text: string, conversationId: string): void;
  meantFor(agentId: string, text: string): string | null;
  delivered(agentId: string, text: string): void;
}

function keyOf(agentId: string, text: string): string | null {
  const words = text.trim().replace(/\s+/g, " ");
  if (!words) return null;
  return `${agentId} ${createHash("sha256").update(words).digest("hex")}`;
}

/** UNIT_BOUNDARY_DESCRIPTION: Remembers the conversation an Agent's post was
 *  meant for when Slack refused to take it there. The worker asks it before
 *  each post, so the same message is not sent to another conversation
 *  instead, which is how an unattended run once put a digest into a channel
 *  nobody chose. A message is told apart by its text with white space folded,
 *  so a reworded message is a new one. The entry ends when the message
 *  reaches the conversation it was meant for, or after `ttlMs`, which is
 *  short so that a person who then asks for the same text elsewhere is not
 *  held back for long. A post that waits for the owner's approval is held
 *  back by the approval itself, not here. The state lives in the worker's
 *  memory, so a restart forgets it; the refusal the Agent got already told it
 *  not to post elsewhere. */
export function createUndeliveredPosts(
  opts: { ttlMs?: number; now?: () => number } = {},
): UndeliveredPosts {
  const meant = createTtlMap<string, string>({
    ttlMs: opts.ttlMs ?? UNDELIVERED_POST_MEMORY_MS,
    maxEntries: PRUNE_ABOVE,
    ...(opts.now ? { now: opts.now } : {}),
  });
  return {
    note(agentId, text, conversationId) {
      const key = keyOf(agentId, text);
      if (key) meant.set(key, conversationId);
    },
    meantFor(agentId, text) {
      const key = keyOf(agentId, text);
      return key ? (meant.get(key) ?? null) : null;
    },
    delivered(agentId, text) {
      const key = keyOf(agentId, text);
      if (key) meant.delete(key);
    },
  };
}
