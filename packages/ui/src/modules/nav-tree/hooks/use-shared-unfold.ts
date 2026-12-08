import { useSyncExternalStore } from "react";

let unfolded: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: which Shared Agents' groups are unfolded. It is
 * kept in page memory only, so every Shared Agent starts folded after a
 * reload: unfolding reads the Agent's own session list and wakes it, and that
 * must happen only on the person's click. Every tree on the page reads the
 * same set, so the sidebar, its flyout and the mobile drawer agree.
 */
export function useSharedUnfold() {
  const current = useSyncExternalStore(subscribe, () => unfolded);
  return {
    isUnfolded: (agentId: string) => current.has(agentId),
    setUnfolded: (agentId: string, open: boolean) => {
      if (unfolded.has(agentId) === open) return;
      const next = new Set(unfolded);
      if (open) next.add(agentId);
      else next.delete(agentId);
      unfolded = next;
      for (const listener of listeners) listener();
    },
  };
}
