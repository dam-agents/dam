import type { PromptSubmission } from "./acp-runtime/prompt-scheduler.js";

export type QueueMap = Pick<
  Map<string, PromptSubmission[]>,
  "get" | "has" | "delete" | "keys" | "values" | "size"
> & {
  set(sessionId: string, entries: PromptSubmission[]): unknown;
  [Symbol.iterator](): IterableIterator<[string, PromptSubmission[]]>;
};

export interface PromptQueueStore {
  view(owns: (sessionId: string) => boolean): QueueMap;
  entries(sessionId: string): readonly PromptSubmission[];
  claimRestore(sessionId: string): boolean;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the agent's one store of waiting prompts, owned
 * by the Session Controller. Every lease's prompt scheduler keeps its waiting
 * prompts here rather than in a queue of its own, and sees only the Sessions
 * routed to it, so a Session that moves to another lease takes its queue
 * along with nothing handed over: the lease it left no longer sees the
 * queue, and the lease it went to finds it waiting. The scheduler still
 * decides when a prompt starts or steers in; this is only where the prompts
 * wait. A Session's queue is rebuilt from its log once per runtime, the first
 * time the Session is filled after a restart.
 */
export function createPromptQueueStore(): PromptQueueStore {
  const queues = new Map<string, PromptSubmission[]>();
  const restored = new Set<string>();

  function view(owns: (sessionId: string) => boolean): QueueMap {
    const mine = function* (): IterableIterator<[string, PromptSubmission[]]> {
      for (const entry of queues) if (owns(entry[0])) yield entry;
    };
    return {
      get: (sessionId) => (owns(sessionId) ? queues.get(sessionId) : undefined),
      has: (sessionId) => owns(sessionId) && queues.has(sessionId),
      set(sessionId, entries) {
        queues.set(sessionId, entries);
        return this;
      },
      delete: (sessionId) => owns(sessionId) && queues.delete(sessionId),
      keys: function* () {
        for (const [sessionId] of mine()) yield sessionId;
      },
      values: function* () {
        for (const [, entries] of mine()) yield entries;
      },
      get size() {
        let count = 0;
        for (const _ of mine()) count += 1;
        return count;
      },
      [Symbol.iterator]: mine,
    } as QueueMap;
  }

  return {
    view,
    entries: (sessionId) => queues.get(sessionId) ?? [],
    claimRestore(sessionId) {
      if (restored.has(sessionId)) return false;
      restored.add(sessionId);
      return true;
    },
  };
}
