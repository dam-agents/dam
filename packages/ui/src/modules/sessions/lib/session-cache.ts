import type { Message } from "../../../types.js";

const BYTES_CAP = 20 * 1024 * 1024;

interface Entry {
  messages: Message[];
  bytes: number;
}

const entries = new Map<string, Entry>();
const epochs = new Map<string, number>();
let totalBytes = 0;

const keyOf = (agentId: string, sessionId: string) => `${agentId}:${sessionId}`;

function sizeOf(messages: readonly Message[]): number {
  let bytes = 0;
  for (const m of messages) {
    for (const part of m.parts) {
      if ("text" in part && typeof part.text === "string")
        bytes += part.text.length;
      else bytes += 256;
    }
    bytes += 128;
  }
  return bytes;
}

function drop(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  totalBytes -= entry.bytes;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The browser's memory of the Sessions it showed in
 * this tab, so returning to one draws its conversation at once, with no
 * spinner, while the load catches up and swaps in what the runtime has. It
 * keeps the projected messages of the tail on screen per agent and Session,
 * capped near 20 MB of text across Sessions, the least recently shown one going
 * first. It lives in memory only: a page reload or a sign-out starts it empty,
 * and nothing of a conversation is written to browser storage. Forgetting a
 * Session moves its epoch on, so a write planned before the forget, such as a
 * delayed one, is refused rather than putting a deleted or reset copy back.
 */
export const sessionCache = {
  read(agentId: string, sessionId: string): Message[] | null {
    const key = keyOf(agentId, sessionId);
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entries.set(key, entry);
    return entry.messages;
  },

  epoch(agentId: string, sessionId: string): number {
    return epochs.get(keyOf(agentId, sessionId)) ?? 0;
  },

  write(
    agentId: string,
    sessionId: string,
    messages: Message[],
    epoch?: number,
  ): void {
    const key = keyOf(agentId, sessionId);
    if (epoch !== undefined && epoch !== (epochs.get(key) ?? 0)) return;
    drop(key);
    const kept = messages.filter((m) => !m.queued && !m.unconfirmed);
    if (kept.length === 0) return;
    const bytes = sizeOf(kept);
    if (bytes > BYTES_CAP) return;
    entries.set(key, { messages: kept, bytes });
    totalBytes += bytes;
    for (const oldest of entries.keys()) {
      if (totalBytes <= BYTES_CAP) break;
      drop(oldest);
    }
  },

  forget(agentId: string, sessionId: string): void {
    const key = keyOf(agentId, sessionId);
    drop(key);
    epochs.set(key, (epochs.get(key) ?? 0) + 1);
  },

  clear(): void {
    entries.clear();
    totalBytes = 0;
  },
};
