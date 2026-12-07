import {
  platformContinuedFromSchema,
  type PlatformContinuedFrom,
} from "api-server-api";
import { z } from "zod";

import type { DocumentStoreBackend } from "../../../core/document-store.js";
import { openSessionMapStore } from "./session-map-store.js";

const sessionEntrySchema = z.object({
  seed: platformContinuedFromSchema,
  sent: z.boolean(),
  savedAt: z.string(),
});

export interface ContinuedFromStore {
  readFor(sessionId: string): PlatformContinuedFrom | null;
  save(sessionId: string, seed: PlatformContinuedFrom): void;
  takeUnsent(sessionId: string): PlatformContinuedFrom | null;
  markUnsent(sessionId: string): void;
  copy(fromSessionId: string, toSessionId: string, sent: boolean): void;
  forgetSession(sessionId: string): void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Keeps the copy a follow-up chat starts from — the
 * prompt and the result of a finished sub-agent — so every load of that chat
 * can draw it above the conversation, and the harness gets it once, with the
 * chat's first prompt. A session-history provider rebuilds the log from the
 * harness's own store, which holds the copy only inside that first prompt, so
 * the copy has its own document (`.platform/continued-from.json`): a result
 * can be large, and this document is written only when a follow-up chat
 * starts, when its first prompt goes out, and when it is rewound, forked or
 * deleted. `sent` turns true when the copy is
 * framed into a prompt, and back to false when that prompt is dropped or
 * recorded undelivered, which never keeps the copy, so the next prompt carries
 * it again. The document is
 * byte-capped: whole sessions evict, oldest first, never the one being
 * written.
 */
export function createContinuedFromStore(
  backend: DocumentStoreBackend,
  now: () => string,
): ContinuedFromStore {
  const store = openSessionMapStore(backend, "continued-from", {
    entrySchema: sessionEntrySchema,
    cap: { sortKey: (entry) => entry.savedAt },
  });

  return {
    readFor(sessionId) {
      return store.get(sessionId)?.seed ?? null;
    },

    save(sessionId, seed) {
      store.set(sessionId, { seed, sent: false, savedAt: now() });
    },

    takeUnsent(sessionId) {
      const entry = store.get(sessionId);
      if (entry === undefined || entry.sent) return null;
      store.set(sessionId, { ...entry, sent: true });
      return entry.seed;
    },

    markUnsent(sessionId) {
      const entry = store.get(sessionId);
      if (entry === undefined || !entry.sent) return;
      store.set(sessionId, { ...entry, sent: false });
    },

    copy(fromSessionId, toSessionId, sent) {
      const entry = store.get(fromSessionId);
      if (entry === undefined) return;
      store.set(toSessionId, { ...entry, sent, savedAt: now() });
    },

    forgetSession(sessionId) {
      store.delete(sessionId);
    },
  };
}
