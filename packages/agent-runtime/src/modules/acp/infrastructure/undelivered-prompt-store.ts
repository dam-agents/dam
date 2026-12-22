import {
  platformUndeliveredPromptSchema,
  type PlatformUndeliveredPrompt,
} from "api-server-api";
import { z } from "zod";

import type { DocumentStoreBackend } from "../../../core/document-store.js";
import { openSessionMapStore } from "./session-map-store.js";

const sessionEntrySchema = z.object({
  prompts: z.array(platformUndeliveredPromptSchema).min(1),
});
type SessionEntry = z.infer<typeof sessionEntrySchema>;

export interface UndeliveredPromptStore {
  readFor(sessionId: string): PlatformUndeliveredPrompt[];
  remember(sessionId: string, prompts: PlatformUndeliveredPrompt[]): void;
  forget(sessionId: string, id: string): boolean;
  forgetSession(sessionId: string): void;
}

function earliest(entry: SessionEntry): string {
  return entry.prompts.reduce(
    (min, p) => (p.recordedAt < min ? p.recordedAt : min),
    entry.prompts[0]?.recordedAt ?? "",
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Keeps the text of prompts that never reached the
 * harness — a queue the Prompt Scheduler dropped, or a send a client could not
 * deliver — so a returning client can send them again. It owns its own
 * document (`.platform/undelivered-prompts.json`) rather than sharing the session
 * metadata one on purpose: that document is rewritten in full on every prompt,
 * so message text living there would be re-serialized on every turn, and a
 * malformed write would reset read state and user text together. Here the
 * document is written only when a prompt is recorded, sent again, or deleted,
 * so holding a prompt's whole content — pasted image bytes included — costs a
 * rare write on this machine's own disk rather than anything per turn.
 * A record outlives session teardown and machine restarts, and goes when the user
 * acts on it, when the Session is deleted, or — the document is byte-capped —
 * when another session's write needs the room: whole sessions evict, oldest
 * first, never the one being written. Each prompt carries when it was sent,
 * so a client can interleave these with the ones it held locally while it
 * could not reach the machine, a retry takes its place in the queue ahead of
 * the prompts sent after it, and its attachments by name, because the
 * files themselves are not kept anywhere this outlives.
 */
export function createUndeliveredPromptStore(
  backend: DocumentStoreBackend,
  now: () => string,
): UndeliveredPromptStore {
  const store = openSessionMapStore(backend, "undelivered-prompts", {
    entrySchema: sessionEntrySchema,
    cap: { sortKey: earliest },
  });

  return {
    readFor(sessionId) {
      return store.get(sessionId)?.prompts ?? [];
    },

    remember(sessionId, prompts) {
      if (prompts.length === 0) return;
      const existing = store.get(sessionId)?.prompts ?? [];
      const fresh = prompts.filter((p) => !existing.some((e) => e.id === p.id));
      if (fresh.length === 0) return;
      const stamped = fresh.map((p) => ({
        ...p,
        recordedAt: p.recordedAt || now(),
      }));
      store.set(sessionId, { prompts: [...existing, ...stamped] });
    },

    forget(sessionId, id) {
      const existing = store.get(sessionId);
      if (existing === undefined) return false;
      const kept = existing.prompts.filter((p) => p.id !== id);
      if (kept.length === existing.prompts.length) return false;
      if (kept.length === 0) store.delete(sessionId);
      else store.writeAll({ ...store.all(), [sessionId]: { prompts: kept } });
      return true;
    },

    forgetSession(sessionId) {
      store.delete(sessionId);
    },
  };
}
