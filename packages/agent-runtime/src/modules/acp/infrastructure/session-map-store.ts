import { z, type ZodType } from "zod";

import type { DocumentStoreBackend } from "../../../core/document-store.js";

export const SESSION_MAP_BYTES_CAP = 16 * 1024 * 1024;

export interface SessionMapStore<T> {
  all(): Record<string, T>;
  get(sessionId: string): T | undefined;
  set(sessionId: string, entry: T): void;
  delete(sessionId: string): void;
  writeAll(sessions: Record<string, T>): void;
}

export function validSessionRecordSchema<T>(entrySchema: ZodType<T>) {
  return z
    .record(z.string(), z.unknown())
    .default({})
    .transform((sessions) => {
      const valid: Record<string, T> = {};
      for (const [sessionId, entry] of Object.entries(sessions)) {
        const parsed = entrySchema.safeParse(entry);
        if (parsed.success) valid[sessionId] = parsed.data;
      }
      return valid;
    });
}

export function openSessionMapStore<T>(
  backend: DocumentStoreBackend,
  name: string,
  opts: {
    entrySchema: ZodType<T>;
    cap?: { maxBytes?: number; sortKey: (entry: T) => string };
  },
): SessionMapStore<T> {
  const store = backend.open(name, {
    schema: z.object({
      sessions: validSessionRecordSchema(opts.entrySchema),
    }),
    initial: () => ({ sessions: {} }),
  });

  function withinCap(
    sessions: Record<string, T>,
    keep: string,
  ): Record<string, T> {
    const cap = opts.cap;
    if (!cap) return sessions;
    const maxBytes = cap.maxBytes ?? SESSION_MAP_BYTES_CAP;
    if (JSON.stringify(sessions).length <= maxBytes) return sessions;
    const stale = Object.entries(sessions)
      .filter(([sessionId]) => sessionId !== keep)
      .sort(([, a], [, b]) => cap.sortKey(a).localeCompare(cap.sortKey(b)));
    const next = { ...sessions };
    for (const [sessionId] of stale) {
      delete next[sessionId];
      if (JSON.stringify(next).length <= maxBytes) break;
    }
    return next;
  }

  return {
    all() {
      return store.read().sessions;
    },
    get(sessionId) {
      return store.read().sessions[sessionId];
    },
    set(sessionId, entry) {
      const sessions = store.read().sessions;
      store.write({
        sessions: withinCap({ ...sessions, [sessionId]: entry }, sessionId),
      });
    },
    delete(sessionId) {
      const sessions = store.read().sessions;
      if (sessions[sessionId] === undefined) return;
      const next = { ...sessions };
      delete next[sessionId];
      store.write({ sessions: next });
    },
    writeAll(sessions) {
      store.write({ sessions });
    },
  };
}
