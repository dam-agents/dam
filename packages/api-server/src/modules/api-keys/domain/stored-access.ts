import type { AccessEntry } from "api-server-api";

import type { StoredAccessEntry } from "./types.js";

/* UNIT_BOUNDARY_DESCRIPTION: a key's stored entries with each reach named by relation replaced by the Agents it names now: `self` by the key's own Agent, `subAgents` by the sub-agents that belong to it. A key that belongs to no Agent reaches nobody by either. */
export function resolvedAccess(
  stored: readonly StoredAccessEntry[],
  of: { agentId: string | null; subAgents: readonly string[] },
): AccessEntry[] {
  return stored.map((entry) => {
    if (entry.reach === "self")
      return { ...entry, reach: of.agentId === null ? [] : [of.agentId] };
    if (entry.reach === "subAgents")
      return { ...entry, reach: [...of.subAgents] };
    return { ...entry, reach: entry.reach };
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: whether resolving a key's entries needs the sub-agents of its Agent, so a key that names no such reach costs no read. */
export function namesSubAgents(stored: readonly StoredAccessEntry[]): boolean {
  return stored.some((entry) => entry.reach === "subAgents");
}

/* UNIT_BOUNDARY_DESCRIPTION: a stored row's entries as a caller holds them, reading the sub-agents of the key's Agent only when an entry names them. */
export async function accessOfRow(
  row: { agentId: string | null; access: readonly StoredAccessEntry[] },
  subAgentsOf: (agentId: string) => Promise<string[]>,
): Promise<AccessEntry[]> {
  const subAgents =
    row.agentId !== null && namesSubAgents(row.access)
      ? await subAgentsOf(row.agentId)
      : [];
  return resolvedAccess(row.access, { agentId: row.agentId, subAgents });
}
