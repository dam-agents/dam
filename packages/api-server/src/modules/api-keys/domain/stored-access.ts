import type { AccessEntry } from "api-server-api";

import type { StoredAccessEntry } from "./types.js";

/* UNIT_BOUNDARY_DESCRIPTION: a key's stored entries with each named relation replaced by the Agents it names now: `self` by the key's Agent, `created` by the Agents that Agent created. A key that belongs to no Agent names no relation, and one that did would reach nobody by it. */
export function resolvedAccess(
  stored: readonly StoredAccessEntry[],
  of: { agentId: string | null; created: readonly string[] },
): AccessEntry[] {
  return stored.map((entry) => {
    if (entry.reach === "self")
      return { ...entry, reach: of.agentId === null ? [] : [of.agentId] };
    if (entry.reach === "created") return { ...entry, reach: [...of.created] };
    return { ...entry, reach: entry.reach };
  });
}

export function namesARelation(stored: readonly StoredAccessEntry[]): boolean {
  return stored.some((e) => e.reach === "self" || e.reach === "created");
}
