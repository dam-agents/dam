import type { AccessEntry } from "api-server-api";

import type { StoredAccessEntry } from "./types.js";

/* UNIT_BOUNDARY_DESCRIPTION: a key's stored entries with each reach named by relation replaced by the Agents it names: `self` by the key's own Agent. A key that belongs to no Agent reaches nobody by it. */
export function resolvedAccess(
  stored: readonly StoredAccessEntry[],
  agentId: string | null,
): AccessEntry[] {
  return stored.map((entry) =>
    entry.reach === "self"
      ? { ...entry, reach: agentId === null ? [] : [agentId] }
      : { ...entry, reach: entry.reach },
  );
}
